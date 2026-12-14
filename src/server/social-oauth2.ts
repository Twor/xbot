/**
 * Pure Web Crypto / Fetch (Cloudflare Workers compatible) OAuth 2.0 3-legged flow
 * (+ RFC 7636 PKCE S256 for X API v2) and live publishing clients for:
 *  - X / Twitter (`https://x.com/i/oauth2/authorize` -> `https://api.x.com/2/oauth2/token`)
 *  - LinkedIn (`https://www.linkedin.com/oauth/v2/authorization` -> `https://www.linkedin.com/oauth/v2/accessToken`)
 *  - Meta Threads (`https://www.threads.com/oauth/authorize` -> `https://graph.threads.net/oauth/access_token`)
 */

import { and, eq } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "./crypto";
import type { AppDb } from "./db";
import * as schema from "./db/schema";
import type { PublishReceipt } from "./pipeline";

export type SocialOAuth2Provider = "x" | "linkedin" | "threads";

export const OFFICIAL_OAUTH_ENDPOINTS: Record<
  SocialOAuth2Provider,
  {
    label: string;
    authorizeUrl: string;
    tokenUrl: string;
    developerPortalUrl: string;
    scopes: string;
  }
> = {
  x: {
    label: "X",
    authorizeUrl: "https://x.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    developerPortalUrl: "https://developer.x.com/en/portal/dashboard",
    scopes: "tweet.read tweet.write users.read media offline.access",
  },
  linkedin: {
    label: "LinkedIn",
    authorizeUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    developerPortalUrl: "https://www.linkedin.com/developers/apps",
    scopes: "openid profile w_member_social",
  },
  threads: {
    label: "Threads",
    authorizeUrl: "https://www.threads.com/oauth/authorize",
    tokenUrl: "https://graph.threads.net/oauth/access_token",
    developerPortalUrl: "https://developers.facebook.com/apps",
    scopes: "threads_basic,threads_content_publish",
  },
};

export interface OAuth2ClientOnlyCredentials {
  kind: "oauth2_client_only";
  provider: SocialOAuth2Provider;
  clientId: string;
  clientSecret?: string;
}

export interface OAuth2FullCredentials {
  kind: "oauth2";
  provider: SocialOAuth2Provider;
  clientId?: string;
  clientSecret?: string;
  accessToken: string;
  refreshToken?: string;
  expiresAtMs?: number;
  externalUserId?: string;
  handle?: string;
}

export interface OAuth2BearerFallback {
  kind: "bearer";
  provider: SocialOAuth2Provider;
  accessToken: string;
  externalUserId?: string;
}

export type ParsedOAuth2Credentials =
  | OAuth2ClientOnlyCredentials
  | OAuth2FullCredentials
  | OAuth2BearerFallback;

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Generates an RFC 7636 PKCE `codeVerifier` and `codeChallenge` (S256) pair using Web Crypto.
 */
export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const codeVerifier = bytesToBase64Url(randomBytes);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

