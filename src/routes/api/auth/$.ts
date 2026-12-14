import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { ensureAdminProvisioned, getAuth } from "@/server/auth";
import { getDb, schema } from "@/server/db";

async function resolveUsernameSignInRequest(request: Request): Promise<Request> {
  const url = new URL(request.url);
  if (request.method !== "POST" || !url.pathname.endsWith("/sign-in/email")) {
    return request;
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return request;
  }

  try {
    const cloned = request.clone();
    const body = (await cloned.json()) as Record<string, unknown>;
    const rawIdentifier = typeof body.email === "string" ? body.email.trim() : "";
    if (!rawIdentifier || rawIdentifier.includes("@")) {
      return request;
    }

    const db = getDb();
    if (env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
      await ensureAdminProvisioned(db, env.ADMIN_EMAIL, env.ADMIN_PASSWORD);
    }
    const lowered = rawIdentifier.toLowerCase();
    const users = await db.select().from(schema.user);
    const matched = users.find(
      (u) =>
        u.name.trim().toLowerCase() === lowered ||
        u.email.split("@")[0]?.toLowerCase() === lowered,
    );

    const adminEmail = env.ADMIN_EMAIL?.trim().toLowerCase() ?? "";
    const resolvedEmail =
      matched?.email ??
      (adminEmail.split("@")[0] === lowered ? adminEmail : null);

    if (!resolvedEmail) {
      return request;
    }

    const nextBody = JSON.stringify({ ...body, email: resolvedEmail });
    return new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: nextBody,
    });
  } catch {
    return request;
  }
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        return getAuth(request).handler(request);
      },
      POST: async ({ request }: { request: Request }) => {
        const normalizedRequest = await resolveUsernameSignInRequest(request);
        return getAuth(normalizedRequest).handler(normalizedRequest);
      },
    },
  },
});
