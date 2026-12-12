import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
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
        name: "xbot-db",
        id: "d1000000-0000-4000-8000-000000000001",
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
