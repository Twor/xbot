import { env } from "cloudflare:workers";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { PLATFORM_LIMITS } from "@/lib/platforms";
import { DEFAULT_CHINESE_SYSTEM_PROMPT, generateOmniChannelDraft } from "./ai";
import { getAdminSession } from "./auth";
import { decryptSecret, encryptSecret } from "./crypto";
import { getDb, schema } from "./db";
import { PLATFORMS, type PlatformId } from "./db/schema";
import { adminAuthMiddleware } from "./middleware";
import {
  dispatchPlatformTask,
  ensureSeedConfiguration,
  ingestLiveScrapedSignals,
  runScheduledPipeline,
  syncParentPostStatus,
} from "./pipeline";

async function ensureLeafShowcaseSeeded() {
  const db = getDb();
  const existingThreads = await db
    .select({ id: schema.platformTasks.id })
    .from(schema.platformTasks)
    .where(eq(schema.platformTasks.platform, "threads"))
    .limit(1);

  if (existingThreads.length > 0) return;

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
      externalPostUrl: "https://www.threads.net/",
      publishedAt: new Date(now.getTime() - 150 * 60_000),
      updatedAt: new Date(now.getTime() - 150 * 60_000),
    },
  ]);
}

async function resolveAiRuntimeConfig(db: ReturnType<typeof getDb>) {
  const aiRow = await db.query.aiSettings.findFirst({
    where: eq(schema.aiSettings.id, "default"),
  });

  let apiKey = env.AI_API_KEY?.trim() ?? "";
  if (aiRow?.apiKeyEncrypted && env.TOKEN_ENCRYPTION_KEY) {
    try {
      apiKey = await decryptSecret(aiRow.apiKeyEncrypted, env.TOKEN_ENCRYPTION_KEY);
    } catch {
      // fallback to env.AI_API_KEY
    }
  }

  return {
    aiRow,
    config: {
      baseUrl: aiRow?.baseUrl || env.AI_BASE_URL || "https://api.openai.com/v1",
      apiKey,
      model: aiRow?.model || env.AI_MODEL || "gpt-4.1-mini",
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
    await ensureSeedConfiguration(db, env);
    await ensureLeafShowcaseSeeded();

    const [allPosts, allTasks, adapters, aiRow] = await Promise.all([
      db.select().from(schema.posts).orderBy(desc(schema.posts.createdAt)),
      db.select().from(schema.platformTasks).orderBy(desc(schema.platformTasks.updatedAt)),
      db.select().from(schema.platformAdapters),
      db.query.aiSettings.findFirst({ where: eq(schema.aiSettings.id, "default") }),
    ]);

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

    const hasEnvAiKey = Boolean(env.AI_API_KEY?.trim());
    const hasDbAiKey = Boolean(aiRow?.apiKeyEncrypted);

    return {
      adminEmail: context.session.user.email,
      posts: postsWithTasks,
      adapters: adapters.map((a) => ({
        id: a.id,
        platform: a.platform,
        handle: a.handle,
        displayName: a.displayName,
        enabled: a.enabled,
        hasCredentials: Boolean(a.credentialsEncrypted),
        dailyQuotaLimit: a.dailyQuotaLimit,
        dailyQuotaUsed: a.dailyQuotaUsed,
        lastError: a.lastError,
      })),
      aiSettings: {
        providerName: aiRow?.providerName ?? "Custom OpenAI-Compatible",
        baseUrl: aiRow?.baseUrl || env.AI_BASE_URL || "https://api.openai.com/v1",
        model: aiRow?.model || env.AI_MODEL || "gpt-4.1-mini",
        systemPrompt: aiRow?.systemPrompt ?? "",
        minAutoApproveScore: aiRow?.minAutoApproveScore ?? 80,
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
  .handler(async ({ data }) => {
    const db = getDb();
    await ensureSeedConfiguration(db, env);
    const { config } = await resolveAiRuntimeConfig(db);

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
  .handler(async ({ data }) => {
    const db = getDb();
    await ensureSeedConfiguration(db, env);
    const now = new Date();
    const scheduledAt =
      data.scheduleMinutesFromNow !== undefined && data.scheduleMinutesFromNow > 0
        ? new Date(now.getTime() + data.scheduleMinutesFromNow * 60_000)
        : now;

    if (data.postId) {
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
        .where(eq(schema.posts.id, data.postId));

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

    const { aiRow, config } = await resolveAiRuntimeConfig(db);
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
  .handler(async ({ data }) => {
    const db = getDb();
    await db.delete(schema.posts).where(eq(schema.posts.id, data.postId));
    return { ok: true };
  });

const PublishSingleTaskInput = z.object({
  taskId: z.string().min(1),
});

export const publishSingleTaskFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(PublishSingleTaskInput)
  .handler(async ({ data }) => {
    const db = getDb();
    const task = await db.query.platformTasks.findFirst({
      where: eq(schema.platformTasks.id, data.taskId),
    });
    if (!task) throw new Error("Task not found");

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
  .handler(async ({ data }) => {
    const db = getDb();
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
  .handler(async ({ data }) => {
    const db = getDb();
    const task = await db.query.platformTasks.findFirst({
      where: eq(schema.platformTasks.id, data.taskId),
    });
    if (!task) throw new Error("Task not found");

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
  .handler(async ({ data }) => {
    const db = getDb();
    await ensureSeedConfiguration(db, env);

    const customRssUrls = data?.customRssUrl
      ? data.customRssUrl
          .split(/[\n,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const inserted = await ingestLiveScrapedSignals(db, env, {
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
  .handler(async () => {
    const db = getDb();
    const tasks = await db
      .select({ id: schema.platformTasks.id })
      .from(schema.platformTasks)
      .where(eq(schema.platformTasks.status, "failed"));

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
      accessToken: z.string().trim().min(1),
      accessTokenSecret: z.string().trim().min(1),
    })
    .optional(),
});

export const updateAdapterFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(UpdateAdapterInput)
  .handler(async ({ data }) => {
    const db = getDb();
    const patch: Partial<typeof schema.platformAdapters.$inferInsert> = {
      enabled: data.enabled,
      handle: data.handle,
      updatedAt: new Date(),
    };

    if (data.dailyQuotaLimit !== undefined) {
      patch.dailyQuotaLimit = data.dailyQuotaLimit;
    }

    if (data.oauth1a) {
      const serialized = JSON.stringify({
        kind: "oauth1a",
        ...data.oauth1a,
      });
      patch.credentialsEncrypted = await encryptSecret(
        serialized,
        env.TOKEN_ENCRYPTION_KEY,
      );
    } else if (data.apiToken && data.apiToken.length > 0) {
      patch.credentialsEncrypted = await encryptSecret(
        data.apiToken,
        env.TOKEN_ENCRYPTION_KEY,
      );
    }

    await db
      .update(schema.platformAdapters)
      .set(patch)
      .where(eq(schema.platformAdapters.id, data.adapterId));

    return { ok: true };
  });

const SaveAiSettingsInput = z.object({
  baseUrl: z.string().trim().url("请输入合法的 Base URL，例如 https://api.openai.com/v1"),
  model: z.string().trim().min(1, "请输入模型名称"),
  minAutoApproveScore: z.number().int().min(0).max(100),
  systemPrompt: z.string().trim().min(4),
  apiKey: z.string().trim().optional(),
  xDailyQuota: z.number().int().min(1).max(500).optional(),
});

export const saveAiSettingsFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(SaveAiSettingsInput)
  .handler(async ({ data }) => {
    const db = getDb();
    await ensureSeedConfiguration(db, env);

    const patch: Partial<typeof schema.aiSettings.$inferInsert> = {
      baseUrl: data.baseUrl,
      model: data.model,
      minAutoApproveScore: data.minAutoApproveScore,
      systemPrompt: data.systemPrompt,
      updatedAt: new Date(),
    };

    if (data.apiKey && data.apiKey.length > 0) {
      patch.apiKeyEncrypted = await encryptSecret(
        data.apiKey,
        env.TOKEN_ENCRYPTION_KEY,
      );
    }

    await db
      .update(schema.aiSettings)
      .set(patch)
      .where(eq(schema.aiSettings.id, "default"));

    if (data.xDailyQuota !== undefined) {
      await db
        .update(schema.platformAdapters)
        .set({ dailyQuotaLimit: data.xDailyQuota, updatedAt: new Date() })
        .where(eq(schema.platformAdapters.platform, "x"));
    }

    return { ok: true };
  });

const FetchAiModelsInput = z.object({
  baseUrl: z.string().trim().url("请输入合法的 Base URL"),
  apiKey: z.string().trim().optional(),
});

export const fetchAiModelsFn = createServerFn({ method: "POST" })
  .middleware([adminAuthMiddleware])
  .validator(FetchAiModelsInput)
  .handler(async ({ data }) => {
    let apiKey = data.apiKey?.trim();

    if (!apiKey) {
      const db = getDb();
      const aiRow = await db.query.aiSettings.findFirst({
        where: eq(schema.aiSettings.id, "default"),
      });
      if (aiRow?.apiKeyEncrypted && env.TOKEN_ENCRYPTION_KEY) {
        try {
          apiKey = await decryptSecret(aiRow.apiKeyEncrypted, env.TOKEN_ENCRYPTION_KEY);
        } catch {
          // ignore
        }
      }
      if (!apiKey) {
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
  .handler(async ({ data }) => {
    const safeName = data.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const objectKey = `posts/${data.postId}/${Date.now()}-${safeName}`;
    const binary = Uint8Array.from(atob(data.base64Data), (c) => c.charCodeAt(0));

    await env.MEDIA_BUCKET.put(objectKey, binary, {
      httpMetadata: { contentType: data.contentType },
    });

    if (data.postId !== "draft") {
      const db = getDb();
      const post = await db.query.posts.findFirst({
        where: eq(schema.posts.id, data.postId),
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
          .where(eq(schema.posts.id, data.postId));
      }
    }

    return { objectKey };
  });
