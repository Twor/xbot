import { bindings, defineConfig, triggers } from "cf/config";

try {
  process.loadEnvFile?.(".env");
} catch {}

const D1_DATABASE_ID = process.env.CLOUDFLARE_D1_DATABASE_ID ?? "";
const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";

export default defineConfig(({ mode }) => {
  const isLocalDev = mode === "development";

  if (!D1_DATABASE_ID && (isLocalDev || mode === "production")) {
    throw new Error(
      "CLOUDFLARE_D1_DATABASE_ID is missing. Copy .env.example to .env and set it to your D1 database UUID (cf d1 list).",
    );
  }

  return {
    ...(CF_ACCOUNT_ID ? { accountId: CF_ACCOUNT_ID } : {}),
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
          id: D1_DATABASE_ID,
        }),
        MEDIA_BUCKET: bindings.r2({ name: "xbot-media" }),
        BETTER_AUTH_URL: bindings.text("http://localhost:5173"),
        AI_BASE_URL: bindings.text("https://api.openai.com/v1"),
        AI_MODEL: bindings.text("gpt-4.1-mini"),
        AI_API_KEY: bindings.text(""),
        CF_ACCOUNT_ID: bindings.text(isLocalDev ? CF_ACCOUNT_ID : ""),
        CF_D1_DATABASE_ID: bindings.text(isLocalDev ? D1_DATABASE_ID : ""),
        CF_D1_API_TOKEN: bindings.text(
          isLocalDev ? (process.env.CLOUDFLARE_API_TOKEN ?? "") : "",
        ),
        ADMIN_EMAIL: bindings.secret(),
        ADMIN_PASSWORD: bindings.secret(),
        BETTER_AUTH_SECRET: bindings.secret(),
        TOKEN_ENCRYPTION_KEY: bindings.secret(),
      },
      triggers: [
        triggers.scheduled({ schedule: "*/15 * * * *" }),
      ],
    },
  };
});
