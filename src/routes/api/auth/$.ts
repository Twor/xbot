import { createFileRoute } from "@tanstack/react-router";
import { getAuth } from "@/server/auth";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        return getAuth(request).handler(request);
      },
      POST: async ({ request }: { request: Request }) => {
        return getAuth(request).handler(request);
      },
    },
  },
});
