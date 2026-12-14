import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "@/server/db";
import { handleSocialOAuth2Callback } from "@/server/social-oauth2";

export const Route = createFileRoute("/api/x/callback")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const url = new URL(request.url);
        if (url.searchParams.get("denied")) {
          const target = new URL("/?social_oauth=cancelled&provider=x", request.url);
          return new Response(null, {
            status: 302,
            headers: { Location: target.toString(), "Cache-Control": "no-store" },
          });
        }

        return handleSocialOAuth2Callback({
          provider: "x",
          request,
          db: getDb(),
          encryptionKey: env.TOKEN_ENCRYPTION_KEY,
        });
      },
    },
  },
});
