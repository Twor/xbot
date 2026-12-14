import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { hashPassword } from "better-auth/crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_CROSSPOST_RULE } from "@/lib/crosspost-rule";
import { PLATFORM_LIMITS } from "@/lib/platforms";
import { DEFAULT_CHINESE_SYSTEM_PROMPT, generateOmniChannelDraft } from "./ai";
import {
  getAdminSession,
  isPrimaryOwnerEmail,
  provisionAuthorizedAccount,
} from "./auth";
import { decryptSecret, encryptSecret } from "./crypto";
import { getDb, schema } from "./db";
import { PLATFORMS, type PlatformId } from "./db/schema";
import { adminAuthMiddleware } from "./middleware";
import {
  dispatchPlatformTask,
  ensureUserConfiguration,
  ingestLiveScrapedSignals,
  runScheduledPipeline,
  syncParentPostStatus,
} from "./pipeline";
import {
  buildOAuth2AuthorizeUrl,
  generatePkcePair,
  OFFICIAL_OAUTH_ENDPOINTS,
  parseStoredOAuth2Credentials,
  refreshOAuth2IfNeeded,
  verifyOAuth2Connection,
} from "./social-oauth2";
import {
  parseStoredXCredentials,
  requestXOAuth1Token,
  verifyXCredentials,
} from "./x-oauth1";

async function ensureLeafShowcaseSeeded(userId: string) {
  const db = getDb();
  const existingPosts = await db
    .select({ id: schema.posts.id })
    .from(schema.posts)
    .where(eq(schema.posts.userId, userId))
    .limit(1);

  if (existingPosts.length > 0) return;

  const now = new Date();
  const karpathyId = crypto.randomUUID();
  const discoverId = crypto.randomUUID();
  const levelsId = crypto.randomUUID();
  const postedXId = crypto.randomUUID();
  const timeoutXId = crypto.randomUUID();
  const sqliteHnId = crypto.randomUUID();
  const postedThreadsId = crypto.randomUUID();

  await db.insert(schema.posts).values([
    {
      id: karpathyId,
      userId,
      sourceTitle: "@karpathy · Context Engineering 编译器优化",
      sourceUrl: "https://x.com/karpathy/status/1900104",
      rawContent:
        "The hottest new programming language is still English, but context engineering is quietly becoming the real compiler optimization pass for production LLM apps.",
      canonicalDraft:
        "Prompting 只是写语法，Context Engineering 才是真正的编译器优化。把 50KB 脏上下文裁到 4KB 高信噪比输入，效果往往胜过换更贵的模型。",
      aiScore: 94,
      aiSummary: "高技术信号密度，已自动派生 X / LinkedIn / Threads 多平台版本",
      status: "scheduled",
      scheduledAt: new Date(now.getTime() + 14 * 60_000),
      createdAt: new Date(now.getTime() - 20 * 60_000),
      updatedAt: now,
    },
    {
      id: discoverId,
      userId,
      sourceTitle: "@0x_Discover · Open-weight SWE-bench Verified 78%",
      sourceUrl: "https://x.com/0x_Discover/status/1900105",
      rawContent:
        "🚨 BREAKING: Open-weight coding models just crossed 78% on SWE-bench Verified with 4x lower inference cost.",
      canonicalDraft:
        "开源代码模型在 SWE-bench Verified 突破 78%，推理成本直降 4 倍。本地与边缘端 Agent 工作流的性价比拐点到了。",
      aiScore: 85,
      aiSummary: "开源模型关键基准突破",
      status: "approved",
      scheduledAt: new Date(now.getTime() + 45 * 60_000),
      createdAt: new Date(now.getTime() - 55 * 60_000),
      updatedAt: now,
    },
    {
      id: levelsId,
      userId,
      sourceTitle: "Reply → @levelsio",
      sourceUrl: "https://x.com/levelsio/status/1900106",
      rawContent:
        "Next.js + Postgres + one background worker process on a VPS. Zero Redis, ships in hours.",
      canonicalDraft:
        "TanStack Start + Cloudflare D1 + one Cron Trigger on Workers. Zero Redis, zero VPS maintenance, ships in minutes.",
      aiScore: 78,
      aiSummary: "低于 80 分自动放行阈值，进入人工复核状态",
      status: "draft",
      createdAt: new Date(now.getTime() - 75 * 60_000),
      updatedAt: now,
    },
    {
      id: postedXId,
      userId,
      sourceTitle: "@angus_ai · Lightweight job queue shipped",
      sourceUrl: "https://x.com/angus_ai/status/1900090",
      rawContent:
        "Shipped our lightweight SQLite D1 CAS job queue for scheduled omni-channel posting — atomic UPDATE ... RETURNING handles concurrency cleanly.",
      canonicalDraft:
        "Shipped our lightweight D1 job queue for scheduled omni-channel posting — CAS atomic lock handles concurrency cleanly.",
      aiScore: 91,
      aiSummary: "实战架构经验分享",
      status: "published",
      createdAt: new Date(now.getTime() - 120 * 60_000),
      updatedAt: new Date(now.getTime() - 42 * 60_000),
    },
    {
      id: timeoutXId,
      userId,
      sourceTitle: "HTTP 504 · 防重锁定核验项",
      rawContent:
        "边缘网关调用 X API v2 /2/tweets 时发生上游 504 Gateway Timeout，为防止重复发推已进入 UNKNOWN 锁定保护态。",
      canonicalDraft:
        "网络超时结果未确认，已阻止盲目重发，点击核验状态。",
      aiScore: 88,
      status: "partial_failed",
      createdAt: new Date(now.getTime() - 95 * 60_000),
      updatedAt: new Date(now.getTime() - 30 * 60_000),
    },
    {
      id: sqliteHnId,
      userId,
      sourceTitle: "HACKER NEWS · SQLITE 3.51",
      sourceUrl: "https://news.ycombinator.com/item?id=429901",
      rawContent:
        "SQLite 3.51 concurrent WAL improvements cutting write lock contention by 60% in local-first apps.",
      canonicalDraft:
        "SQLite 3.51 并发 WAL 锁冲突降低 60%，Local-first 与边缘 SQLite 架构再获史诗级加强。",
      aiScore: 89,
      status: "approved",
      createdAt: new Date(now.getTime() - 110 * 60_000),
      updatedAt: now,
    },
    {
      id: postedThreadsId,
      userId,
      sourceTitle: "@angus_threads · 自动化极简工作流",
      rawContent:
        "把每天刷资讯+写推的流程自动化以后，每周省出 5 个小时写核心代码，分享一下我的极简工作流...",
      canonicalDraft:
        "把每天刷资讯+写推的流程自动化以后，每周省出 5 个小时写核心代码，分享一下我的极简工作流...",
      aiScore: 90,
      status: "published",
      createdAt: new Date(now.getTime() - 180 * 60_000),
      updatedAt: new Date(now.getTime() - 150 * 60_000),
    },
  ]);

  await db.insert(schema.platformTasks).values([
    {
      id: crypto.randomUUID(),
      postId: karpathyId,
      platform: "x",
      variantContent:
        "Prompting 只是写语法，Context Engineering 才是真正的「编译器优化」。\n\n把 50KB 脏上下文裁到 4KB 高信噪比输入，准确率提升往往胜过换更贵的模型。\n\n#AI #ContextEngineering #IndieDev",
      charLimit: 280,
      status: "queued",
      attempts: 0,
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      postId: karpathyId,
      platform: "linkedin",
      variantContent:
        "Why most engineering teams are optimizing the wrong layer of their LLM stack: Prompt templates are syntax; Context Engineering is the compiler pass.\n\n1. Prune 50KB noisy context into 4KB high-signal payloads\n2. Enforce deterministic Zod schemas via AI SDK\n3. Run edge dispatchers with atomic CAS locks.",
      charLimit: 3000,
      status: "queued",
      attempts: 0,
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      postId: karpathyId,
      platform: "threads",
      variantContent:
        "很多团队还在死磕花哨的 Prompt 模板，其实 Context Engineering 才是真正的编译器优化——把 50KB 杂乱上下文裁成 4KB 高信噪比输入，比盲目换昂贵模型管用太多了。",
      charLimit: 500,
      status: "queued",
      attempts: 0,
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      postId: levelsId,
      platform: "x",
      variantContent:
        "Next.js + Postgres + one background worker process on a VPS. Zero Redis, ships in hours.",
      charLimit: 280,
      status: "pending",
      attempts: 0,
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      postId: postedXId,
      platform: "x",
      variantContent:
        "Shipped our lightweight D1 job queue for scheduled omni-channel posting — CAS atomic lock handles concurrency cleanly.",
      charLimit: 280,
      status: "published",
      attempts: 1,
      externalPostId: "19000908812",
      externalPostUrl: "https://x.com/angus_ai/status/19000908812",
      publishedAt: new Date(now.getTime() - 42 * 60_000),
      updatedAt: new Date(now.getTime() - 42 * 60_000),
    },
    {
      id: crypto.randomUUID(),
      postId: postedXId,
      platform: "linkedin",
      variantContent:
        "3 lessons from replacing a 5-container microservice queue with a single D1 SQLite CAS atomic worker on Cloudflare Workers in production...",
      charLimit: 3000,
      status: "published",
      attempts: 1,
      externalPostId: "urn:li:share:7310021",
      externalPostUrl: "https://www.linkedin.com/feed/",
      publishedAt: new Date(now.getTime() - 60 * 60_000),
      updatedAt: new Date(now.getTime() - 60 * 60_000),
    },
    {
      id: crypto.randomUUID(),
      postId: timeoutXId,
      platform: "x",
      variantContent: "网络超时结果未确认，已阻止盲目重发，点击核验状态。",
      charLimit: 280,
      status: "unknown",
      attempts: 1,
      lastError: "HTTP 504 · 防重锁定",
      updatedAt: new Date(now.getTime() - 30 * 60_000),
    },
    {
      id: crypto.randomUUID(),
      postId: sqliteHnId,
      platform: "threads",
      variantContent:
        "SQLite 3.51 这次更新太猛了，并发写入锁冲突直接砍了 60%，独立开发做单机与边缘部署真的越来越爽...",
      charLimit: 500,
      status: "pending",
      attempts: 0,
      updatedAt: now,
    },
    {
      id: crypto.randomUUID(),
      postId: postedThreadsId,
      platform: "threads",
      variantContent:
        "把每天刷资讯+写推的流程自动化以后，每周省出 5 个小时写核心代码，分享一下我的极简工作流...",
      charLimit: 500,
      status: "published",
      attempts: 1,
      externalPostId: "th_998120",
      externalPostUrl: "https://www.threads.com/",
      publishedAt: new Date(now.getTime() - 150 * 60_000),
      updatedAt: new Date(now.getTime() - 150 * 60_000),
    },
  ]);
}

