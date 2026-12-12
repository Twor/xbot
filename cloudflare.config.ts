import { bindings, defineConfig, triggers } from "cf/config";

try {
  process.loadEnvFile?.(".env");
} catch {}

export default defineConfig({
  ...(process.env.CLOUDFLARE_ACCOUNT_ID
    ? { accountId: process.env.CLOUDFLARE_ACCOUNT_ID }
    : {}),
  worker: {
    name: "xbot",
    compatibilityDate: "2026-04-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "./src/server.ts",
    observability: {
      enabled: true,
    },
    env: {
      DB: bindings.d1({
        name: "xbot_db",
        id: "5a06baac-39bf-4313-80bf-ac2904a1f153",
        dev: { remote: true },
      }),
      MEDIA_BUCKET: bindings.r2({ name: "xbot-media" }),
      BETTER_AUTH_URL: bindings.text("http://localhost:5173"),
      AI_BASE_URL: bindings.text("https://api.openai.com/v1"),
      AI_MODEL: bindings.text("gpt-4.1-mini"),
      AI_API_KEY: bindings.text(""),
      ADMIN_EMAIL: bindings.secret(),
      ADMIN_PASSWORD: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      TOKEN_ENCRYPTION_KEY: bindings.secret(),
    },
    triggers: [
      triggers.scheduled({ schedule: "*/15 * * * *" }),
    ],
  },
});
