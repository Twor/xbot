import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// ============================================================================
// 1. Better Auth Core Tables (SQLite / Cloudflare D1)
// ============================================================================

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("account_user_id_idx").on(table.userId)],
);

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

// ============================================================================
// 2. XBot Configuration & Omni-Channel Publishing Pipeline Tables
// ============================================================================

import {
  PLATFORMS,
  type PlatformId,
  type PostStatus,
  type TaskStatus,
} from "../../lib/platforms";

export { PLATFORMS, type PlatformId, type PostStatus, type TaskStatus };

export const aiSettings = sqliteTable(
  "ai_settings",
  {
    id: text("id").primaryKey().default("default"),
    userId: text("user_id").notNull().default("legacy"),
    providerName: text("provider_name").notNull().default("Custom OpenAI-Compatible"),
    baseUrl: text("base_url").notNull().default("https://api.openai.com/v1"),
    apiKeyEncrypted: text("api_key_encrypted"),
    model: text("model").notNull().default("gpt-4.1-mini"),
    systemPrompt: text("system_prompt")
      .notNull()
      .default(
        "You are an expert technical social media editor. Score source material (0-100) for signal density and craft platform-native variants without clickbait.",
      ),
    minAutoApproveScore: integer("min_auto_approve_score").notNull().default(82),
    uiLang: text("ui_lang").notNull().default("zh"),
    isPaused: integer("is_paused", { mode: "boolean" }).notNull().default(false),
    postIntervalMin: integer("post_interval_min").notNull().default(15),
    postIntervalMax: integer("post_interval_max").notNull().default(30),
    cronSchedule: text("cron_schedule").notNull().default("0 */2 * * *"),
    crosspostRule: text("crosspost_rule")
      .notNull()
      .default("高于80分自动派生多平台"),
    customRssUrls: text("custom_rss_urls").notNull().default(""),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("ai_settings_user_id_unique").on(table.userId)],
);

export const platformAdapters = sqliteTable(
  "platform_adapters",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().default("legacy"),
    platform: text("platform").$type<PlatformId>().notNull(),
    handle: text("handle").notNull(),
    displayName: text("display_name").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    credentialsEncrypted: text("credentials_encrypted"),
    dailyQuotaLimit: integer("daily_quota_limit").notNull().default(50),
    dailyQuotaUsed: integer("daily_quota_used").notNull().default(0),
    lastError: text("last_error"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("platform_adapters_user_platform_unique").on(table.userId, table.platform),
  ],
);

export const posts = sqliteTable(
  "posts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().default("legacy"),
    sourceTitle: text("source_title").notNull(),
    sourceUrl: text("source_url"),
    rawContent: text("raw_content").notNull(),
    canonicalDraft: text("canonical_draft").notNull(),
    mediaKeysJson: text("media_keys_json").notNull().default("[]"),
    aiScore: integer("ai_score"),
    aiSummary: text("ai_summary"),
    status: text("status").$type<PostStatus>().notNull().default("draft"),
    scheduledAt: integer("scheduled_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("posts_status_scheduled_idx").on(table.status, table.scheduledAt),
    index("posts_user_status_scheduled_idx").on(table.userId, table.status, table.scheduledAt),
  ],
);

export const platformTasks = sqliteTable(
  "platform_tasks",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PlatformId>().notNull(),
    variantContent: text("variant_content").notNull(),
    charLimit: integer("char_limit").notNull().default(280),
    status: text("status").$type<TaskStatus>().notNull().default("pending"),
    // CAS (Compare-And-Swap) concurrency lock columns to prevent duplicate tweets
    lockToken: text("lock_token"),
    lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
    attempts: integer("attempts").notNull().default(0),
    externalPostId: text("external_post_id"),
    externalPostUrl: text("external_post_url"),
    lastError: text("last_error"),
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("platform_tasks_post_id_idx").on(table.postId),
    index("platform_tasks_status_idx").on(table.status),
  ],
);