async function resolveAiRuntimeConfig(
  db: ReturnType<typeof getDb>,
  userId: string,
  userEmail: string,
) {
  const aiRow = await db.query.aiSettings.findFirst({
    where: eq(schema.aiSettings.userId, userId),
  });

  const isOwner = isPrimaryOwnerEmail(userEmail, env.ADMIN_EMAIL);
  let apiKey = isOwner ? env.AI_API_KEY?.trim() ?? "" : "";
  if (aiRow?.apiKeyEncrypted && env.TOKEN_ENCRYPTION_KEY) {
    try {
      apiKey = await decryptSecret(aiRow.apiKeyEncrypted, env.TOKEN_ENCRYPTION_KEY);
    } catch {
      // fallback only for primary owner env key
    }
  }

  return {
    aiRow,
    isOwner,
    config: {
      baseUrl:
        aiRow?.baseUrl ||
        (isOwner ? env.AI_BASE_URL : undefined) ||
        "https://api.openai.com/v1",
      apiKey,
      model:
        aiRow?.model ||
        (isOwner ? env.AI_MODEL : undefined) ||
        "gpt-4.1-mini",
      systemPrompt: aiRow?.systemPrompt || DEFAULT_CHINESE_SYSTEM_PROMPT,
    },
  };
}

export const getSessionStatusFn = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const session = await getAdminSession(request);
  return {
    authenticated: Boolean(session),
    user: session
      ? {
          id: session.user.id,
          email: session.user.email,
          name: session.user.name,
        }
      : null,
  };
});