export function parseStoredOAuth2Credentials(
  provider: SocialOAuth2Provider,
  decrypted: string,
): ParsedOAuth2Credentials | null {
  const trimmed = decrypted.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Omit<Partial<OAuth2FullCredentials>, "kind"> & {
        kind?: string;
        apiKey?: string;
      };
      // Do not treat legacy OAuth 1.0a consumer-only / 4-tuple objects as OAuth 2.0 credentials
      if (obj.kind === "oauth1a" || obj.kind === "oauth1a_consumer_only" || (obj.apiKey && !obj.clientId)) {
        return null;
      }
      if (obj.accessToken?.trim()) {
        return {
          kind: "oauth2",
          provider,
          clientId: obj.clientId?.trim() || undefined,
          clientSecret: obj.clientSecret?.trim() || undefined,
          accessToken: obj.accessToken.trim(),
          refreshToken: obj.refreshToken?.trim() || undefined,
          expiresAtMs: typeof obj.expiresAtMs === "number" ? obj.expiresAtMs : undefined,
          externalUserId: obj.externalUserId?.trim() || undefined,
          handle: obj.handle?.trim() || undefined,
        };
      }
      // X OAuth 2.0 PKCE supports Public Clients (clientId only) and Confidential Clients (clientId + clientSecret)
      if (
        obj.clientId?.trim() &&
        (provider === "x" || Boolean(obj.clientSecret?.trim()))
      ) {
        return {
          kind: "oauth2_client_only",
          provider,
          clientId: obj.clientId.trim(),
          clientSecret: obj.clientSecret?.trim() || undefined,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  return {
    kind: "bearer",
    provider,
    accessToken: trimmed,
  };
}

export function buildOAuth2AuthorizeUrl(args: {
  provider: SocialOAuth2Provider;
  clientId: string;
  callbackUrl: string;
  state: string;
  codeChallenge?: string;
}): string {
  if (args.provider === "x") {
    const url = new URL(OFFICIAL_OAUTH_ENDPOINTS.x.authorizeUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", args.clientId.trim());
    url.searchParams.set("redirect_uri", args.callbackUrl);
    url.searchParams.set("scope", OFFICIAL_OAUTH_ENDPOINTS.x.scopes);
    url.searchParams.set("state", args.state);
    url.searchParams.set("code_challenge", args.codeChallenge || args.state);
    url.searchParams.set("code_challenge_method", args.codeChallenge ? "S256" : "plain");
    return url.toString();
  }

  if (args.provider === "linkedin") {
    const url = new URL(OFFICIAL_OAUTH_ENDPOINTS.linkedin.authorizeUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", args.clientId.trim());
    url.searchParams.set("redirect_uri", args.callbackUrl);
    url.searchParams.set("state", args.state);
    url.searchParams.set("scope", OFFICIAL_OAUTH_ENDPOINTS.linkedin.scopes);
    return url.toString();
  }

  // Meta Threads OAuth 2.0 (official www.threads.com endpoint)
  const url = new URL(OFFICIAL_OAUTH_ENDPOINTS.threads.authorizeUrl);
  url.searchParams.set("client_id", args.clientId.trim());
  url.searchParams.set("redirect_uri", args.callbackUrl);
  url.searchParams.set("scope", OFFICIAL_OAUTH_ENDPOINTS.threads.scopes);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", args.state);
  return url.toString();
}

function buildXBasicAuthHeader(clientId: string, clientSecret?: string): Record<string, string> {
  if (!clientSecret?.trim()) return {};
  return {
    Authorization: `Basic ${btoa(`${clientId.trim()}:${clientSecret.trim()}`)}`,
  };
}

async function fetchXProfile(accessToken: string): Promise<{
  userId: string;
  handle: string;
}> {
  const res = await fetch("https://api.x.com/2/users/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`X 账号资料校验失败 (HTTP ${res.status}): ${raw.slice(0, 160)}`);
  }
  const data = JSON.parse(raw) as { data?: { id?: string; username?: string; name?: string } };
  if (!data.data?.username && !data.data?.id) {
    throw new Error(`X 未返回有效用户信息: ${raw.slice(0, 120)}`);
  }
  const handle = data.data.username
    ? `@${data.data.username.replace(/^@/, "")}`
    : data.data.name?.trim() || `@x_${(data.data.id ?? "").slice(0, 6)}`;
  return {
    userId: data.data.id ?? "",
    handle,
  };
}

async function fetchLinkedInProfile(accessToken: string): Promise<{
  userId: string;
  handle: string;
}> {
  const oidcRes = await fetch("https://api.linkedin.com/v2/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (oidcRes.ok) {
    const data = (await oidcRes.json()) as {
      sub?: string;
      name?: string;
      given_name?: string;
      family_name?: string;
    };
    if (data.sub) {
      const display =
        data.name?.trim() ||
        [data.given_name, data.family_name].filter(Boolean).join(" ").trim() ||
        `LinkedIn (${data.sub.slice(0, 6)})`;
      return { userId: data.sub, handle: display };
    }
  }

  // Legacy /v2/me fallback
  const meRes = await fetch("https://api.linkedin.com/v2/me", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "X-Restli-Protocol-Version": "2.0.0",
    },
  });
  if (meRes.ok) {
    const data = (await meRes.json()) as {
      id?: string;
      localizedFirstName?: string;
      localizedLastName?: string;
    };
    if (data.id) {
      const display =
        [data.localizedFirstName, data.localizedLastName].filter(Boolean).join(" ").trim() ||
        `LinkedIn (${data.id.slice(0, 6)})`;
      return { userId: data.id, handle: display };
    }
  }

  const errText = await oidcRes.text().catch(() => "");
  throw new Error(
    `LinkedIn 账号资料拉取失败 (HTTP ${oidcRes.status})：请确认已在 LinkedIn Developer Portal 启用「Sign In with LinkedIn using OpenID Connect」与「Share on LinkedIn」 ${errText.slice(0, 120)}`,
  );
}

async function fetchThreadsProfile(accessToken: string): Promise<{
  userId: string;
  handle: string;
}> {
  const url = new URL("https://graph.threads.net/v1.0/me");
  url.searchParams.set("fields", "id,username,name");
  url.searchParams.set("access_token", accessToken);

  const res = await fetch(url.toString());
  const raw = await res.text();
  if (!res.ok) {
    throw new Error(`Threads 账号资料校验失败 (HTTP ${res.status}): ${raw.slice(0, 160)}`);
  }

  const data = JSON.parse(raw) as { id?: string; username?: string; name?: string };
  if (!data.id) {
    throw new Error(`Threads 未返回有效 user_id: ${raw.slice(0, 120)}`);
  }
  const handle = data.username
    ? `@${data.username.replace(/^@/, "")}`
    : data.name?.trim() || `@threads_${data.id.slice(0, 6)}`;
  return { userId: String(data.id), handle };
}

export async function exchangeOAuth2Callback(args: {
  provider: SocialOAuth2Provider;
  clientId: string;
  clientSecret?: string;
  code: string;
  callbackUrl: string;
  codeVerifier?: string;
}): Promise<OAuth2FullCredentials> {
  const cleanCode = args.code.trim().replace(/#_$/, "");

  if (args.provider === "x") {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: cleanCode,
      redirect_uri: args.callbackUrl,
      client_id: args.clientId.trim(),
      code_verifier: args.codeVerifier || "",
    });

    const tokenRes = await fetch(OFFICIAL_OAUTH_ENDPOINTS.x.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...buildXBasicAuthHeader(args.clientId, args.clientSecret),
      },
      body: body.toString(),
    });
    const raw = await tokenRes.text();
    if (!tokenRes.ok) {
      throw new Error(`X OAuth 2.0 换取令牌失败 (HTTP ${tokenRes.status}): ${raw.slice(0, 180)}`);
    }

    const tokenJson = JSON.parse(raw) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!tokenJson.access_token) {
      throw new Error(`X 未返回 access_token: ${raw.slice(0, 160)}`);
    }

    const profile = await fetchXProfile(tokenJson.access_token);
    return {
      kind: "oauth2",
      provider: "x",
      clientId: args.clientId.trim(),
      ...(args.clientSecret?.trim() ? { clientSecret: args.clientSecret.trim() } : {}),
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      expiresAtMs: Date.now() + (tokenJson.expires_in ?? 7200) * 1000,
      externalUserId: profile.userId,
      handle: profile.handle,
    };
  }

  if (args.provider === "linkedin") {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: cleanCode,
      redirect_uri: args.callbackUrl,
      client_id: args.clientId.trim(),
      client_secret: (args.clientSecret ?? "").trim(),
    });

    const tokenRes = await fetch(OFFICIAL_OAUTH_ENDPOINTS.linkedin.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const raw = await tokenRes.text();
    if (!tokenRes.ok) {
      throw new Error(`LinkedIn 换取令牌失败 (HTTP ${tokenRes.status}): ${raw.slice(0, 180)}`);
    }

    const tokenJson = JSON.parse(raw) as {
      access_token?: string;
      expires_in?: number;
      refresh_token?: string;
    };
    if (!tokenJson.access_token) {
      throw new Error(`LinkedIn 未返回 access_token: ${raw.slice(0, 160)}`);
    }

    const profile = await fetchLinkedInProfile(tokenJson.access_token);
    return {
      kind: "oauth2",
      provider: "linkedin",
      clientId: args.clientId.trim(),
      clientSecret: (args.clientSecret ?? "").trim(),
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token,
      expiresAtMs: tokenJson.expires_in
        ? Date.now() + tokenJson.expires_in * 1000
        : Date.now() + 60 * 24 * 3600_000,
      externalUserId: profile.userId,
      handle: profile.handle,
    };
  }

  // Meta Threads Step 1: exchange code for short-lived token (1h)
  const shortBody = new URLSearchParams({
    client_id: args.clientId.trim(),
    client_secret: (args.clientSecret ?? "").trim(),
    grant_type: "authorization_code",
    redirect_uri: args.callbackUrl,
    code: cleanCode,
  });

  const shortRes = await fetch(OFFICIAL_OAUTH_ENDPOINTS.threads.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: shortBody.toString(),
  });
  const shortRaw = await shortRes.text();
  if (!shortRes.ok) {
    throw new Error(`Threads 换取短期令牌失败 (HTTP ${shortRes.status}): ${shortRaw.slice(0, 180)}`);
  }

  const shortJson = JSON.parse(shortRaw) as {
    access_token?: string;
    user_id?: string | number;
  };
  if (!shortJson.access_token) {
    throw new Error(`Threads 未返回 access_token: ${shortRaw.slice(0, 160)}`);
  }

  // Meta Threads Step 2: automatically upgrade short-lived token -> 60-day long-lived token
  let finalAccessToken = shortJson.access_token;
  let expiresAtMs = Date.now() + 60 * 24 * 3600_000;

  try {
    const longUrl = new URL("https://graph.threads.net/access_token");
    longUrl.searchParams.set("grant_type", "th_exchange_token");
    longUrl.searchParams.set("client_secret", (args.clientSecret ?? "").trim());
    longUrl.searchParams.set("access_token", shortJson.access_token);

    const longRes = await fetch(longUrl.toString());
    if (longRes.ok) {
      const longJson = (await longRes.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (longJson.access_token) {
        finalAccessToken = longJson.access_token;
        if (longJson.expires_in) {
          expiresAtMs = Date.now() + longJson.expires_in * 1000;
        }
      }
    }
  } catch {
    // Keep short-lived token if long-lived upgrade endpoint transiently fails
  }

  const profile = await fetchThreadsProfile(finalAccessToken);
  return {
    kind: "oauth2",
    provider: "threads",
    clientId: args.clientId.trim(),
    clientSecret: (args.clientSecret ?? "").trim(),
    accessToken: finalAccessToken,
    expiresAtMs,
    externalUserId: profile.userId || (shortJson.user_id ? String(shortJson.user_id) : undefined),
    handle: profile.handle,
  };
}

