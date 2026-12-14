import type { PlatformId } from "./platforms";

export const DEFAULT_CROSSPOST_MIN_SCORE = 80;
export const DEFAULT_CROSSPOST_RULE = `高于${DEFAULT_CROSSPOST_MIN_SCORE}分自动派生多平台`;
export const DISABLED_CROSSPOST_RULE = "仅发送至X";

export interface ParsedCrosspostStrategy {
  enabled: boolean;
  minScore: number;
}

/**
 * Parses the stored cross-post rule string into `{ enabled, minScore }`.
 * Supports:
 *  - Disabled states: "disabled" | "仅发送至X" | "仅人工审核后跨平台分发"
 *  - Active numeric threshold: "高于80分自动派生多平台" | "enabled:85"
 *  - Untouched legacy seed default ("≥88分自动改写派生至 LinkedIn") normalizes to 80
 */
export function parseCrosspostRule(ruleStr?: string | null): ParsedCrosspostStrategy {
  const raw = (ruleStr ?? "").trim();
  if (!raw || raw === "≥88分自动改写派生至 LinkedIn") {
    return { enabled: true, minScore: DEFAULT_CROSSPOST_MIN_SCORE };
  }

  if (
    raw === "disabled" ||
    raw.includes("仅发送至X") ||
    raw.includes("仅发X") ||
    raw.includes("仅人工审核")
  ) {
    return { enabled: false, minScore: DEFAULT_CROSSPOST_MIN_SCORE };
  }

  const enabledPrefixMatch = raw.match(/^enabled:(\d{1,3})$/i);
  if (enabledPrefixMatch?.[1]) {
    const parsed = Number.parseInt(enabledPrefixMatch[1], 10);
    return {
      enabled: true,
      minScore: Number.isFinite(parsed)
        ? Math.min(100, Math.max(0, parsed))
        : DEFAULT_CROSSPOST_MIN_SCORE,
    };
  }

  const scoreMatch = raw.match(/(?:高于|[≥>=])\s*(\d{1,3})/);
  if (scoreMatch?.[1]) {
    const parsed = Number.parseInt(scoreMatch[1], 10);
    return {
      enabled: true,
      minScore: Number.isFinite(parsed)
        ? Math.min(100, Math.max(0, parsed))
        : DEFAULT_CROSSPOST_MIN_SCORE,
    };
  }

  return { enabled: true, minScore: DEFAULT_CROSSPOST_MIN_SCORE };
}

/**
 * Serializes `{ enabled, minScore }` into the D1 `ai_settings.crosspost_rule` string.
 */
export function formatCrosspostRule(strategy: ParsedCrosspostStrategy): string {
  if (!strategy.enabled) {
    return DISABLED_CROSSPOST_RULE;
  }
  const score = Math.min(100, Math.max(0, Math.round(strategy.minScore)));
  return `高于${score}分自动派生多平台`;
}

/**
 * Determines which platform tasks to create automatically for a post with `score`.
 * - Switch OFF -> ["x"] (only send to X)
 * - Switch ON & score >= minScore -> ["x", "linkedin", "threads"]
 * - Switch ON & score < minScore -> ["x"]
 */
export function resolveCrosspostPlatforms(
  crosspostRule: string | undefined | null,
  score: number,
): PlatformId[] {
  const parsed = parseCrosspostRule(crosspostRule);
  if (!parsed.enabled) {
    return ["x"];
  }
  return score >= parsed.minScore ? ["x", "linkedin", "threads"] : ["x"];
}