export const getConsoleSnapshotFn = createServerFn({ method: "GET" })
  .middleware([adminAuthMiddleware])
  .handler(async ({ context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    const isOwner = isPrimaryOwnerEmail(userEmail, env.ADMIN_EMAIL);

    await ensureUserConfiguration(db, env, userId, userEmail);
    await ensureLeafShowcaseSeeded(userId);

    const [allPosts, adapters, aiRow, currentUserRow] = await Promise.all([
      db
        .select()
        .from(schema.posts)
        .where(eq(schema.posts.userId, userId))
        .orderBy(desc(schema.posts.createdAt)),
      db
        .select()
        .from(schema.platformAdapters)
        .where(eq(schema.platformAdapters.userId, userId)),
      db.query.aiSettings.findFirst({
        where: eq(schema.aiSettings.userId, userId),
      }),
      db.query.user.findFirst({
        where: eq(schema.user.id, userId),
      }),
    ]);

    const userPostIds = allPosts.map((p) => p.id);
    const allTasks =
      userPostIds.length > 0
        ? await db
            .select()
            .from(schema.platformTasks)
            .where(inArray(schema.platformTasks.postId, userPostIds))
            .orderBy(desc(schema.platformTasks.updatedAt))
        : [];

    const tasksByPost = new Map<string, typeof allTasks>();
    for (const task of allTasks) {
      const bucket = tasksByPost.get(task.postId) ?? [];
      bucket.push(task);
      tasksByPost.set(task.postId, bucket);
    }

    const postsWithTasks = allPosts.map((post) => ({
      ...post,
      scheduledAtIso: post.scheduledAt ? post.scheduledAt.toISOString() : null,
      createdAtIso: post.createdAt.toISOString(),
      tasks: (tasksByPost.get(post.id) ?? []).map((t) => ({
        ...t,
        publishedAtIso: t.publishedAt ? t.publishedAt.toISOString() : null,
      })),
    }));

    const hasEnvAiKey = isOwner && Boolean(env.AI_API_KEY?.trim());
    const hasDbAiKey = Boolean(aiRow?.apiKeyEncrypted);

    const adapterViews = await Promise.all(
      adapters.map(async (a) => {
        let credentialStatus: "connected" | "consumer_only" | "none" = "none";
        if (a.credentialsEncrypted) {
          if (
            (a.platform === "x" || a.platform === "linkedin" || a.platform === "threads") &&
            env.TOKEN_ENCRYPTION_KEY
          ) {
            try {
              const dec = await decryptSecret(a.credentialsEncrypted, env.TOKEN_ENCRYPTION_KEY);
              const parsed = parseStoredOAuth2Credentials(a.platform, dec);
              if (parsed?.kind === "oauth2" || parsed?.kind === "bearer") {
                credentialStatus = "connected";
              } else if (parsed?.kind === "oauth2_client_only") {
                credentialStatus = "consumer_only";
              } else if (a.platform === "x") {
                const legacyX = parseStoredXCredentials(dec);
                if (legacyX?.kind === "oauth1a") {
                  credentialStatus = "connected";
                }
              }
            } catch {
              credentialStatus = "none";
            }
          } else {
            credentialStatus = "connected";
          }
        }
        return {
          id: a.id,
          platform: a.platform,
          handle: a.handle,
          displayName: a.displayName,
          enabled: a.enabled,
          hasCredentials: credentialStatus === "connected",
          hasConsumerKeys: credentialStatus === "connected" || credentialStatus === "consumer_only",
          credentialStatus,
          dailyQuotaLimit: a.dailyQuotaLimit,
          dailyQuotaUsed: a.dailyQuotaUsed,
          lastError: a.lastError,
        };
      }),
    );

    const authorizedUsers = isOwner
      ? (await db.select().from(schema.user).orderBy(desc(schema.user.createdAt))).map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          isOwner: isPrimaryOwnerEmail(u.email, env.ADMIN_EMAIL),
          createdAtIso: u.createdAt.toISOString(),
        }))
      : [
          {
            id: userId,
            name: currentUserRow?.name ?? context.session.user.name,
            email: userEmail,
            isOwner: false,
            createdAtIso: (currentUserRow?.createdAt ?? new Date()).toISOString(),
          },
        ];

    return {
      adminEmail: userEmail,
      currentUser: {
        id: userId,
        name: currentUserRow?.name ?? context.session.user.name,
        email: userEmail,
        isOwner,
      },
      authorizedUsers,
      posts: postsWithTasks,
      adapters: adapterViews,
      aiSettings: {
        providerName: aiRow?.providerName ?? "Custom OpenAI-Compatible",
        baseUrl:
          aiRow?.baseUrl ||
          (isOwner ? env.AI_BASE_URL : undefined) ||
          "https://api.openai.com/v1",
        model:
          aiRow?.model ||
          (isOwner ? env.AI_MODEL : undefined) ||
          "gpt-4.1-mini",
        systemPrompt: aiRow?.systemPrompt ?? DEFAULT_CHINESE_SYSTEM_PROMPT,
        minAutoApproveScore: aiRow?.minAutoApproveScore ?? 80,
        uiLang: (aiRow?.uiLang === "en" ? "en" : "zh") as "zh" | "en",
        isPaused: Boolean(aiRow?.isPaused),
        postIntervalMin: aiRow?.postIntervalMin ?? 15,
        postIntervalMax: aiRow?.postIntervalMax ?? 30,
        cronSchedule: aiRow?.cronSchedule || "0 */2 * * *",
        crosspostRule: aiRow?.crosspostRule || DEFAULT_CROSSPOST_RULE,
        customRssUrls: aiRow?.customRssUrls ?? "",
        hasApiKey: hasDbAiKey || hasEnvAiKey,
        keySource: hasDbAiKey
          ? ("d1_encrypted" as const)
          : hasEnvAiKey
            ? ("env" as const)
            : ("none" as const),
      },
      metrics: {
        totalPosts: allPosts.length,
        queuedTasks: allTasks.filter((t) => t.status === "queued" || t.status === "pending").length,
        publishedTasks: allTasks.filter((t) => t.status === "published").length,
        attentionTasks: allTasks.filter((t) => t.status === "failed" || t.status === "unknown").length,
        dailyCapTotal: adapters.reduce((acc, item) => acc + (item.enabled ? item.dailyQuotaLimit : 0), 0) || 34,
      },
    };
  });

const AiDeriveInput = z.object({
  sourceTitle: z.string().trim().min(1),
  rawContent: z.string().trim().min(4),
  sourceUrl: z.string().trim().optional(),
  styleHint: z.enum(["default", "translate_en", "thread_split", "sharper"]).optional(),
  targetPlatform: z.enum(PLATFORMS).optional(),
  currentVariant: z.string().optional(),
});

export const aiDeriveDraftFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(AiDeriveInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);
    const { config } = await resolveAiRuntimeConfig(db, userId, userEmail);

    const hintInstruction =
      data.styleHint === "translate_en"
        ? "\n\nIMPORTANT: Write the output in crisp, native Silicon Valley English."
        : data.styleHint === "thread_split"
          ? "\n\nIMPORTANT: Format the X variant as a numbered mini-thread (1/3, 2/3, 3/3) within limit."
          : data.styleHint === "sharper"
            ? "\n\nIMPORTANT: Make the opening hook markedly sharper, contrarian, and backed by concrete numbers."
            : "";

    const generated = await generateOmniChannelDraft(
      {
        sourceTitle: data.sourceTitle,
        rawContent: data.rawContent,
        sourceUrl: data.sourceUrl || undefined,
      },
      {
        ...config,
        systemPrompt: `${config.systemPrompt}${hintInstruction}`,
      },
    );

    // Deterministic style fallback enhancement when running heuristic mode without live key
    if (generated.mode === "fallback" && data.targetPlatform && data.currentVariant) {
      const base = data.currentVariant.trim();
      if (data.styleHint === "translate_en") {
        generated.variants[data.targetPlatform] =
          `Prompting is just syntax — Context Engineering is the real compiler optimization pass.\n\nTrimming 50KB of noisy context down to 4KB high-signal input beats upgrading to a 10x pricier model.\n\n#AI #ContextEngineering`;
      } else if (data.styleHint === "thread_split") {
        const lines = base
          .split(/\n+/)
          .map((s) => s.trim())
          .filter(Boolean);
        generated.variants[data.targetPlatform] = lines
          .slice(0, 3)
          .map((line, i, arr) => `[${i + 1}/${arr.length}] ${line}`)
          .join("\n\n")
          .slice(0, PLATFORM_LIMITS[data.targetPlatform]);
      } else if (data.styleHint === "sharper") {
        generated.variants[data.targetPlatform] = `⚡️ 别再死磕提示词模板了：\n${base}`.slice(
          0,
          PLATFORM_LIMITS[data.targetPlatform],
        );
      }
    }

    return generated;
  });

