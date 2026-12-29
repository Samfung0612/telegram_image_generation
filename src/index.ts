import { Hono } from "hono";
import { callbackRoute } from "./routes/callback";
import { panelApiRoute } from "./routes/panel-api";
import { runnerApiRoute } from "./routes/runner-api";
import { webhookRoute } from "./routes/webhook";

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => {
  return c.json({
    ok: true,
    service: "tg-monkey",
    timestamp: new Date().toISOString(),
  });
});

app.route("/webhook", webhookRoute);
app.route("/api/callback", callbackRoute);
app.route("/api/runner", runnerApiRoute);
app.route("/api/panel", panelApiRoute);

// Serve Telegram Mini App static files via Workers Static Assets binding
app.get("/panel", async (c) => {
  const url = new URL(c.req.url);
  url.pathname = "/panel/index.html";
  return c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
});

app.get("/panel/*", async (c) => {
  return c.env.ASSETS.fetch(c.req.raw);
});

app.notFound((c) => {
  return c.json({ ok: false, error: "Not found" }, 404);
});

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      message: "unhandled worker error",
      path: new URL(c.req.url).pathname,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return c.json({ ok: false, error: "Internal server error" }, 500);
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