export function needsOAuth2Refresh(
  creds: OAuth2FullCredentials,
  nowMs: number = Date.now(),
): boolean {
  if (!creds.expiresAtMs) return false;
  const thresholdMs = creds.provider === "x" ? FIFTEEN_MINUTES_MS : SEVEN_DAYS_MS;
  return creds.expiresAtMs - nowMs <= thresholdMs;
}

/**
 * Automatically refreshes X (within 15 min of expiry) or LinkedIn/Threads (within 7 days of expiry) OAuth 2.0 tokens.
 */
export async function refreshOAuth2IfNeeded(
  creds: OAuth2FullCredentials,
): Promise<{ creds: OAuth2FullCredentials; refreshed: boolean }> {
  if (!needsOAuth2Refresh(creds)) {
    return { creds, refreshed: false };
  }

  if (creds.provider === "x" && creds.refreshToken && creds.clientId) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: creds.clientId,
    });
    const res = await fetch(OFFICIAL_OAUTH_ENDPOINTS.x.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        ...buildXBasicAuthHeader(creds.clientId, creds.clientSecret),
      },
      body: body.toString(),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (json.access_token) {
        return {
          refreshed: true,
          creds: {
            ...creds,
            accessToken: json.access_token,
            refreshToken: json.refresh_token || creds.refreshToken,
            expiresAtMs: Date.now() + (json.expires_in ?? 7200) * 1000,
          },
        };
      }
    }
  }

  if (
    creds.provider === "linkedin" &&
    creds.refreshToken &&
    creds.clientId &&
    creds.clientSecret
  ) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
    });
    const res = await fetch(OFFICIAL_OAUTH_ENDPOINTS.linkedin.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (res.ok) {
      const json = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
        refresh_token?: string;
      };
      if (json.access_token) {
        return {
          refreshed: true,
          creds: {
            ...creds,
            accessToken: json.access_token,
            refreshToken: json.refresh_token || creds.refreshToken,
            expiresAtMs: json.expires_in
              ? Date.now() + json.expires_in * 1000
              : Date.now() + 60 * 24 * 3600_000,
          },
        };
      }
    }
  }

  if (creds.provider === "threads") {
    const url = new URL("https://graph.threads.net/refresh_access_token");
    url.searchParams.set("grant_type", "th_refresh_token");
    url.searchParams.set("access_token", creds.accessToken);
    const res = await fetch(url.toString());
    if (res.ok) {
      const json = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (json.access_token) {
        return {
          refreshed: true,
          creds: {
            ...creds,
            accessToken: json.access_token,
            expiresAtMs: json.expires_in
              ? Date.now() + json.expires_in * 1000
              : Date.now() + 60 * 24 * 3600_000,
          },
        };
      }
    }
  }

  return { creds, refreshed: false };
}