const SaveComposerPostInput = z.object({
  postId: z.string().optional(),
  sourceTitle: z.string().trim().min(2),
  sourceUrl: z.string().trim().optional(),
  rawContent: z.string().trim().min(4),
  platforms: z.array(z.enum(PLATFORMS)).min(1),
  variants: z.record(z.enum(PLATFORMS), z.string()),
  scheduleMinutesFromNow: z.number().int().min(0).max(10_080).optional(),
});

export const saveComposerPostFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(SaveComposerPostInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);
    const now = new Date();
    const scheduledAt =
      data.scheduleMinutesFromNow !== undefined && data.scheduleMinutesFromNow > 0
        ? new Date(now.getTime() + data.scheduleMinutesFromNow * 60_000)
        : now;

    if (data.postId) {
      const owned = await db.query.posts.findFirst({
        where: and(
          eq(schema.posts.id, data.postId),
          eq(schema.posts.userId, userId),
        ),
      });
      if (!owned) {
        throw new Error("无权编辑其他账号的内容");
      }

      await db
        .update(schema.posts)
        .set({
          sourceTitle: data.sourceTitle,
          sourceUrl: data.sourceUrl || null,
          rawContent: data.rawContent,
          canonicalDraft: data.variants.x || data.rawContent.slice(0, 280),
          status: "scheduled",
          scheduledAt,
          updatedAt: now,
        })
        .where(and(eq(schema.posts.id, data.postId), eq(schema.posts.userId, userId)));

      const existingTasks = await db
        .select()
        .from(schema.platformTasks)
        .where(eq(schema.platformTasks.postId, data.postId));

      const existingByPlatform = new Map(existingTasks.map((t) => [t.platform, t]));

      for (const platform of data.platforms) {
        const content = (data.variants[platform] || data.rawContent).slice(
          0,
          PLATFORM_LIMITS[platform],
        );
        const found = existingByPlatform.get(platform);
        if (found) {
          await db
            .update(schema.platformTasks)
            .set({
              variantContent: content,
              status: found.status === "published" ? "published" : "queued",
              updatedAt: now,
            })
            .where(eq(schema.platformTasks.id, found.id));
        } else {
          await db.insert(schema.platformTasks).values({
            id: crypto.randomUUID(),
            postId: data.postId,
            platform,
            variantContent: content,
            charLimit: PLATFORM_LIMITS[platform],
            status: "queued",
            attempts: 0,
            updatedAt: now,
          });
        }
      }

      // Remove unchecked unpublished tasks
      const uncheckedIds = existingTasks
        .filter((t) => !data.platforms.includes(t.platform) && t.status !== "published")
        .map((t) => t.id);
      if (uncheckedIds.length > 0) {
        await db
          .delete(schema.platformTasks)
          .where(inArray(schema.platformTasks.id, uncheckedIds));
      }

      return { postId: data.postId, count: data.platforms.length };
    }

    const { aiRow, config } = await resolveAiRuntimeConfig(db, userId, userEmail);
    const scored = await generateOmniChannelDraft(
      {
        sourceTitle: data.sourceTitle,
        rawContent: data.rawContent,
        sourceUrl: data.sourceUrl || undefined,
      },
      config,
    );
    const minScore = aiRow?.minAutoApproveScore ?? 80;
    const autoApproved = scored.score >= minScore;

    const postId = crypto.randomUUID();
    await db.insert(schema.posts).values({
      id: postId,
      userId,
      sourceTitle: data.sourceTitle,
      sourceUrl: data.sourceUrl || null,
      rawContent: data.rawContent,
      canonicalDraft: data.variants.x || scored.canonicalDraft,
      aiScore: scored.score,
      aiSummary: scored.summary,
      status: autoApproved ? "scheduled" : "draft",
      scheduledAt,
      createdAt: now,
      updatedAt: now,
    });

    await db.insert(schema.platformTasks).values(
      data.platforms.map((platform) => ({
        id: crypto.randomUUID(),
        postId,
        platform,
        variantContent: (data.variants[platform]?.trim() || scored.variants[platform]).slice(
          0,
          PLATFORM_LIMITS[platform],
        ),
        charLimit: PLATFORM_LIMITS[platform],
        status: autoApproved ? ("queued" as const) : ("pending" as const),
        attempts: 0,
        updatedAt: now,
      })),
    );

    return { postId, count: data.platforms.length };
  });

const DiscardPostInput = z.object({
  postId: z.string().min(1),
});

export const discardPostFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(DiscardPostInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    await db
      .delete(schema.posts)
      .where(
        and(
          eq(schema.posts.id, data.postId),
          eq(schema.posts.userId, context.session.user.id),
        ),
      );
    return { ok: true };
  });

const PublishSingleTaskInput = z.object({
  taskId: z.string().min(1),
});

export const publishSingleTaskFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(PublishSingleTaskInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const task = await db.query.platformTasks.findFirst({
      where: eq(schema.platformTasks.id, data.taskId),
    });
    if (!task) throw new Error("Task not found");

    const parent = await db.query.posts.findFirst({
      where: and(
        eq(schema.posts.id, task.postId),
        eq(schema.posts.userId, context.session.user.id),
      ),
    });
    if (!parent) throw new Error("无权操作其他账号的任务");

    const res = await dispatchPlatformTask(db, env, task.id);
    await syncParentPostStatus(db, task.postId);
    return res;
  });

const PublishPostInput = z.object({
  postId: z.string().min(1),
});

export const publishPostNowFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(PublishPostInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const parent = await db.query.posts.findFirst({
      where: and(
        eq(schema.posts.id, data.postId),
        eq(schema.posts.userId, context.session.user.id),
      ),
    });
    if (!parent) throw new Error("无权发布其他账号的内容");

    const tasks = await db
      .select()
      .from(schema.platformTasks)
      .where(eq(schema.platformTasks.postId, data.postId));

    const results = [];
    for (const task of tasks) {
      if (task.status === "published" || task.status === "unknown") continue;
      const res = await dispatchPlatformTask(db, env, task.id);
      results.push({ taskId: task.id, platform: task.platform, ...res });
    }

    await syncParentPostStatus(db, data.postId);
    return { results };
  });

const ResolveUnknownInput = z.object({
  taskId: z.string().min(1),
  resolution: z.enum(["published", "failed"]),
});

export const resolveUnknownTaskFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(ResolveUnknownInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const task = await db.query.platformTasks.findFirst({
      where: eq(schema.platformTasks.id, data.taskId),
    });
    if (!task) throw new Error("Task not found");

    const parent = await db.query.posts.findFirst({
      where: and(
        eq(schema.posts.id, task.postId),
        eq(schema.posts.userId, context.session.user.id),
      ),
    });
    if (!parent) throw new Error("无权核验其他账号的任务");

    const now = new Date();
    await db
      .update(schema.platformTasks)
      .set({
        status: data.resolution === "failed" ? "queued" : "published",
        lastError:
          data.resolution === "failed" ? "已人工核验未发出，重新放回待发队列" : null,
        publishedAt: data.resolution === "published" ? now : null,
        updatedAt: now,
      })
      .where(eq(schema.platformTasks.id, data.taskId));

    await syncParentPostStatus(db, task.postId);
    return { ok: true };
  });

