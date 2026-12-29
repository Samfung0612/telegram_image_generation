import path from "node:path";
import {
  defineWorkersConfig,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig(async () => {
  const migrationsPath = path.join(__dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    test: {
      include: ["test/**/*.test.ts"],
      poolOptions: {
        workers: {
          wrangler: { configPath: "./wrangler.jsonc" },
          miniflare: {
            bindings: {
              TEST_MIGRATIONS: migrations,
              BOT_TOKEN: "123456:test-bot-token",
              TELEGRAM_SECRET_TOKEN: "test-webhook-secret",
              ALLOWED_USER_IDS: "900001",
              SERV00_SHARED_SECRET: "test-serv00-secret",
              APP_BASE_URL: "https://tg-monkey.test.workers.dev",
              SERV00_DISPATCH_URL: "https://serv00.test.local/dispatch",
              SERV00_NODE_TIMEOUT_SEC: "300",
              BOT_INFO: JSON.stringify({
                id: 123456,
                is_bot: true,
                first_name: "TG Monkey Test",
                username: "tg_monkey_test_bot",
                can_join_groups: false,
                can_read_all_group_messages: false,
                supports_inline_queries: false,
                can_connect_to_business: false,
                has_main_web_app: false,
              }),
            },
          },
        },
      },
    },
  };
});