export async function verifyOAuth2Connection(
  provider: SocialOAuth2Provider,
  creds: ParsedOAuth2Credentials,
): Promise<{ handle: string; userId: string }> {
  if (creds.kind === "oauth2_client_only") {
    const label = OFFICIAL_OAUTH_ENDPOINTS[provider].label;
    throw new Error(`当前仅保存了 Client ID，请点击「跳转 ${label} 官方网页一键授权」`);
  }

  if (provider === "x") {
    return fetchXProfile(creds.accessToken);
  }
  if (provider === "linkedin") {
    return fetchLinkedInProfile(creds.accessToken);
  }
  return fetchThreadsProfile(creds.accessToken);
}

/**
 * Uploads an image buffer from R2 to X API v2 `/2/media/upload` using OAuth 2.0 Bearer token (`media` scope).
 */
export async function uploadXMediaV2(
  accessToken: string,
  mediaBytes: Uint8Array,
): Promise<string> {
  const res = await fetch("https://api.x.com/2/media/upload", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      media: uint8ToBase64(mediaBytes),
      media_category: "tweet_image",
    }),
  });

  const payload = (await res.json()) as {
    data?: { id?: string };
    media_id_string?: string;
    detail?: string;
    errors?: Array<{ message?: string }>;
  };

  const mediaId = payload.data?.id || payload.media_id_string;
  if (!res.ok || !mediaId) {
    const errMsg = payload.detail || payload.errors?.[0]?.message || `HTTP ${res.status}`;
    throw new Error(`X API v2 媒体上传失败: ${errMsg}`);
  }
  return mediaId;
}