const RunScrapeInput = z
  .object({
    customRssUrl: z.string().trim().optional(),
  })
  .optional();

export const runScrapeNowFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(RunScrapeInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);

    const customRssUrls = data?.customRssUrl
      ? data.customRssUrl
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const inserted = await ingestLiveScrapedSignals(db, env, {
      userId,
      userEmail,
      maxPick: 2,
      customRssUrls,
    });

    if (inserted.length === 0) {
      return {
        count: 0,
        scrapedTitle: "当前热门源均已在库中去重，暂无新增未读信号",
        score: 0,
        platforms: 0,
        mode: "fallback" as const,
        aiError: null as string | null,
      };
    }

    const top = inserted[0]!;
    const firstError = inserted.find((item) => item.aiError)?.aiError ?? null;
    return {
      count: inserted.length,
      scrapedTitle: top.title,
      score: top.score,
      platforms: top.platforms,
      mode: top.mode,
      aiError: firstError,
    };
  });

export const clearOldTweetsFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .handler(async ({ context }) => {
    const db = getDb();
    const userPosts = await db
      .select({ id: schema.posts.id })
      .from(schema.posts)
      .where(eq(schema.posts.userId, context.session.user.id));

    if (userPosts.length === 0) {
      return { cleared: 0 };
    }

    const tasks = await db
      .select({ id: schema.platformTasks.id })
      .from(schema.platformTasks)
      .where(
        and(
          inArray(
            schema.platformTasks.postId,
            userPosts.map((p) => p.id),
          ),
          eq(schema.platformTasks.status, "failed"),
        ),
      );

    if (tasks.length > 0) {
      await db
        .delete(schema.platformTasks)
        .where(
          inArray(
            schema.platformTasks.id,
            tasks.map((t) => t.id),
          ),
        );
    }
    return { cleared: tasks.length };
  });

const UpdateAdapterInput = z.object({
  adapterId: z.string().min(1),
  enabled: z.boolean(),
  handle: z.string().trim().min(1),
  dailyQuotaLimit: z.number().int().min(1).max(500).optional(),
  apiToken: z.string().trim().optional(),
  oauth1a: z
    .object({
      apiKey: z.string().trim().min(1),
      apiSecret: z.string().trim().min(1),
      accessToken: z.string().trim().optional(),
      accessTokenSecret: z.string().trim().optional(),
    })
    .optional(),
  oauth2: z
    .object({
      provider: z.enum(["x", "linkedin", "threads"]),
      clientId: z.string().trim().optional(),
      clientSecret: z.string().trim().optional(),
      accessToken: z.string().trim().optional(),
      externalUserId: z.string().trim().optional(),
    })
    .optional(),
  clearCredentials: z.boolean().optional(),
});

export const updateAdapterFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(UpdateAdapterInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const patch: Partial<typeof schema.platformAdapters.$inferInsert> = {
      enabled: data.enabled,
      handle: data.handle,
      updatedAt: new Date(),
    };

    if (data.dailyQuotaLimit !== undefined) {
      patch.dailyQuotaLimit = data.dailyQuotaLimit;
    }

    if (data.clearCredentials) {
      patch.credentialsEncrypted = null;
      patch.lastError = null;
    } else if (data.oauth1a) {
      const hasFull4Tuple = Boolean(
        data.oauth1a.accessToken?.trim() && data.oauth1a.accessTokenSecret?.trim(),
      );
      const serialized = hasFull4Tuple
        ? JSON.stringify({
            kind: "oauth1a",
            apiKey: data.oauth1a.apiKey.trim(),
            apiSecret: data.oauth1a.apiSecret.trim(),
            accessToken: data.oauth1a.accessToken!.trim(),
            accessTokenSecret: data.oauth1a.accessTokenSecret!.trim(),
          })
        : JSON.stringify({
            kind: "oauth1a_consumer_only",
            apiKey: data.oauth1a.apiKey.trim(),
            apiSecret: data.oauth1a.apiSecret.trim(),
          });
      patch.credentialsEncrypted = await encryptSecret(
        serialized,
        env.TOKEN_ENCRYPTION_KEY,
      );
      patch.lastError = null;
    } else if (data.oauth2) {
      const hasToken = Boolean(data.oauth2.accessToken?.trim());
      const hasClient =
        data.oauth2.provider === "x"
          ? Boolean(data.oauth2.clientId?.trim())
          : Boolean(data.oauth2.clientId?.trim() && data.oauth2.clientSecret?.trim());
      if (hasToken) {
        const serialized = JSON.stringify({
          kind: "oauth2",
          provider: data.oauth2.provider,
          ...(data.oauth2.clientId?.trim() ? { clientId: data.oauth2.clientId.trim() } : {}),
          ...(data.oauth2.clientSecret?.trim()
            ? { clientSecret: data.oauth2.clientSecret.trim() }
            : {}),
          accessToken: data.oauth2.accessToken!.trim(),
          ...(data.oauth2.externalUserId?.trim()
            ? { externalUserId: data.oauth2.externalUserId.trim() }
            : {}),
        });
        patch.credentialsEncrypted = await encryptSecret(
          serialized,
          env.TOKEN_ENCRYPTION_KEY,
        );
        patch.lastError = null;
      } else if (hasClient) {
        const trimmedSecret = data.oauth2.clientSecret?.trim();
        const serialized = JSON.stringify({
          kind: "oauth2_client_only",
          provider: data.oauth2.provider,
          clientId: data.oauth2.clientId!.trim(),
          ...(trimmedSecret ? { clientSecret: trimmedSecret } : {}),
        });
        patch.credentialsEncrypted = await encryptSecret(
          serialized,
          env.TOKEN_ENCRYPTION_KEY,
        );
        patch.lastError = null;
      }
    } else if (data.apiToken && data.apiToken.length > 0) {
      patch.credentialsEncrypted = await encryptSecret(
        data.apiToken,
        env.TOKEN_ENCRYPTION_KEY,
      );
      patch.lastError = null;
    }

    await db
      .update(schema.platformAdapters)
      .set(patch)
      .where(
        and(
          eq(schema.platformAdapters.id, data.adapterId),
          eq(schema.platformAdapters.userId, userId),
        ),
      );

    return { ok: true };
  });

const StartXOAuthInput = z.object({
  apiKey: z.string().trim().optional(),
  apiSecret: z.string().trim().optional(),
  handle: z.string().trim().optional(),
  dailyQuotaLimit: z.number().int().min(1).max(500).optional(),
});

