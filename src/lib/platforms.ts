export const PLATFORMS = ["x", "linkedin", "bluesky", "threads"] as const;

export type PlatformId = (typeof PLATFORMS)[number];

export type PostStatus =
  | "draft"
  | "approved"
  | "scheduled"
  | "publishing"
  | "published"
  | "partial_failed";

export type TaskStatus =
  | "pending"
  | "queued"
  | "publishing"
  | "published"
  | "failed"
  | "unknown";

export const PLATFORM_LIMITS: Record<PlatformId, number> = {
  x: 280,
  linkedin: 3000,
  bluesky: 300,
  threads: 500,
};