/**
 * Publishes a text post to LinkedIn via official `/v2/ugcPosts` API.
 */
export async function publishLinkedInPost(
  creds: OAuth2FullCredentials | OAuth2BearerFallback,
  content: string,
): Promise<PublishReceipt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    let personId = creds.externalUserId?.trim() ?? "";
    if (!personId) {
      const profile = await fetchLinkedInProfile(creds.accessToken);
      personId = profile.userId;
    }
    const authorUrn = personId.startsWith("urn:li:") ? personId : `urn:li:person:${personId}`;

    const res = await fetch("https://api.linkedin.com/v2/ugcPosts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "Content-Type": "application/json",
        "X-Restli-Protocol-Version": "2.0.0",
      },
      body: JSON.stringify({
        author: authorUrn,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: content },
            shareMediaCategory: "NONE",
          },
        },
        visibility: {
          "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC",
        },
      }),
      signal: controller.signal,
    });

    if (res.status >= 500) {
      return {
        outcome: "unknown",
        error: `LinkedIn HTTP ${res.status} · 防重锁定（待人工核验）`,
      };
    }

    const raw = await res.text();
    if (!res.ok) {
      return {
        outcome: "failed",
        error: `LinkedIn API HTTP ${res.status}: ${raw.slice(0, 160)}`,
      };
    }

    let postUrn = res.headers.get("x-restli-id")?.trim() ?? "";
    if (!postUrn && raw) {
      try {
        const parsed = JSON.parse(raw) as { id?: string };
        postUrn = parsed.id ?? "";
      } catch {
        // ignore
      }
    }
    const finalId = postUrn || `urn:li:share:${Date.now()}`;
    return {
      outcome: "published",
      externalPostId: finalId,
      externalPostUrl: `https://www.linkedin.com/feed/update/${finalId}`,
    };
  } catch (err) {
    return {
      outcome: "unknown",
      error: `LinkedIn 网络超时 (${err instanceof Error ? err.message : "network"}) · 防重锁定`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Publishes a text post to Meta Threads via official 2-step `/v1.0/{userId}/threads` -> `/threads_publish`.
 */
export async function publishThreadsPost(
  creds: OAuth2FullCredentials | OAuth2BearerFallback,
  content: string,
  fallbackHandle: string,
): Promise<PublishReceipt> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);
  try {
    let userId = creds.externalUserId?.trim() ?? "";
    let cleanHandle = fallbackHandle.replace(/^@/, "");
    if (!userId) {
      const profile = await fetchThreadsProfile(creds.accessToken);
      userId = profile.userId;
      cleanHandle = profile.handle.replace(/^@/, "");
    }

    // Step 1: Create container
    const createBody = new URLSearchParams({
      media_type: "TEXT",
      text: content,
      access_token: creds.accessToken,
    });
    const createRes = await fetch(`https://graph.threads.net/v1.0/${userId}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: createBody.toString(),
      signal: controller.signal,
    });
    const createRaw = await createRes.text();
    if (!createRes.ok) {
      return {
        outcome: "failed",
        error: `Threads 创建容器失败 (HTTP ${createRes.status}): ${createRaw.slice(0, 160)}`,
      };
    }

    const creationId = (JSON.parse(createRaw) as { id?: string }).id;
    if (!creationId) {
      return {
        outcome: "failed",
        error: `Threads 未返回 creation_id: ${createRaw.slice(0, 120)}`,
      };
    }

    // Step 2: Publish container
    const pubBody = new URLSearchParams({
      creation_id: creationId,
      access_token: creds.accessToken,
    });
    const pubRes = await fetch(`https://graph.threads.net/v1.0/${userId}/threads_publish`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: pubBody.toString(),
      signal: controller.signal,
    });

    if (pubRes.status >= 500) {
      return {
        outcome: "unknown",
        error: `Threads HTTP ${pubRes.status} · 防重锁定（待人工核验）`,
      };
    }

    const pubRaw = await pubRes.text();
    if (!pubRes.ok) {
      return {
        outcome: "failed",
        error: `Threads 发布失败 (HTTP ${pubRes.status}): ${pubRaw.slice(0, 160)}`,
      };
    }

    const mediaId = (JSON.parse(pubRaw) as { id?: string }).id ?? creationId;
    let permalink = `https://www.threads.com/@${cleanHandle || "threads"}`;
    try {
      const linkRes = await fetch(
        `https://graph.threads.net/v1.0/${mediaId}?fields=id,permalink&access_token=${encodeURIComponent(
          creds.accessToken,
        )}`,
        { signal: controller.signal },
      );
      if (linkRes.ok) {
        const linkJson = (await linkRes.json()) as { permalink?: string };
        if (linkJson.permalink) permalink = linkJson.permalink;
      }
    } catch {
      // fallback to profile URL
    }

    return {
      outcome: "published",
      externalPostId: mediaId,
      externalPostUrl: permalink,
    };
  } catch (err) {
    return {
      outcome: "unknown",
      error: `Threads 网络超时 (${err instanceof Error ? err.message : "network"}) · 防重锁定`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function redirectToConsole(requestUrl: string, params: Record<string, string>): Response {
  const target = new URL("/", requestUrl);
  for (const [k, v] of Object.entries(params)) {
    target.searchParams.set(k, v);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Shared GET callback handler for `/api/x/callback`, `/api/linkedin/callback`, and `/api/threads/callback`.
 */
export async function handleSocialOAuth2Callback(args: {
  provider: SocialOAuth2Provider;
  request: Request;
  db: AppDb;
  encryptionKey: string;
}): Promise<Response> {
  const url = new URL(args.request.url);
  const errorParam = url.searchParams.get("error");
  const errorDesc = url.searchParams.get("error_description");

  if (errorParam) {
    if (
      errorParam === "user_cancelled_login" ||
      errorParam === "user_cancelled_authorize" ||
      errorParam === "access_denied"
    ) {
      return redirectToConsole(args.request.url, {
        social_oauth: "cancelled",
        provider: args.provider,
      });
    }
    return redirectToConsole(args.request.url, {
      social_oauth: "error",
      provider: args.provider,
      msg: `${errorParam}${errorDesc ? `: ${errorDesc}` : ""}`.slice(0, 180),
    });
  }

  const code = url.searchParams.get("code")?.trim();
  const state = url.searchParams.get("state")?.trim();
  if (!code || !state) {
    return redirectToConsole(args.request.url, {
      social_oauth: "error",
      provider: args.provider,
      msg: "缺少 code 或 state 授权回调参数",
    });
  }

  const identifier = `oauth2_${args.provider}:${state}`;
  const pending = await args.db.query.verification.findFirst({
    where: eq(schema.verification.identifier, identifier),
  });

  if (!pending) {
    return redirectToConsole(args.request.url, {
      social_oauth: "error",
      provider: args.provider,
      msg: "授权会话不存在或已被使用，请重新点击「一键跳转官方网页授权」",
    });
  }

  // Single-use consume
  await args.db.delete(schema.verification).where(eq(schema.verification.id, pending.id));

  if (pending.expiresAt.getTime() < Date.now()) {
    return redirectToConsole(args.request.url, {
      social_oauth: "error",
      provider: args.provider,
      msg: "授权会话已超时（10 分钟），请重新发起连接",
    });
  }

  let targetUserId: string | undefined;
  try {
    const decryptedJson = await decryptSecret(pending.value, args.encryptionKey);
    const handshake = JSON.parse(decryptedJson) as {
      userId?: string;
      clientId: string;
      clientSecret?: string;
      callbackUrl: string;
      codeVerifier?: string;
    };
    targetUserId = handshake.userId;

    const exchanged = await exchangeOAuth2Callback({
      provider: args.provider,
      clientId: handshake.clientId,
      clientSecret: handshake.clientSecret,
      code,
      callbackUrl: handshake.callbackUrl,
      codeVerifier: handshake.codeVerifier,
    });

    const encryptedFull = await encryptSecret(JSON.stringify(exchanged), args.encryptionKey);

    const adapterWhere = targetUserId
      ? and(
          eq(schema.platformAdapters.userId, targetUserId),
          eq(schema.platformAdapters.platform, args.provider),
        )
      : eq(schema.platformAdapters.platform, args.provider);

    await args.db
      .update(schema.platformAdapters)
      .set({
        enabled: true,
        ...(exchanged.handle ? { handle: exchanged.handle } : {}),
        credentialsEncrypted: encryptedFull,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(adapterWhere);

    return redirectToConsole(args.request.url, {
      social_oauth: "connected",
      provider: args.provider,
      handle: exchanged.handle ?? args.provider,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (targetUserId) {
      await args.db
        .update(schema.platformAdapters)
        .set({
          lastError: msg.slice(0, 240),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.platformAdapters.userId, targetUserId),
            eq(schema.platformAdapters.platform, args.provider),
          ),
        );
    }

    return redirectToConsole(args.request.url, {
      social_oauth: "error",
      provider: args.provider,
      msg: msg.slice(0, 180),
    });
  }
}