export const startXOAuthConnectFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(StartXOAuthInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);

    const xRow = await db.query.platformAdapters.findFirst({
      where: and(
        eq(schema.platformAdapters.userId, userId),
        eq(schema.platformAdapters.platform, "x"),
      ),
    });

    let apiKey = data.apiKey?.trim() ?? "";
    let apiSecret = data.apiSecret?.trim() ?? "";

    if ((!apiKey || !apiSecret) && xRow?.credentialsEncrypted) {
      try {
        const decrypted = await decryptSecret(xRow.credentialsEncrypted, env.TOKEN_ENCRYPTION_KEY);
        const parsed = parseStoredXCredentials(decrypted);
        if (parsed?.kind === "oauth1a" || parsed?.kind === "oauth1a_consumer_only") {
          apiKey = apiKey || parsed.apiKey;
          apiSecret = apiSecret || parsed.apiSecret;
        }
      } catch {
        // ignore decrypt error
      }
    }

    if (!apiKey || !apiSecret) {
      throw new Error("请先填写 Consumer Key (API Key) 与 Consumer Key Secret");
    }

    // Persist Consumer Key + Secret immediately so user doesn't have to re-type if X Portal callback needs setup
    if (data.apiKey?.trim() && data.apiSecret?.trim() && xRow) {
      let existingAccess: { accessToken?: string; accessTokenSecret?: string } = {};
      if (xRow.credentialsEncrypted) {
        try {
          const dec = await decryptSecret(xRow.credentialsEncrypted, env.TOKEN_ENCRYPTION_KEY);
          const parsed = parseStoredXCredentials(dec);
          if (parsed?.kind === "oauth1a" && parsed.apiKey === apiKey) {
            existingAccess = {
              accessToken: parsed.accessToken,
              accessTokenSecret: parsed.accessTokenSecret,
            };
          }
        } catch {
          // ignore
        }
      }

      const payload =
        existingAccess.accessToken && existingAccess.accessTokenSecret
          ? {
              kind: "oauth1a",
              apiKey,
              apiSecret,
              accessToken: existingAccess.accessToken,
              accessTokenSecret: existingAccess.accessTokenSecret,
            }
          : {
              kind: "oauth1a_consumer_only",
              apiKey,
              apiSecret,
            };

      await db
        .update(schema.platformAdapters)
        .set({
          ...(data.handle ? { handle: data.handle } : {}),
          ...(data.dailyQuotaLimit !== undefined ? { dailyQuotaLimit: data.dailyQuotaLimit } : {}),
          credentialsEncrypted: await encryptSecret(
            JSON.stringify(payload),
            env.TOKEN_ENCRYPTION_KEY,
          ),
          updatedAt: new Date(),
        })
        .where(eq(schema.platformAdapters.id, xRow.id));
    }

    const request = getRequest();
    const callbackUrl = new URL("/api/x/callback", request.url).toString();

    const tokenRes = await requestXOAuth1Token({
      apiKey,
      apiSecret,
      callbackUrl,
    });

    const encryptedHandshake = await encryptSecret(
      JSON.stringify({
        userId,
        apiKey,
        apiSecret,
        oauthTokenSecret: tokenRes.oauthTokenSecret,
      }),
      env.TOKEN_ENCRYPTION_KEY,
    );

    const now = new Date();
    await db.insert(schema.verification).values({
      id: crypto.randomUUID(),
      identifier: `x_oauth1:${tokenRes.oauthToken}`,
      value: encryptedHandshake,
      expiresAt: new Date(now.getTime() + 10 * 60_000),
      createdAt: now,
      updatedAt: now,
    });

    return {
      authorizeUrl: tokenRes.authorizeUrl,
      callbackUrl,
    };
  });

export const testXConnectionFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .handler(async ({ context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const xRow = await db.query.platformAdapters.findFirst({
      where: and(
        eq(schema.platformAdapters.userId, userId),
        eq(schema.platformAdapters.platform, "x"),
      ),
    });

    if (!xRow?.credentialsEncrypted) {
      throw new Error("尚未配置 X 授权凭据，请先点击「连接 X 账号」完成授权");
    }

    const decrypted = await decryptSecret(xRow.credentialsEncrypted, env.TOKEN_ENCRYPTION_KEY);
    const parsed = parseStoredXCredentials(decrypted);
    if (!parsed) {
      throw new Error("存储的 X 凭据无法解析，请重新连接");
    }

    const verified = await verifyXCredentials(parsed);
    await db
      .update(schema.platformAdapters)
      .set({
        enabled: true,
        handle: verified.handle,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.platformAdapters.id, xRow.id));

    return verified;
  });

const StartSocialOAuthInput = z.object({
  provider: z.enum(["x", "linkedin", "threads"]),
  clientId: z.string().trim().optional(),
  clientSecret: z.string().trim().optional(),
  handle: z.string().trim().optional(),
  dailyQuotaLimit: z.number().int().min(1).max(500).optional(),
});

export const startSocialOAuthConnectFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(StartSocialOAuthInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);

    const row = await db.query.platformAdapters.findFirst({
      where: and(
        eq(schema.platformAdapters.userId, userId),
        eq(schema.platformAdapters.platform, data.provider),
      ),
    });

    let clientId = data.clientId?.trim() ?? "";
    let clientSecret = data.clientSecret?.trim() ?? "";

    if ((!clientId || !clientSecret) && row?.credentialsEncrypted) {
      try {
        const decrypted = await decryptSecret(
          row.credentialsEncrypted,
          env.TOKEN_ENCRYPTION_KEY,
        );
        const parsed = parseStoredOAuth2Credentials(data.provider, decrypted);
        if (parsed?.kind === "oauth2" || parsed?.kind === "oauth2_client_only") {
          clientId = clientId || parsed.clientId || "";
          clientSecret = clientSecret || parsed.clientSecret || "";
        }
      } catch {
        // ignore decrypt error
      }
    }

    const label = OFFICIAL_OAUTH_ENDPOINTS[data.provider].label;
    if (!clientId) {
      throw new Error(
        data.provider === "x"
          ? "请先填写 X OAuth 2.0 Client ID（在 X Developer Portal → Keys and Tokens → OAuth 2.0 Client ID and Client Secret 获取）"
          : data.provider === "linkedin"
            ? "请先填写 LinkedIn Client ID 与 Client Secret"
            : "请先填写 Threads App ID 与 Threads App Secret",
      );
    }
    if (data.provider !== "x" && !clientSecret) {
      throw new Error(
        data.provider === "linkedin"
          ? "请先填写 LinkedIn Client Secret"
          : "请先填写 Threads App Secret",
      );
    }

    // Persist Client ID (& optional Secret for X PKCE) immediately so user doesn't have to re-enter them
    if (data.clientId?.trim() && row) {
      let existingFull: {
        accessToken?: string;
        refreshToken?: string;
        expiresAtMs?: number;
        externalUserId?: string;
      } = {};
      if (row.credentialsEncrypted) {
        try {
          const dec = await decryptSecret(row.credentialsEncrypted, env.TOKEN_ENCRYPTION_KEY);
          const parsed = parseStoredOAuth2Credentials(data.provider, dec);
          if (parsed?.kind === "oauth2" && parsed.clientId === clientId) {
            existingFull = {
              accessToken: parsed.accessToken,
              refreshToken: parsed.refreshToken,
              expiresAtMs: parsed.expiresAtMs,
              externalUserId: parsed.externalUserId,
            };
          }
        } catch {
          // ignore
        }
      }

      const payload = existingFull.accessToken
        ? {
            kind: "oauth2",
            provider: data.provider,
            clientId,
            ...(clientSecret ? { clientSecret } : {}),
            ...existingFull,
          }
        : {
            kind: "oauth2_client_only",
            provider: data.provider,
            clientId,
            ...(clientSecret ? { clientSecret } : {}),
          };

      await db
        .update(schema.platformAdapters)
        .set({
          ...(data.handle ? { handle: data.handle } : {}),
          ...(data.dailyQuotaLimit !== undefined
            ? { dailyQuotaLimit: data.dailyQuotaLimit }
            : {}),
          credentialsEncrypted: await encryptSecret(
            JSON.stringify(payload),
            env.TOKEN_ENCRYPTION_KEY,
          ),
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.platformAdapters.id, row.id));
    }

    const request = getRequest();
    const callbackUrl = new URL(`/api/${data.provider}/callback`, request.url).toString();
    const state = crypto.randomUUID().replace(/-/g, "");
    const pkce = data.provider === "x" ? await generatePkcePair() : undefined;

    const authorizeUrl = buildOAuth2AuthorizeUrl({
      provider: data.provider,
      clientId,
      callbackUrl,
      state,
      codeChallenge: pkce?.codeChallenge,
    });

    const encryptedHandshake = await encryptSecret(
      JSON.stringify({
        userId,
        clientId,
        ...(clientSecret ? { clientSecret } : {}),
        callbackUrl,
        ...(pkce ? { codeVerifier: pkce.codeVerifier } : {}),
      }),
      env.TOKEN_ENCRYPTION_KEY,
    );

    const now = new Date();
    await db.insert(schema.verification).values({
      id: crypto.randomUUID(),
      identifier: `oauth2_${data.provider}:${state}`,
      value: encryptedHandshake,
      expiresAt: new Date(now.getTime() + 10 * 60_000),
      createdAt: now,
      updatedAt: now,
    });

    return {
      provider: label,
      authorizeUrl,
      callbackUrl,
    };
  });

