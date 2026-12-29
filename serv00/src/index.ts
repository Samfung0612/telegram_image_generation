import { CloudflareWorkerClient } from "./cf-client.js";
import { loadConfig } from "./config.js";
import { JobRunner } from "./job-runner.js";
import { createImageProvider } from "./providers/index.js";
import { createR2Uploader } from "./r2-uploader.js";
import { createDispatchServer } from "./server.js";
import { collectHeartbeat } from "./telemetry.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const provider = createImageProvider(config);
  const r2Uploader = createR2Uploader(config);
  const cfClient = new CloudflareWorkerClient(
    config.cfWorkerUrl,
    config.sharedSecret,
  );

  const jobRunner = new JobRunner({
    nodeId: config.nodeId,
    maxConcurrency: config.maxConcurrency,
    provider,
    r2Uploader,
    cfClient,
  });

  // 1. Optional HTTP Dispatch Server (Step [3]: accepts POST /dispatch -> 202)
  const server = config.enableHttpServer
    ? createDispatchServer({
        nodeId: config.nodeId,
        sharedSecret: config.sharedSecret,
        jobRunner,
      })
    : null;

  if (server) {
    await new Promise<void>((resolve) => {
      server.listen(config.port, config.host, () => {
        console.log(
          JSON.stringify({
            message: "serv00 dispatch server listening",
            node_id: config.nodeId,
            host: config.host,
            port: config.port,
            provider: provider.name,
          }),
        );
        resolve();
      });
    });
  }

  // 2. Heartbeat loop (reports Serv00 system metrics + custom_data to Mini App Panel)
  const sendHeartbeatOnce = async () => {
    try {
      const payload = await collectHeartbeat({
        nodeId: config.nodeId,
        provider: provider.name,
        stats: jobRunner.getStats(),
        customDataFile: config.customDataFile,
      });
      await cfClient.sendHeartbeat(payload);
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "heartbeat failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  await sendHeartbeatOnce();
  const heartbeatTimer = setInterval(() => {
    void sendHeartbeatOnce();
  }, config.heartbeatIntervalMs);

  // 3. Optional Pull Polling loop (picks up pending/expired jobs even without public port)
  let pollInFlight = false;
  const pollOnce = async () => {
    if (pollInFlight || !jobRunner.hasCapacityForPull()) return;
    pollInFlight = true;
    try {
      const job = await cfClient.claimNextJob(config.nodeId, config.leaseSeconds);
      if (job) {
        console.log(
          JSON.stringify({
            message: "claimed pending job via pull fallback",
            job_id: job.job_id,
            concept: job.concept_text,
          }),
        );
        jobRunner.enqueue(job);
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "job claim poll failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      pollInFlight = false;
    }
  };

  let pollTimer: NodeJS.Timeout | null = null;
  if (config.pollIntervalMs > 0) {
    void pollOnce();
    pollTimer = setInterval(() => {
      void pollOnce();
    }, config.pollIntervalMs);
  }

  // Graceful shutdown
  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ message: "shutting down serv00 runner", signal }));
    clearInterval(heartbeatTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (server) {
      server.close(() => {
        void jobRunner.waitUntilIdle().finally(() => process.exit(0));
      });
    } else {
      void jobRunner.waitUntilIdle().finally(() => process.exit(0));
    }
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error) => {
  console.error(
    JSON.stringify({
      message: "fatal serv00 runner startup error",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
