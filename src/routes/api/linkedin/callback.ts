import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/server/db";
import { handleSocialOAuth2Callback } from "@/server/social-oauth2";

export const Route = createFileRoute("/api/linkedin/callback")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const db = getDb();
        return handleSocialOAuth2Callback({
          provider: "linkedin",
          request,
          db,
          encryptionKey: env.TOKEN_ENCRYPTION_KEY,
        });
      },
    },
  },
});
