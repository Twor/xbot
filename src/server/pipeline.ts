import { and, eq, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import {
  buildHeuristicOmniDraft,
  DEFAULT_CHINESE_SYSTEM_PROMPT,
  generateOmniChannelDraft,
  PLATFORM_LIMITS,
} from "./ai";
import { isPrimaryOwnerEmail, parseAllowlistEmails } from "./allowlist";
import { ensureAdminProvisioned } from "./auth";
import { decryptSecret, encryptSecret } from "./crypto";
import { type AppDb, getDb, schema } from "./db";
import type { PlatformId, PostStatus } from "./db/schema";
import { scrapeFreshSignals } from "./scraper";
import {
  parseStoredOAuth2Credentials,
  publishLinkedInPost,
  publishThreadsPost,
  refreshOAuth2IfNeeded,
  uploadXMediaV2,
} from "./social-oauth2";
import {
  buildOAuth1AuthorizationHeader,
  parseStoredXCredentials,
  uploadXMediaOAuth1,
} from "./x-oauth1";

import {
  DEFAULT_CROSSPOST_RULE,
  formatCrosspostRule,
  parseCrosspostRule,
  resolveCrosspostPlatforms,
} from "../lib/crosspost-rule";

export {
  DEFAULT_CROSSPOST_RULE,
  formatCrosspostRule,
  parseCrosspostRule,
  resolveCrosspostPlatforms,
};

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

export async function ensureUserConfiguration(
  db: AppDb,
  envRef: Env,
  userId: string,
  userEmail?: string,
): Promise<void> {
  const now = new Date();
  const isOwner = userEmail ? isPrimaryOwnerEmail(userEmail, envRef.ADMIN_EMAIL) : false;

  // Zero-loss migration: bind pre-isolation 'legacy' D1 rows (AI key, X Consumer Key, posts) to primary owner
  if (isOwner) {
    const existingOwnerAi = await db.query.aiSettings.findFirst({
      where: eq(schema.aiSettings.userId, userId),
    });
    if (!existingOwnerAi) {
      await db
        .update(schema.aiSettings)
        .set({ userId, updatedAt: now })
        .where(eq(schema.aiSettings.userId, "legacy"));
    }

    const existingOwnerAdapters = await db
      .select({ id: schema.platformAdapters.id })
      .from(schema.platformAdapters)
      .where(eq(schema.platformAdapters.userId, userId));
    if (existingOwnerAdapters.length === 0) {
      await db
        .update(schema.platformAdapters)
        .set({ userId, updatedAt: now })
        .where(eq(schema.platformAdapters.userId, "legacy"));
    }

    await db
      .update(schema.posts)
      .set({ userId })
      .where(eq(schema.posts.userId, "legacy"));
  }

  const existingAi = await db.query.aiSettings.findFirst({
    where: eq(schema.aiSettings.userId, userId),
  });

  if (!existingAi) {
    await db
      .insert(schema.aiSettings)
      .values({
        id: `ai:${userId}`,
        userId,
        providerName: "Custom OpenAI-Compatible",
        baseUrl: isOwner ? envRef.AI_BASE_URL || "https://api.openai.com/v1" : "https://api.openai.com/v1",
        model: isOwner ? envRef.AI_MODEL || "gpt-4.1-mini" : "gpt-4.1-mini",
        systemPrompt: DEFAULT_CHINESE_SYSTEM_PROMPT,
        minAutoApproveScore: 80,
        uiLang: "zh",
        isPaused: false,
        postIntervalMin: 15,
        postIntervalMax: 30,
        cronSchedule: "0 */2 * * *",
        crosspostRule: DEFAULT_CROSSPOST_RULE,
        customRssUrls: "",
        updatedAt: now,
      })
      .onConflictDoNothing();
  } else if (existingAi.systemPrompt.startsWith("You are an expert technical social media editor")) {
    await db
      .update(schema.aiSettings)
      .set({ systemPrompt: DEFAULT_CHINESE_SYSTEM_PROMPT, updatedAt: now })
      .where(eq(schema.aiSettings.id, existingAi.id));
  }

  const existingAdapters = await db
    .select({ platform: schema.platformAdapters.platform })
    .from(schema.platformAdapters)
    .where(eq(schema.platformAdapters.userId, userId));
  const presentPlatforms = new Set(existingAdapters.map((a) => a.platform));

  for (const item of DEFAULT_ADAPTERS) {
    if (!presentPlatforms.has(item.platform)) {
      await db
        .insert(schema.platformAdapters)
        .values({
          id: `adapter:${userId}:${item.platform}`,
          userId,
          platform: item.platform,
          handle: item.handle,
          displayName: item.displayName,
          enabled: item.enabled,
          dailyQuotaLimit: item.dailyQuotaLimit,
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
      threads: `https://www.threads.com/@${cleanHandle}/post/${simId}`,
    };
    return {
      outcome: "published",
      externalPostId: simId,
      externalPostUrl: urlByPlatform[platform],
    };
  }

  // Live X API v2 dispatch supporting OAuth 2.0 PKCE (+ v2 /2/media/upload) and legacy OAuth 1.0a 4-tuple fallback
  if (platform === "x") {
    const parsedOAuth2 = parseStoredOAuth2Credentials("x", token);
    const parsedLegacy = parsedOAuth2 ? null : parseStoredXCredentials(token);

    if (parsedOAuth2?.kind === "oauth2_client_only") {
      return {
        outcome: "failed",
        error:
          "已保存 X OAuth 2.0 Client ID，但尚未完成官方网页授权（请点击「连接 X 账号 → 跳转 X 官方网页一键授权」）",
      };
    }
    if (parsedLegacy?.kind === "oauth1a_consumer_only") {
      return {
        outcome: "failed",
        error:
          "X 已于 2026-12-01 起停用新应用 OAuth 1.0a，请在渠道管理中填入 OAuth 2.0 Client ID 并点击「跳转 X 官方网页一键授权」",
      };
    }
    if (!parsedOAuth2 && !parsedLegacy) {
      return {
        outcome: "failed",
        error: "X 凭据格式无效，请在渠道管理中重新连接 X 账号",
      };
    }

    const tweetEndpoint = "https://api.x.com/2/tweets";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    try {
      const mediaIds: string[] = [];
      if (mediaPayloads && mediaPayloads.length > 0) {
        if (parsedOAuth2 && (parsedOAuth2.kind === "oauth2" || parsedOAuth2.kind === "bearer")) {
          for (const bytes of mediaPayloads.slice(0, 4)) {
            const mediaId = await uploadXMediaV2(parsedOAuth2.accessToken, bytes);
            mediaIds.push(mediaId);
          }
        } else if (parsedLegacy?.kind === "oauth1a") {
          for (const bytes of mediaPayloads.slice(0, 4)) {
            const mediaId = await uploadXMediaOAuth1(parsedLegacy, bytes);
            mediaIds.push(mediaId);
          }
        }
      }

      const authorizationHeader =
        parsedOAuth2 && (parsedOAuth2.kind === "oauth2" || parsedOAuth2.kind === "bearer")
          ? `Bearer ${parsedOAuth2.accessToken}`
          : parsedLegacy?.kind === "oauth1a"
            ? await buildOAuth1AuthorizationHeader({
                method: "POST",
                url: tweetEndpoint,
                credentials: parsedLegacy,
              })
            : `Bearer ${parsedLegacy?.kind === "bearer" ? parsedLegacy.bearerToken : ""}`;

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

  // Live LinkedIn UGC Posts API & Meta Threads Graph API v1.0 dispatch
  if (platform === "linkedin" || platform === "threads") {
    const parsedOAuth2 = parseStoredOAuth2Credentials(platform, token);
    if (!parsedOAuth2) {
      return {
        outcome: "failed",
        error: `${platform === "linkedin" ? "LinkedIn" : "Threads"} 凭据格式无效，请重新连接账号`,
      };
    }
    if (parsedOAuth2.kind === "oauth2_client_only") {
      return {
        outcome: "failed",
        error: `已保存 Client ID，但尚未完成 ${platform === "linkedin" ? "LinkedIn" : "Threads"} 官方网页授权`,
      };
    }

    if (platform === "linkedin") {
      return publishLinkedInPost(parsedOAuth2, content);
    }
    return publishThreadsPost(parsedOAuth2, content, handle);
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

  const parentPost = await db.query.posts.findFirst({
    where: eq(schema.posts.id, claimed.postId),
  });
  const ownerUserId = parentPost?.userId ?? "legacy";
  const adapter = await db.query.platformAdapters.findFirst({
    where: and(
      eq(schema.platformAdapters.userId, ownerUserId),
      eq(schema.platformAdapters.platform, claimed.platform),
    ),
  });

  let decryptedToken: string | null = null;
  if (adapter?.credentialsEncrypted && envRef.TOKEN_ENCRYPTION_KEY) {
    try {
      decryptedToken = await decryptSecret(
        adapter.credentialsEncrypted,
        envRef.TOKEN_ENCRYPTION_KEY,
      );
      if (
        decryptedToken &&
        (claimed.platform === "x" ||
          claimed.platform === "linkedin" ||
          claimed.platform === "threads")
      ) {
        const parsedOAuth2 = parseStoredOAuth2Credentials(claimed.platform, decryptedToken);
        if (parsedOAuth2?.kind === "oauth2") {
          const { creds: refreshedCreds, refreshed } = await refreshOAuth2IfNeeded(parsedOAuth2);
          if (refreshed) {
            decryptedToken = JSON.stringify(refreshedCreds);
            const reEncrypted = await encryptSecret(decryptedToken, envRef.TOKEN_ENCRYPTION_KEY);
            await db
              .update(schema.platformAdapters)
              .set({ credentialsEncrypted: reEncrypted, updatedAt: new Date() })
              .where(eq(schema.platformAdapters.id, adapter.id));
          }
        }
      }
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
  options: {
    userId: string;
    userEmail?: string;
    maxPick?: number;
    customRssUrls?: string[];
  },
) {
  const [existingRows, aiRow] = await Promise.all([
    db
      .select({ sourceUrl: schema.posts.sourceUrl })
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.userId, options.userId),
          isNotNull(schema.posts.sourceUrl),
        ),
      ),
    db.query.aiSettings.findFirst({
      where: eq(schema.aiSettings.userId, options.userId),
    }),
  ]);

  const existingUrls = new Set<string>(
    existingRows.map((r) => r.sourceUrl).filter((u): u is string => Boolean(u)),
  );

  const savedRssList = (aiRow?.customRssUrls ?? "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const mergedRssUrls = Array.from(
    new Set([...(options.customRssUrls ?? []), ...savedRssList]),
  );

  const freshSignals = await scrapeFreshSignals({
    existingUrls,
    customRssUrls: mergedRssUrls.length > 0 ? mergedRssUrls : undefined,
    maxPick: options.maxPick ?? 2,
  });

  const isOwner = options.userEmail
    ? isPrimaryOwnerEmail(options.userEmail, envRef.ADMIN_EMAIL)
    : false;
  let apiKey = isOwner ? envRef.AI_API_KEY?.trim() ?? "" : "";
  if (aiRow?.apiKeyEncrypted && envRef.TOKEN_ENCRYPTION_KEY) {
    try {
      apiKey = await decryptSecret(aiRow.apiKeyEncrypted, envRef.TOKEN_ENCRYPTION_KEY);
    } catch {
      // fallback only for primary owner env key
    }
  }

  const aiConfig = {
    baseUrl:
      aiRow?.baseUrl ||
      (isOwner ? envRef.AI_BASE_URL : undefined) ||
      "https://api.openai.com/v1",
    apiKey,
    model:
      aiRow?.model ||
      (isOwner ? envRef.AI_MODEL : undefined) ||
      "gpt-4.1-mini",
    systemPrompt: aiRow?.systemPrompt || DEFAULT_CHINESE_SYSTEM_PROMPT,
  };
  const minScore = aiRow?.minAutoApproveScore ?? 80;
  const intervalMin = Math.max(1, aiRow?.postIntervalMin ?? 15);
  const intervalMax = Math.max(intervalMin, aiRow?.postIntervalMax ?? 30);
  const crosspostRule = aiRow?.crosspostRule ?? DEFAULT_CROSSPOST_RULE;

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
            userId: options.userId,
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
    const jitter =
      intervalMin + Math.floor(Math.random() * (intervalMax - intervalMin + 1));
    const staggerMinutes = jitter * (idx + 1);

    await db.insert(schema.posts).values({
      id: postId,
      userId: options.userId,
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

    const targetPlatforms = resolveCrosspostPlatforms(crosspostRule, generated.score);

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
  const primaryEmails = parseAllowlistEmails(envRef.ADMIN_EMAIL);
  if (primaryEmails[0] && envRef.ADMIN_PASSWORD) {
    await ensureAdminProvisioned(db, primaryEmails[0], envRef.ADMIN_PASSWORD);
  }

  const users = await db.select().from(schema.user);
  let totalScraped = 0;
  let totalDuePosts = 0;
  let totalDispatched = 0;
  const now = new Date();

  for (const u of users) {
    await ensureUserConfiguration(db, envRef, u.id, u.email);
    const aiRow = await db.query.aiSettings.findFirst({
      where: eq(schema.aiSettings.userId, u.id),
    });

    // Respect per-account global pause switch persisted in D1
    if (aiRow?.isPaused) {
      continue;
    }

    const userPostRows = await db
      .select({ id: schema.posts.id })
      .from(schema.posts)
      .where(eq(schema.posts.userId, u.id));
    const userPostIds = userPostRows.map((p) => p.id);

    const activeXQueue =
      userPostIds.length > 0
        ? await db
            .select({ id: schema.platformTasks.id })
            .from(schema.platformTasks)
            .where(
              and(
                inArray(schema.platformTasks.postId, userPostIds),
                eq(schema.platformTasks.platform, "x"),
                inArray(schema.platformTasks.status, ["pending", "queued"]),
              ),
            )
        : [];

    if (activeXQueue.length < 4) {
      const ingested = await ingestLiveScrapedSignals(db, envRef, {
        userId: u.id,
        userEmail: u.email,
        maxPick: 2,
      });
      totalScraped += ingested.length;
    }

    const duePosts = await db
      .select()
      .from(schema.posts)
      .where(
        and(
          eq(schema.posts.userId, u.id),
          inArray(schema.posts.status, ["approved", "scheduled"]),
          lte(schema.posts.scheduledAt, now),
        ),
      );

    totalDuePosts += duePosts.length;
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
        if (!result.skipped) totalDispatched += 1;
      }
    }
  }

  console.log(
    JSON.stringify({
      event: "xbot.cron.completed",
      cron: cronExpr,
      usersProcessed: users.length,
      scrapedCount: totalScraped,
      duePosts: totalDuePosts,
      dispatchedTasks: totalDispatched,
      timestamp: now.toISOString(),
    }),
  );

  return {
    scrapedCount: totalScraped,
    duePosts: totalDuePosts,
    dispatchedTasks: totalDispatched,
  };
}
