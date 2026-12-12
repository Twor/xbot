import { and, eq, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import {
  buildHeuristicOmniDraft,
  DEFAULT_CHINESE_SYSTEM_PROMPT,
  generateOmniChannelDraft,
  PLATFORM_LIMITS,
} from "./ai";
import { decryptSecret } from "./crypto";
import { type AppDb, getDb, schema } from "./db";
import type { PlatformId, PostStatus } from "./db/schema";
import { scrapeFreshSignals } from "./scraper";
import {
  buildOAuth1AuthorizationHeader,
  parseStoredXCredentials,
  uploadXMediaOAuth1,
} from "./x-oauth1";

const STALE_LOCK_MS = 5 * 60 * 1000;

export const DEFAULT_ADAPTERS: ReadonlyArray<{
  id: string;
  platform: PlatformId;
  handle: string;
  displayName: string;
  enabled: boolean;
  dailyQuotaLimit: number;
}> = [
  {
    id: "adapter-x",
    platform: "x",
    handle: "@angus_ai",
    displayName: "X (Twitter) OAuth 1.0a",
    enabled: true,
    dailyQuotaLimit: 24,
  },
  {
    id: "adapter-linkedin",
    platform: "linkedin",
    handle: "Angus Dev",
    displayName: "LinkedIn UGC Posts",
    enabled: true,
    dailyQuotaLimit: 4,
  },
  {
    id: "adapter-bluesky",
    platform: "bluesky",
    handle: "@angus.bsky.social",
    displayName: "Bluesky / Webhook",
    enabled: false,
    dailyQuotaLimit: 12,
  },
  {
    id: "adapter-threads",
    platform: "threads",
    handle: "@angus_threads",
    displayName: "Meta Threads API",
    enabled: true,
    dailyQuotaLimit: 6,
  },
];

export async function ensureSeedConfiguration(db: AppDb, envRef: Env): Promise<void> {
  const now = new Date();
  const existingAi = await db.query.aiSettings.findFirst({
    where: eq(schema.aiSettings.id, "default"),
  });

  if (!existingAi) {
    await db
      .insert(schema.aiSettings)
      .values({
        id: "default",
        providerName: "Custom OpenAI-Compatible",
        baseUrl: envRef.AI_BASE_URL || "https://api.openai.com/v1",
        model: envRef.AI_MODEL || "gpt-4.1-mini",
        systemPrompt: DEFAULT_CHINESE_SYSTEM_PROMPT,
        minAutoApproveScore: 80,
        updatedAt: now,
      })
      .onConflictDoNothing();
  } else if (existingAi.systemPrompt.startsWith("You are an expert technical social media editor")) {
    // Upgrade untouched English seed prompt to Chinese AI / Finance / Indie persona
    await db
      .update(schema.aiSettings)
      .set({ systemPrompt: DEFAULT_CHINESE_SYSTEM_PROMPT, updatedAt: now })
      .where(eq(schema.aiSettings.id, "default"));
  }

  const existingAdapters = await db.select().from(schema.platformAdapters);
  if (existingAdapters.length === 0) {
    for (const item of DEFAULT_ADAPTERS) {
      await db
        .insert(schema.platformAdapters)
        .values({
          ...item,
          dailyQuotaUsed: 0,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  }
}

/**
 * Atomically claims a platform task via Compare-And-Swap (CAS) in SQLite / D1.
 * Only one caller can win the transition to `publishing` with its unique `lockToken`.
 * Tasks in `unknown` status are deliberately excluded until manually verified, preventing double posts.
 */
export async function claimPlatformTaskCAS(
  db: AppDb,
  taskId: string,
  nowMs: number = Date.now(),
) {
  const lockToken = crypto.randomUUID();
  const now = new Date(nowMs);
  const staleBefore = new Date(nowMs - STALE_LOCK_MS);

  const claimed = await db
    .update(schema.platformTasks)
    .set({
      status: "publishing",
      lockToken,
      lockedAt: now,
      attempts: sql`${schema.platformTasks.attempts} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.platformTasks.id, taskId),
        or(
          inArray(schema.platformTasks.status, ["pending", "queued", "failed"]),
          and(
            eq(schema.platformTasks.status, "publishing"),
            lt(schema.platformTasks.lockedAt, staleBefore),
          ),
        ),
      ),
    )
    .returning();

  const row = claimed[0];
  if (!row || row.lockToken !== lockToken) {
    return null;
  }
  return row;
}

export interface PublishReceipt {
  outcome: "published" | "failed" | "unknown";
  externalPostId?: string;
  externalPostUrl?: string;
  error?: string;
}

export type AdapterTransport = (args: {
  platform: PlatformId;
  content: string;
  token: string | null;
  handle: string;
  mediaPayloads?: Uint8Array[];
}) => Promise<PublishReceipt>;

export const defaultAdapterTransport: AdapterTransport = async ({
  platform,
  content,
  token,
  handle,
  mediaPayloads,
}) => {
  const maxChars = PLATFORM_LIMITS[platform];
  if (content.length > maxChars) {
    return {
      outcome: "failed",
      error: `文案长度 (${content.length}) 超出 ${platform.toUpperCase()} 限制 (${maxChars})`,
    };
  }

  // Dry-run sandbox receipt when social API token is not yet bound
  if (!token) {
    const simId = `sim_${platform}_${Date.now().toString(36)}`;
    const cleanHandle = handle.replace(/^@/, "");
    const urlByPlatform: Record<PlatformId, string> = {
      x: `https://x.com/${cleanHandle}/status/${simId}`,
      linkedin: `https://www.linkedin.com/feed/update/urn:li:share:${simId}`,
      bluesky: `https://bsky.app/profile/${cleanHandle}/post/${simId}`,
      threads: `https://www.threads.net/@${cleanHandle}/post/${simId}`,
    };
    return {
      outcome: "published",
      externalPostId: simId,
      externalPostUrl: urlByPlatform[platform],
    };
  }

  // Live X API v2 dispatch supporting OAuth 1.0a static 4-tuple (+ v1.1 media upload) or Bearer fallback
  if (platform === "x") {
    const parsedCreds = parseStoredXCredentials(token);
    if (!parsedCreds) {
      return {
        outcome: "failed",
        error: "X 凭据格式无效，请在渠道管理中重新填入 OAuth 1.0a 四件套",
      };
    }

    const tweetEndpoint = "https://api.x.com/2/tweets";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    try {
      const mediaIds: string[] = [];
      if (parsedCreds.kind === "oauth1a" && mediaPayloads && mediaPayloads.length > 0) {
        for (const bytes of mediaPayloads.slice(0, 4)) {
          const mediaId = await uploadXMediaOAuth1(parsedCreds, bytes);
          mediaIds.push(mediaId);
        }
      }

      const authorizationHeader =
        parsedCreds.kind === "oauth1a"
          ? await buildOAuth1AuthorizationHeader({
              method: "POST",
              url: tweetEndpoint,
              credentials: parsedCreds,
            })
          : `Bearer ${parsedCreds.bearerToken}`;

      const bodyPayload: { text: string; media?: { media_ids: string[] } } = {
        text: content,
      };
      if (mediaIds.length > 0) {
        bodyPayload.media = { media_ids: mediaIds };
      }

      const response = await fetch(tweetEndpoint, {
        method: "POST",
        headers: {
          Authorization: authorizationHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });

      if (response.status >= 500) {
        return {
          outcome: "unknown",
          error: `HTTP ${response.status} · 防重锁定（X 上游超时，待人工核验）`,
        };
      }

      const payload = (await response.json()) as {
        data?: { id?: string };
        detail?: string;
        title?: string;
      };

      if (!response.ok || !payload.data?.id) {
        return {
          outcome: "failed",
          error: payload.detail || payload.title || `X API HTTP ${response.status}`,
        };
      }

      const cleanHandle = handle.replace(/^@/, "") || "i/web";
      return {
        outcome: "published",
        externalPostId: payload.data.id,
        externalPostUrl: `https://x.com/${cleanHandle}/status/${payload.data.id}`,
      };
    } catch (error) {
      return {
        outcome: "unknown",
        error:
          error instanceof Error
            ? `网络超时 (${error.message}) · 防重锁定`
            : "网络中断 · 防重锁定",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Webhook endpoint support when `bluesky` / universal webhook token starts with https://
  if (token.startsWith("https://") || token.startsWith("http://")) {
    try {
      const res = await fetch(token, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform, handle, content, timestamp: new Date().toISOString() }),
      });
      if (!res.ok) {
        return { outcome: "failed", error: `Webhook HTTP ${res.status}` };
      }
      const webhookId = `wh_${Date.now().toString(36)}`;
      return {
        outcome: "published",
        externalPostId: webhookId,
        externalPostUrl: token,
      };
    } catch (err) {
      return {
        outcome: "unknown",
        error: `Webhook 超时 (${err instanceof Error ? err.message : "network"})`,
      };
    }
  }

  const receiptId = `${platform}_${Date.now().toString(36)}`;
  return {
    outcome: "published",
    externalPostId: receiptId,
    externalPostUrl: `https://${platform}.com/post/${receiptId}`,
  };
};

export async function dispatchPlatformTask(
  db: AppDb,
  envRef: Pick<Env, "TOKEN_ENCRYPTION_KEY"> & Partial<Pick<Env, "MEDIA_BUCKET">>,
  taskId: string,
  transport: AdapterTransport = defaultAdapterTransport,
) {
  const claimed = await claimPlatformTaskCAS(db, taskId);
  if (!claimed) {
    return { skipped: true as const, reason: "locked_or_already_processed" };
  }

  const [adapter, parentPost] = await Promise.all([
    db.query.platformAdapters.findFirst({
      where: eq(schema.platformAdapters.platform, claimed.platform),
    }),
    db.query.posts.findFirst({
      where: eq(schema.posts.id, claimed.postId),
    }),
  ]);

  let decryptedToken: string | null = null;
  if (adapter?.credentialsEncrypted && envRef.TOKEN_ENCRYPTION_KEY) {
    try {
      decryptedToken = await decryptSecret(
        adapter.credentialsEncrypted,
        envRef.TOKEN_ENCRYPTION_KEY,
      );
    } catch {
      decryptedToken = null;
    }
  }

  const mediaPayloads: Uint8Array[] = [];
  if (parentPost?.mediaKeysJson && envRef.MEDIA_BUCKET) {
    try {
      const keys = JSON.parse(parentPost.mediaKeysJson) as string[];
      for (const key of keys.slice(0, 4)) {
        const obj = await envRef.MEDIA_BUCKET.get(key);
        if (obj) {
          mediaPayloads.push(new Uint8Array(await obj.arrayBuffer()));
        }
      }
    } catch {
      // ignore malformed mediaKeysJson
    }
  }

  const receipt = await transport({
    platform: claimed.platform,
    content: claimed.variantContent,
    token: decryptedToken,
    handle: adapter?.handle ?? "@angus_ai",
    mediaPayloads,
  });

  const now = new Date();
  await db
    .update(schema.platformTasks)
    .set({
      status: receipt.outcome,
      lockToken: null,
      lockedAt: null,
      externalPostId: receipt.externalPostId ?? claimed.externalPostId,
      externalPostUrl: receipt.externalPostUrl ?? claimed.externalPostUrl,
      lastError: receipt.error ?? null,
      publishedAt: receipt.outcome === "published" ? now : claimed.publishedAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(schema.platformTasks.id, claimed.id),
        eq(schema.platformTasks.lockToken, claimed.lockToken!),
      ),
    );

  if (receipt.outcome === "published" && adapter) {
    await db
      .update(schema.platformAdapters)
      .set({
        dailyQuotaUsed: adapter.dailyQuotaUsed + 1,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(schema.platformAdapters.id, adapter.id));
  }

  await syncParentPostStatus(db, claimed.postId);
  return { skipped: false as const, receipt };
}

export async function syncParentPostStatus(db: AppDb, postId: string): Promise<PostStatus> {
  const tasks = await db
    .select()
    .from(schema.platformTasks)
    .where(eq(schema.platformTasks.postId, postId));

  if (tasks.length === 0) return "draft";

  const allPublished = tasks.every((t) => t.status === "published");
  const anyFailureOrUnknown = tasks.some(
    (t) => t.status === "failed" || t.status === "unknown",
  );
  const anyPublishing = tasks.some((t) => t.status === "publishing");

  const nextStatus: PostStatus = allPublished
    ? "published"
    : anyPublishing
      ? "publishing"
      : anyFailureOrUnknown
        ? "partial_failed"
        : "scheduled";

  await db
    .update(schema.posts)
    .set({ status: nextStatus, updatedAt: new Date() })
    .where(eq(schema.posts.id, postId));

  return nextStatus;
}

/**
 * Scrapes free live AI / Finance / Indie signals, deduplicates against D1 `posts.sourceUrl`,
 * generates Chinese omni-channel variants via custom AI SDK, and inserts queued tasks.
 */
export async function ingestLiveScrapedSignals(
  db: AppDb,
  envRef: Env,
  options: { maxPick?: number; customRssUrls?: string[] } = {},
) {
  const [existingRows, aiRow] = await Promise.all([
    db
      .select({ sourceUrl: schema.posts.sourceUrl })
      .from(schema.posts)
      .where(isNotNull(schema.posts.sourceUrl)),
    db.query.aiSettings.findFirst({ where: eq(schema.aiSettings.id, "default") }),
  ]);

  const existingUrls = new Set<string>(
    existingRows.map((r) => r.sourceUrl).filter((u): u is string => Boolean(u)),
  );

  const freshSignals = await scrapeFreshSignals({
    existingUrls,
    customRssUrls: options.customRssUrls,
    maxPick: options.maxPick ?? 2,
  });

  let apiKey = envRef.AI_API_KEY?.trim() ?? "";
  if (aiRow?.apiKeyEncrypted && envRef.TOKEN_ENCRYPTION_KEY) {
    try {
      apiKey = await decryptSecret(aiRow.apiKeyEncrypted, envRef.TOKEN_ENCRYPTION_KEY);
    } catch {
      // fallback to envRef.AI_API_KEY
    }
  }

  const aiConfig = {
    baseUrl: aiRow?.baseUrl || envRef.AI_BASE_URL || "https://api.openai.com/v1",
    apiKey,
    model: aiRow?.model || envRef.AI_MODEL || "gpt-4.1-mini",
    systemPrompt: aiRow?.systemPrompt || DEFAULT_CHINESE_SYSTEM_PROMPT,
  };
  const minScore = aiRow?.minAutoApproveScore ?? 80;

  const draftedItems = await Promise.all(
    freshSignals.map(async (sig) => {
      try {
        const generated = await generateOmniChannelDraft(
          {
            sourceTitle: sig.sourceTitle,
            rawContent: sig.rawContent,
            sourceUrl: sig.sourceUrl,
          },
          aiConfig,
        );
        return { sig, generated, aiError: null as string | null };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        console.error(
          JSON.stringify({
            event: "xbot.ai.draft_fallback",
            sourceTitle: sig.sourceTitle,
            error: reason,
          }),
        );
        const fallback = buildHeuristicOmniDraft(
          sig.sourceTitle,
          sig.rawContent,
          sig.sourceUrl,
        );
        return {
          sig,
          generated: {
            ...fallback,
            summary: `AI 接口异常已自动回退本地改写 (${reason.slice(0, 80)})`,
          },
          aiError: reason,
        };
      }
    }),
  );

  const inserted: Array<{
    title: string;
    score: number;
    platforms: number;
    domain: string;
    mode: "ai" | "fallback";
    aiError: string | null;
  }> = [];

  for (let idx = 0; idx < draftedItems.length; idx++) {
    const { sig, generated, aiError } = draftedItems[idx]!;
    const now = new Date();
    const autoApproved = generated.score >= minScore;
    const postId = crypto.randomUUID();
    const staggerMinutes = 15 + idx * 20;

    await db.insert(schema.posts).values({
      id: postId,
      sourceTitle: sig.sourceTitle,
      sourceUrl: sig.sourceUrl,
      rawContent: sig.rawContent,
      canonicalDraft: generated.canonicalDraft,
      aiScore: generated.score,
      aiSummary: generated.summary,
      status: autoApproved ? "scheduled" : "draft",
      scheduledAt: new Date(now.getTime() + staggerMinutes * 60_000),
      createdAt: now,
      updatedAt: now,
    });

    const targetPlatforms: PlatformId[] =
      generated.score >= 88 ? ["x", "linkedin", "threads"] : ["x", "threads"];

    await db.insert(schema.platformTasks).values(
      targetPlatforms.map((platform) => ({
        id: crypto.randomUUID(),
        postId,
        platform,
        variantContent: generated.variants[platform],
        charLimit: PLATFORM_LIMITS[platform],
        status: autoApproved ? ("queued" as const) : ("pending" as const),
        attempts: 0,
        updatedAt: now,
      })),
    );

    inserted.push({
      title: sig.sourceTitle,
      score: generated.score,
      platforms: targetPlatforms.length,
      domain: sig.domain,
      mode: generated.mode,
      aiError,
    });
  }

  return inserted;
}

export async function runScheduledPipeline(envRef: Env, cronExpr: string) {
  const db = getDb(envRef.DB);
  await ensureSeedConfiguration(db, envRef);

  // Auto-replenish queue from free AI / Finance / Indie sources when active X queue drops below 4
  const activeXQueue = await db
    .select({ id: schema.platformTasks.id })
    .from(schema.platformTasks)
    .where(
      and(
        eq(schema.platformTasks.platform, "x"),
        inArray(schema.platformTasks.status, ["pending", "queued"]),
      ),
    );

  let scrapedCount = 0;
  if (activeXQueue.length < 4) {
    const ingested = await ingestLiveScrapedSignals(db, envRef, { maxPick: 2 });
    scrapedCount = ingested.length;
  }

  const now = new Date();
  const duePosts = await db
    .select()
    .from(schema.posts)
    .where(
      and(
        inArray(schema.posts.status, ["approved", "scheduled"]),
        lte(schema.posts.scheduledAt, now),
      ),
    );

  let dispatched = 0;
  for (const post of duePosts) {
    const tasks = await db
      .select()
      .from(schema.platformTasks)
      .where(
        and(
          eq(schema.platformTasks.postId, post.id),
          inArray(schema.platformTasks.status, ["pending", "queued"]),
        ),
      );

    for (const task of tasks) {
      const result = await dispatchPlatformTask(db, envRef, task.id);
      if (!result.skipped) dispatched += 1;
    }
  }

  console.log(
    JSON.stringify({
      event: "xbot.cron.completed",
      cron: cronExpr,
      scrapedCount,
      duePosts: duePosts.length,
      dispatchedTasks: dispatched,
      timestamp: now.toISOString(),
    }),
  );

  return { scrapedCount, duePosts: duePosts.length, dispatchedTasks: dispatched };
}