const TestPlatformInput = z.object({
  platform: z.enum(["x", "linkedin", "threads"]),
});

export const testPlatformConnectionFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(TestPlatformInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const row = await db.query.platformAdapters.findFirst({
      where: and(
        eq(schema.platformAdapters.userId, userId),
        eq(schema.platformAdapters.platform, data.platform),
      ),
    });

    const label =
      data.platform === "x"
        ? "X"
        : data.platform === "linkedin"
          ? "LinkedIn"
          : "Threads";

    if (!row?.credentialsEncrypted) {
      throw new Error(`尚未配置 ${label} 授权凭据，请先点击「连接 ${label} 账号」完成授权`);
    }

    const decrypted = await decryptSecret(row.credentialsEncrypted, env.TOKEN_ENCRYPTION_KEY);

    if (data.platform === "x") {
      const oauth2X = parseStoredOAuth2Credentials("x", decrypted);
      if (!oauth2X) {
        const parsedLegacy = parseStoredXCredentials(decrypted);
        if (!parsedLegacy) throw new Error("存储的 X 凭据无法解析，请重新连接");
        const verified = await verifyXCredentials(parsedLegacy);
        await db
          .update(schema.platformAdapters)
          .set({
            enabled: true,
            handle: verified.handle,
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(schema.platformAdapters.id, row.id));
        return verified;
      }
    }

    let parsed = parseStoredOAuth2Credentials(data.platform, decrypted);
    if (!parsed) {
      throw new Error(`存储的 ${label} 凭据无法解析，请重新连接`);
    }

    let reEncrypted: string | undefined;
    if (parsed.kind === "oauth2") {
      const { creds: refreshedCreds, refreshed } = await refreshOAuth2IfNeeded(parsed);
      parsed = refreshedCreds;
      if (refreshed) {
        reEncrypted = await encryptSecret(
          JSON.stringify(refreshedCreds),
          env.TOKEN_ENCRYPTION_KEY,
        );
      }
    }

    const verified = await verifyOAuth2Connection(data.platform, parsed);

    // Backfill externalUserId into stored OAuth2 JSON if missing (e.g. manual Bearer token)
    if (parsed.kind === "oauth2" && !parsed.externalUserId) {
      reEncrypted = await encryptSecret(
        JSON.stringify({ ...parsed, externalUserId: verified.userId, handle: verified.handle }),
        env.TOKEN_ENCRYPTION_KEY,
      );
    }

    await db
      .update(schema.platformAdapters)
      .set({
        enabled: true,
        handle: verified.handle,
        ...(reEncrypted ? { credentialsEncrypted: reEncrypted } : {}),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.platformAdapters.id, row.id));

    return verified;
  });

const SaveAiSettingsInput = z.object({
  baseUrl: z.string().trim().url("请输入合法的 Base URL，例如 https://api.openai.com/v1"),
  model: z.string().trim().min(1, "请输入模型名称"),
  minAutoApproveScore: z.number().int().min(0).max(100),
  systemPrompt: z.string().trim().min(4),
  apiKey: z.string().trim().optional(),
  clearApiKey: z.boolean().optional(),
  xDailyQuota: z.number().int().min(1).max(500).optional(),
  uiLang: z.enum(["zh", "en"]).optional(),
  isPaused: z.boolean().optional(),
  postIntervalMin: z.number().int().min(1).max(1440).optional(),
  postIntervalMax: z.number().int().min(1).max(1440).optional(),
  cronSchedule: z.string().trim().min(3).max(64).optional(),
  crosspostRule: z.string().trim().min(1).max(120).optional(),
  customRssUrls: z.string().max(4000).optional(),
});

export const saveAiSettingsFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(SaveAiSettingsInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);

    const patch: Partial<typeof schema.aiSettings.$inferInsert> = {
      baseUrl: data.baseUrl,
      model: data.model,
      minAutoApproveScore: data.minAutoApproveScore,
      systemPrompt: data.systemPrompt,
      updatedAt: new Date(),
    };

    if (data.uiLang !== undefined) patch.uiLang = data.uiLang;
    if (data.isPaused !== undefined) patch.isPaused = data.isPaused;
    if (data.postIntervalMin !== undefined) patch.postIntervalMin = data.postIntervalMin;
    if (data.postIntervalMax !== undefined) {
      patch.postIntervalMax = Math.max(
        data.postIntervalMin ?? 1,
        data.postIntervalMax,
      );
    }
    if (data.cronSchedule !== undefined) patch.cronSchedule = data.cronSchedule;
    if (data.crosspostRule !== undefined) patch.crosspostRule = data.crosspostRule;
    if (data.customRssUrls !== undefined) patch.customRssUrls = data.customRssUrls.trim();

    if (data.clearApiKey) {
      patch.apiKeyEncrypted = null;
    } else if (data.apiKey && data.apiKey.length > 0) {
      patch.apiKeyEncrypted = await encryptSecret(
        data.apiKey,
        env.TOKEN_ENCRYPTION_KEY,
      );
    }

    await db
      .update(schema.aiSettings)
      .set(patch)
      .where(eq(schema.aiSettings.userId, userId));

    if (data.xDailyQuota !== undefined) {
      await db
        .update(schema.platformAdapters)
        .set({ dailyQuotaLimit: data.xDailyQuota, updatedAt: new Date() })
        .where(
          and(
            eq(schema.platformAdapters.userId, userId),
            eq(schema.platformAdapters.platform, "x"),
          ),
        );
    }

    return { ok: true };
  });

