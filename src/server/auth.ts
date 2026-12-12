import { env } from "cloudflare:workers";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, eq } from "drizzle-orm";
import { normalizeEmail, verifyAdminAllowlist } from "./allowlist";
import { type AppDb, getDb, schema } from "./db";

export { type AllowlistConfig, type AllowlistResult, normalizeEmail, verifyAdminAllowlist } from "./allowlist";

export async function ensureAdminProvisioned(
  db: AppDb,
  adminEmail: string,
  adminPassword: string,
): Promise<void> {
  const now = new Date();
  const existingUser = await db.query.user.findFirst({
    where: eq(schema.user.email, adminEmail),
  });

  if (!existingUser) {
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(adminPassword);
    await db.insert(schema.user).values({
      id: userId,
      name: "XBot Admin",
      email: adminEmail,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.account).values({
      id: crypto.randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
    return;
  }

  const existingAccount = await db.query.account.findFirst({
    where: and(
      eq(schema.account.userId, existingUser.id),
      eq(schema.account.providerId, "credential"),
    ),
  });

  if (!existingAccount) {
    const passwordHash = await hashPassword(adminPassword);
    await db.insert(schema.account).values({
      id: crypto.randomUUID(),
      accountId: existingUser.id,
      providerId: "credential",
      userId: existingUser.id,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
    return;
  }

  const matchesCurrentHash = existingAccount.password
    ? await verifyPassword({
        hash: existingAccount.password,
        password: adminPassword,
      })
    : false;

  if (!matchesCurrentHash) {
    const updatedHash = await hashPassword(adminPassword);
    await db
      .update(schema.account)
      .set({ password: updatedHash, updatedAt: now })
      .where(eq(schema.account.id, existingAccount.id));
  }
}

export function getAuth(request?: Request) {
  const db = getDb();
  const baseURL = request ? new URL(request.url).origin : env.BETTER_AUTH_URL;

  return betterAuth({
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: request
      ? [new URL(request.url).origin, env.BETTER_AUTH_URL].filter(Boolean)
      : [env.BETTER_AUTH_URL].filter(Boolean),
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema,
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
      autoSignIn: true,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-up/email") {
          throw new APIError("FORBIDDEN", {
            message: "公开注册已关闭，仅限白名单管理员账号登录",
          });
        }

        if (ctx.path === "/sign-in/email") {
          const body = (ctx.body ?? {}) as { email?: string; password?: string };
          const check = await verifyAdminAllowlist(
            {
              email: body.email ?? "",
              password: body.password ?? "",
            },
            {
              adminEmail: env.ADMIN_EMAIL,
              adminPassword: env.ADMIN_PASSWORD,
            },
          );

          if (!check.allowed) {
            throw new APIError(
              check.status === 403
                ? "FORBIDDEN"
                : check.status === 401
                  ? "UNAUTHORIZED"
                  : "INTERNAL_SERVER_ERROR",
              { message: check.message },
            );
          }

          await ensureAdminProvisioned(db, check.email, env.ADMIN_PASSWORD);
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (candidate) => {
            const allowedEmail = normalizeEmail(env.ADMIN_EMAIL ?? "");
            if (!allowedEmail || normalizeEmail(candidate.email) !== allowedEmail) {
              throw new APIError("FORBIDDEN", {
                message: "该邮箱不在管理员白名单中",
              });
            }
            return { data: { ...candidate, email: allowedEmail } };
          },
        },
      },
    },
    plugins: [tanstackStartCookies()],
  });
}

export async function getAdminSession(request: Request) {
  const auth = getAuth(request);
  const current = await auth.api.getSession({
    headers: request.headers,
  });
  if (!current) {
    return null;
  }
  const allowedEmail = normalizeEmail(env.ADMIN_EMAIL ?? "");
  if (!allowedEmail || normalizeEmail(current.user.email) !== allowedEmail) {
    return null;
  }
  return current;
}
