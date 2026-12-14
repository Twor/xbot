import { env } from "cloudflare:workers";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { and, eq } from "drizzle-orm";
import {
  isPrimaryOwnerEmail,
  normalizeEmail,
  parseAllowlistEmails,
  verifyAdminAllowlist,
} from "./allowlist";
import { type AppDb, getDb, schema } from "./db";

export {
  type AllowlistConfig,
  type AllowlistResult,
  isPrimaryOwnerEmail,
  normalizeEmail,
  parseAllowlistEmails,
  verifyAdminAllowlist,
} from "./allowlist";

export function defaultNameFromEmail(email: string): string {
  const local = normalizeEmail(email).split("@")[0]?.trim();
  return local || "Admin";
}

export async function ensureAdminProvisioned(
  db: AppDb,
  adminEmail: string,
  adminPassword: string,
  preferredName?: string,
): Promise<void> {
  const now = new Date();
  const normalizedEmail = normalizeEmail(adminEmail);
  const resolvedName = preferredName?.trim() || defaultNameFromEmail(normalizedEmail);
  const existingUser = await db.query.user.findFirst({
    where: eq(schema.user.email, normalizedEmail),
  });

  if (!existingUser) {
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(adminPassword);
    await db.insert(schema.user).values({
      id: userId,
      name: resolvedName,
      email: normalizedEmail,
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

  if (
    (!existingUser.name ||
      existingUser.name === "XBot Admin" ||
      existingUser.name === "登陆") &&
    resolvedName
  ) {
    await db
      .update(schema.user)
      .set({ name: resolvedName, updatedAt: now })
      .where(eq(schema.user.id, existingUser.id));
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

export async function provisionAuthorizedAccount(
  db: AppDb,
  args: { name: string; email: string; password: string },
): Promise<{ id: string; name: string; email: string }> {
  const now = new Date();
  const cleanName = args.name.trim();
  const cleanEmail = normalizeEmail(args.email);
  const passwordHash = await hashPassword(args.password);

  const existing = await db.query.user.findFirst({
    where: eq(schema.user.email, cleanEmail),
  });

  if (existing) {
    await db
      .update(schema.user)
      .set({ name: cleanName, updatedAt: now })
      .where(eq(schema.user.id, existing.id));

    const cred = await db.query.account.findFirst({
      where: and(
        eq(schema.account.userId, existing.id),
        eq(schema.account.providerId, "credential"),
      ),
    });

    if (cred) {
      await db
        .update(schema.account)
        .set({ password: passwordHash, updatedAt: now })
        .where(eq(schema.account.id, cred.id));
    } else {
      await db.insert(schema.account).values({
        id: crypto.randomUUID(),
        accountId: existing.id,
        providerId: "credential",
        userId: existing.id,
        password: passwordHash,
        createdAt: now,
        updatedAt: now,
      });
    }

    return { id: existing.id, name: cleanName, email: cleanEmail };
  }

  const userId = crypto.randomUUID();
  await db.insert(schema.user).values({
    id: userId,
    name: cleanName,
    email: cleanEmail,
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

  return { id: userId, name: cleanName, email: cleanEmail };
}

async function resolveIdentifierToEmail(db: AppDb, rawInput: string): Promise<string> {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";

  if (trimmed.includes("@")) {
    return normalizeEmail(trimmed);
  }

  const lowered = trimmed.toLowerCase();
  const primaryList = parseAllowlistEmails(env.ADMIN_EMAIL);
  for (const primaryEmail of primaryList) {
    if (defaultNameFromEmail(primaryEmail).toLowerCase() === lowered) {
      return primaryEmail;
    }
  }

  const allUsers = await db.select().from(schema.user);
  const byName = allUsers.find(
    (u) =>
      u.name.trim().toLowerCase() === lowered ||
      defaultNameFromEmail(u.email).toLowerCase() === lowered,
  );
  return byName ? normalizeEmail(byName.email) : normalizeEmail(trimmed);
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
            message: "公开注册已关闭，仅限已授权账号登录",
          });
        }

        if (ctx.path === "/sign-in/email") {
          const body = (ctx.body ?? {}) as { email?: string; password?: string };
          const resolvedEmail = await resolveIdentifierToEmail(db, body.email ?? "");
          body.email = resolvedEmail;

          const allowlistEmails = parseAllowlistEmails(env.ADMIN_EMAIL);
          const isEnvAllowlisted = allowlistEmails.includes(resolvedEmail);

          if (isEnvAllowlisted) {
            // Check if owner changed their password in D1 first; otherwise verify against env.ADMIN_PASSWORD
            const existingOwner = await db.query.user.findFirst({
              where: eq(schema.user.email, resolvedEmail),
            });
            const existingCred = existingOwner
              ? await db.query.account.findFirst({
                  where: and(
                    eq(schema.account.userId, existingOwner.id),
                    eq(schema.account.providerId, "credential"),
                  ),
                })
              : null;

            const matchesDbHash = existingCred?.password
              ? await verifyPassword({
                  hash: existingCred.password,
                  password: body.password ?? "",
                })
              : false;

            if (!matchesDbHash) {
              const check = await verifyAdminAllowlist(
                {
                  email: resolvedEmail,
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

              await ensureAdminProvisioned(
                db,
                check.email,
                env.ADMIN_PASSWORD,
                defaultNameFromEmail(check.email),
              );
            } else if (
              existingOwner &&
              (existingOwner.name === "XBot Admin" ||
                existingOwner.name === "登陆")
            ) {
              await db
                .update(schema.user)
                .set({
                  name: defaultNameFromEmail(existingOwner.email),
                  updatedAt: new Date(),
                })
                .where(eq(schema.user.id, existingOwner.id));
            }
            return { context: { ...ctx, body } };
          }

          // Non-env email: allow ONLY if explicitly provisioned in D1 `user` table
          const provisionedUser = resolvedEmail
            ? await db.query.user.findFirst({
                where: eq(schema.user.email, resolvedEmail),
              })
            : null;

          if (!provisionedUser) {
            throw new APIError("FORBIDDEN", {
              message: "该账号未经授权，系统已关闭公开注册",
            });
          }

          return { context: { ...ctx, body } };
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (candidate) => {
            const allowlistEmails = parseAllowlistEmails(env.ADMIN_EMAIL);
            const normalized = normalizeEmail(candidate.email);
            if (!allowlistEmails.includes(normalized)) {
              throw new APIError("FORBIDDEN", {
                message: "该邮箱不在授权名单中，公开注册已关闭",
              });
            }
            return { data: { ...candidate, email: normalized } };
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

  const db = getDb();
  const dbUser = await db.query.user.findFirst({
    where: eq(schema.user.id, current.user.id),
  });
  if (!dbUser) {
    return null;
  }

  // Auto-upgrade legacy placeholder display names to email local-part
  if (
    dbUser.name === "XBot Admin" ||
    dbUser.name === "登陆" ||
    dbUser.name === "Admin"
  ) {
    const cleanName = defaultNameFromEmail(dbUser.email);
    await db
      .update(schema.user)
      .set({ name: cleanName, updatedAt: new Date() })
      .where(eq(schema.user.id, dbUser.id));
    current.user.name = cleanName;
  } else {
    current.user.name = dbUser.name;
  }

  return current;
}