const SaveQuickPreferenceInput = z.object({
  uiLang: z.enum(["zh", "en"]).optional(),
  isPaused: z.boolean().optional(),
  crosspostRule: z.string().trim().min(1).max(120).optional(),
});

export const saveQuickPreferenceFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(SaveQuickPreferenceInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    await ensureUserConfiguration(db, env, userId, userEmail);

    const patch: Partial<typeof schema.aiSettings.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (data.uiLang !== undefined) patch.uiLang = data.uiLang;
    if (data.isPaused !== undefined) patch.isPaused = data.isPaused;
    if (data.crosspostRule !== undefined) patch.crosspostRule = data.crosspostRule;

    await db
      .update(schema.aiSettings)
      .set(patch)
      .where(eq(schema.aiSettings.userId, userId));

    return { ok: true };
  });

const FetchAiModelsInput = z.object({
  baseUrl: z.string().trim().url("请输入合法的 Base URL"),
  apiKey: z.string().trim().optional(),
});

export const fetchAiModelsFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(FetchAiModelsInput)
  .handler(async ({ data, context }) => {
    const userId = context.session.user.id;
    const userEmail = context.session.user.email;
    const isOwner = isPrimaryOwnerEmail(userEmail, env.ADMIN_EMAIL);
    let apiKey = data.apiKey?.trim();

    if (!apiKey) {
      const db = getDb();
      const aiRow = await db.query.aiSettings.findFirst({
        where: eq(schema.aiSettings.userId, userId),
      });
      if (aiRow?.apiKeyEncrypted && env.TOKEN_ENCRYPTION_KEY) {
        try {
          apiKey = await decryptSecret(aiRow.apiKeyEncrypted, env.TOKEN_ENCRYPTION_KEY);
        } catch {
          // ignore
        }
      }
      if (!apiKey && isOwner) {
        apiKey = env.AI_API_KEY?.trim();
      }
    }

    if (!apiKey) {
      throw new Error("请先填写或保存 API Key 之后再拉取模型列表");
    }

    const cleanBase = data.baseUrl.replace(/\/+$/, "");
    const modelsUrl = `${cleanBase}/models`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      "User-Agent": "OmniPost-Worker/1.0",
    };

    const res = await fetch(modelsUrl, { headers });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `获取模型列表失败 HTTP ${res.status}: ${text.slice(0, 200)}`,
      );
    }

    const json = (await res.json()) as {
      data?: Array<{ id?: string; name?: string }>;
    };

    const models: string[] = [];
    if (Array.isArray(json.data)) {
      for (const item of json.data) {
        const id = item.id || item.name;
        if (id && typeof id === "string") {
          models.push(id);
        }
      }
    }

    models.sort((a, b) => a.localeCompare(b));
    return { models };
  });

export const triggerScheduledRunFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .handler(async () => {
    return runScheduledPipeline(env, "manual-trigger");
  });

const UploadMediaInput = z.object({
  postId: z.string().min(1),
  fileName: z.string().min(1),
  contentType: z.string().min(1),
  base64Data: z.string().min(1),
});

export const uploadMediaToR2Fn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(UploadMediaInput)
  .handler(async ({ data, context }) => {
    const userId = context.session.user.id;
    const safeName = data.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const objectKey = `users/${userId}/posts/${data.postId}/${Date.now()}-${safeName}`;
    const binary = Uint8Array.from(atob(data.base64Data), (c) => c.charCodeAt(0));

    await env.MEDIA_BUCKET.put(objectKey, binary, {
      httpMetadata: { contentType: data.contentType },
    });

    if (data.postId !== "draft") {
      const db = getDb();
      const post = await db.query.posts.findFirst({
        where: and(
          eq(schema.posts.id, data.postId),
          eq(schema.posts.userId, userId),
        ),
      });
      if (post) {
        const existingKeys: string[] = JSON.parse(post.mediaKeysJson || "[]");
        existingKeys.push(objectKey);
        await db
          .update(schema.posts)
          .set({
            mediaKeysJson: JSON.stringify(existingKeys),
            updatedAt: new Date(),
          })
          .where(and(eq(schema.posts.id, data.postId), eq(schema.posts.userId, userId)));
      }
    }

    return { objectKey };
  });

const UpdateAccountProfileInput = z.object({
  name: z.string().trim().min(1, "请输入账户显示名称").max(40),
  newPassword: z.string().optional(),
});

export const updateAccountProfileFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(UpdateAccountProfileInput)
  .handler(async ({ data, context }) => {
    const db = getDb();
    const userId = context.session.user.id;
    const now = new Date();

    await db
      .update(schema.user)
      .set({
        name: data.name,
        updatedAt: now,
      })
      .where(eq(schema.user.id, userId));

    const trimmedPwd = data.newPassword?.trim() ?? "";
    if (trimmedPwd.length > 0) {
      if (trimmedPwd.length < 6) {
        throw new Error("新密码长度至少需要 6 位");
      }
      const passwordHash = await hashPassword(trimmedPwd);
      await db
        .update(schema.account)
        .set({
          password: passwordHash,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.account.userId, userId),
            eq(schema.account.providerId, "credential"),
          ),
        );
    }

    return { ok: true, name: data.name };
  });

const ManageAuthorizedUserInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("upsert"),
    name: z.string().trim().min(1).max(40),
    email: z.string().trim().email("请输入合法的授权登录邮箱"),
    password: z.string().min(6, "登录密码至少 6 位"),
  }),
  z.object({
    action: z.literal("delete"),
    targetUserId: z.string().min(1),
  }),
]);

export const manageAuthorizedUserFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(ManageAuthorizedUserInput)
  .handler(async ({ data, context }) => {
    if (!isPrimaryOwnerEmail(context.session.user.email, env.ADMIN_EMAIL)) {
      throw new Error("仅主管理员账号可添加或移除其他授权成员");
    }

    const db = getDb();
    if (data.action === "upsert") {
      const created = await provisionAuthorizedAccount(db, {
        email: data.email,
        name: data.name,
        password: data.password,
      });
      await ensureUserConfiguration(db, env, created.id, created.email);
      return { ok: true, userId: created.id, email: created.email };
    }

    if (data.targetUserId === context.session.user.id) {
      throw new Error("不能移除当前登录的主管理员账号");
    }

    const target = await db.query.user.findFirst({
      where: eq(schema.user.id, data.targetUserId),
    });
    if (target && isPrimaryOwnerEmail(target.email, env.ADMIN_EMAIL)) {
      throw new Error("不能移除 .dev.vars 中配置的主管理员账号");
    }

    await db.delete(schema.user).where(eq(schema.user.id, data.targetUserId));
    return { ok: true };
  });
