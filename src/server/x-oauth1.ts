/**
 * Pure Web Crypto (Cloudflare Workers compatible) OAuth 1.0a signer & X API client.
 * Supports:
 *  1. 3-legged OAuth 1.0a browser redirect flow (Consumer Key + Secret -> permanent Access Token)
 *  2. Static 4-tuple credentials (never expire, ideal for single-account cron automation)
 *  3. Legacy OAuth 2.0 Bearer token fallback
 */

export interface XOAuth1Credentials {
  kind: "oauth1a";
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

export interface XOAuth1ConsumerOnly {
  kind: "oauth1a_consumer_only";
  apiKey: string;
  apiSecret: string;
}

export type ParsedXCredentials =
  | XOAuth1Credentials
  | XOAuth1ConsumerOnly
  | { kind: "bearer"; bearerToken: string };

export function parseStoredXCredentials(decrypted: string): ParsedXCredentials | null {
  const trimmed = decrypted.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Partial<XOAuth1Credentials> & { kind?: string };
      if (
        obj.apiKey?.trim() &&
        obj.apiSecret?.trim() &&
        obj.accessToken?.trim() &&
        obj.accessTokenSecret?.trim()
      ) {
        return {
          kind: "oauth1a",
          apiKey: obj.apiKey.trim(),
          apiSecret: obj.apiSecret.trim(),
          accessToken: obj.accessToken.trim(),
          accessTokenSecret: obj.accessTokenSecret.trim(),
        };
      }
      if (obj.apiKey?.trim() && obj.apiSecret?.trim()) {
        return {
          kind: "oauth1a_consumer_only",
          apiKey: obj.apiKey.trim(),
          apiSecret: obj.apiSecret.trim(),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  return { kind: "bearer", bearerToken: trimmed };
}

/**
 * RFC 3986 strict percent-encoding required by OAuth 1.0a (RFC 5849 Section 3.6).
 */
export function rfc3986Encode(input: string): string {
  return encodeURIComponent(input).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

async function hmacSha1Base64(signingKey: string, baseString: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(signingKey),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(baseString));
  const bytes = new Uint8Array(sigBuf);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export interface OAuth1SigningCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken?: string;
  accessTokenSecret?: string;
}

/**
 * Builds an RFC 5849 `Authorization: OAuth ...` header.
 * Supports both token-less requests (`request_token` with `oauth_callback`)
 * and token-bound requests (`access_token`, `/2/tweets`, media upload).
 */
export async function buildOAuth1AuthorizationHeader(args: {
  method: "POST" | "GET";
  url: string;
  credentials: OAuth1SigningCredentials;
  extraOAuthParams?: Record<string, string>;
  extraSignatureParams?: Record<string, string>;
  nonce?: string;
  timestampSec?: string;
}): Promise<string> {
  const parsedUrl = new URL(args.url);
  const baseUrl = `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}`;

  const nonce = args.nonce ?? crypto.randomUUID().replace(/-/g, "");
  const timestamp = args.timestampSec ?? String(Math.floor(Date.now() / 1000));

  const oauthParams: Record<string, string> = {
    oauth_consumer_key: args.credentials.apiKey,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_version: "1.0",
  };

  if (args.credentials.accessToken) {
    oauthParams.oauth_token = args.credentials.accessToken;
  }
  if (args.extraOAuthParams) {
    for (const [k, v] of Object.entries(args.extraOAuthParams)) {
      oauthParams[k] = v;
    }
  }

  const allPairs: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(oauthParams)) {
    allPairs.push([rfc3986Encode(k), rfc3986Encode(v)]);
  }
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    allPairs.push([rfc3986Encode(k), rfc3986Encode(v)]);
  }
  if (args.extraSignatureParams) {
    for (const [k, v] of Object.entries(args.extraSignatureParams)) {
      allPairs.push([rfc3986Encode(k), rfc3986Encode(v)]);
    }
  }

  allPairs.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));

  const normalizedParams = allPairs.map(([k, v]) => `${k}=${v}`).join("&");
  const signatureBaseString = [
    args.method.toUpperCase(),
    rfc3986Encode(baseUrl),
    rfc3986Encode(normalizedParams),
  ].join("&");

  const signingKey = `${rfc3986Encode(args.credentials.apiSecret)}&${rfc3986Encode(
    args.credentials.accessTokenSecret ?? "",
  )}`;

  const signature = await hmacSha1Base64(signingKey, signatureBaseString);
  oauthParams.oauth_signature = signature;

  const headerFields = Object.keys(oauthParams)
    .sort()
    .map((k) => `${rfc3986Encode(k)}="${rfc3986Encode(oauthParams[k]!)}"`)
    .join(", ");

  return `OAuth ${headerFields}`;
}

/**
 * Step 1 of 3-legged OAuth 1.0a: Obtain a request token using only Consumer Key + Consumer Secret.
 */
export async function requestXOAuth1Token(args: {
  apiKey: string;
  apiSecret: string;
  callbackUrl: string;
}): Promise<{
  oauthToken: string;
  oauthTokenSecret: string;
  authorizeUrl: string;
}> {
  const endpoint = "https://api.x.com/oauth/request_token";
  const authHeader = await buildOAuth1AuthorizationHeader({
    method: "POST",
    url: endpoint,
    credentials: {
      apiKey: args.apiKey.trim(),
      apiSecret: args.apiSecret.trim(),
    },
    extraOAuthParams: {
      oauth_callback: args.callbackUrl,
    },
  });

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: authHeader,
    },
  });

  const rawBody = await res.text();
  if (!res.ok) {
    if (/callback url not approved|415/i.test(rawBody)) {
      throw new Error(
        `X 后台尚未放行回调地址：请在 X Developer Portal → User authentication settings 中启用 OAuth 1.0a (Read and write)，并将 Callback URI 添加为 ${args.callbackUrl}`,
      );
    }
    if (res.status === 401 || /could not authenticate|invalid|32/i.test(rawBody)) {
      throw new Error(
        `Consumer Key 或 Secret 校验未通过 (HTTP ${res.status})：请确认填写的是 Consumer Keys (API Key & Secret)，且已在 User authentication settings 开启 OAuth 1.0a`,
      );
    }
    throw new Error(`X OAuth 请求失败 (HTTP ${res.status}): ${rawBody.slice(0, 180)}`);
  }

  const params = new URLSearchParams(rawBody);
  const oauthToken = params.get("oauth_token")?.trim();
  const oauthTokenSecret = params.get("oauth_token_secret")?.trim();

  if (!oauthToken || !oauthTokenSecret) {
    throw new Error(`X 未返回有效的 request_token: ${rawBody.slice(0, 160)}`);
  }

  return {
    oauthToken,
    oauthTokenSecret,
    authorizeUrl: `https://x.com/oauth/authorize?oauth_token=${encodeURIComponent(oauthToken)}`,
  };
}

/**
 * Step 3 of 3-legged OAuth 1.0a: Exchange oauth_token + oauth_verifier for permanent user Access Token & Secret.
 */
export async function exchangeXOAuth1AccessToken(args: {
  apiKey: string;
  apiSecret: string;
  oauthToken: string;
  oauthTokenSecret: string;
  oauthVerifier: string;
}): Promise<{
  accessToken: string;
  accessTokenSecret: string;
  userId: string;
  screenName: string;
}> {
  const endpoint = "https://api.x.com/oauth/access_token";
  const formBody = `oauth_verifier=${rfc3986Encode(args.oauthVerifier.trim())}`;

  const authHeader = await buildOAuth1AuthorizationHeader({
    method: "POST",
    url: endpoint,
    credentials: {
      apiKey: args.apiKey.trim(),
      apiSecret: args.apiSecret.trim(),
      accessToken: args.oauthToken.trim(),
      accessTokenSecret: args.oauthTokenSecret.trim(),
    },
    extraSignatureParams: {
      oauth_verifier: args.oauthVerifier.trim(),
    },
  });

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: formBody,
  });

  const rawBody = await res.text();
  if (!res.ok) {
    throw new Error(`X OAuth 换取 Access Token 失败 (HTTP ${res.status}): ${rawBody.slice(0, 180)}`);
  }

  const params = new URLSearchParams(rawBody);
  const accessToken = params.get("oauth_token")?.trim();
  const accessTokenSecret = params.get("oauth_token_secret")?.trim();
  const userId = params.get("user_id")?.trim() ?? "";
  const screenName = params.get("screen_name")?.trim() ?? "";

  if (!accessToken || !accessTokenSecret) {
    throw new Error(`X 未返回有效的永久 Access Token: ${rawBody.slice(0, 160)}`);
  }

  return {
    accessToken,
    accessTokenSecret,
    userId,
    screenName,
  };
}

/**
 * Verifies stored X credentials against live X API (`/2/users/me` with v1.1 fallback).
 */
export async function verifyXCredentials(creds: ParsedXCredentials): Promise<{
  handle: string;
  userId: string;
}> {
  if (creds.kind === "oauth1a_consumer_only") {
    throw new Error("当前仅保存了 Consumer Key，请点击「跳转 X 官方网页授权」或补齐 Access Token");
  }

  const v2Url = "https://api.x.com/2/users/me";
  const v2Auth =
    creds.kind === "oauth1a"
      ? await buildOAuth1AuthorizationHeader({
          method: "GET",
          url: v2Url,
          credentials: creds,
        })
      : `Bearer ${creds.bearerToken}`;

  const v2Res = await fetch(v2Url, {
    method: "GET",
    headers: { Authorization: v2Auth },
  });

  if (v2Res.ok) {
    const json = (await v2Res.json()) as {
      data?: { id?: string; username?: string };
    };
    if (json.data?.username) {
      return {
        handle: `@${json.data.username.replace(/^@/, "")}`,
        userId: json.data.id ?? "",
      };
    }
  }

  if (creds.kind === "oauth1a") {
    const v1Url =
      "https://api.x.com/1.1/account/verify_credentials.json?skip_status=true&include_entities=false";
    const v1Auth = await buildOAuth1AuthorizationHeader({
      method: "GET",
      url: v1Url,
      credentials: creds,
    });
    const v1Res = await fetch(v1Url, {
      method: "GET",
      headers: { Authorization: v1Auth },
    });
    if (v1Res.ok) {
      const json = (await v1Res.json()) as { id_str?: string; screen_name?: string };
      if (json.screen_name) {
        return {
          handle: `@${json.screen_name.replace(/^@/, "")}`,
          userId: json.id_str ?? "",
        };
      }
    }
  }

  const errBody = await v2Res.text().catch(() => "");
  throw new Error(`X 连通性校验未通过 (HTTP ${v2Res.status}): ${errBody.slice(0, 160)}`);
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
 * Uploads an image buffer from R2 to X Media Upload v1.1 endpoint using OAuth 1.0a.
 * Returns `media_id_string` to attach to X API v2 `/2/tweets`.
 */
export async function uploadXMediaOAuth1(
  credentials: XOAuth1Credentials,
  mediaBytes: Uint8Array,
): Promise<string> {
  const uploadUrl = "https://upload.twitter.com/1.1/media/upload.json";
  const mediaDataBase64 = uint8ToBase64(mediaBytes);
  const formParams = { media_data: mediaDataBase64 };

  const authHeader = await buildOAuth1AuthorizationHeader({
    method: "POST",
    url: uploadUrl,
    credentials,
    extraSignatureParams: formParams,
  });

  const body = `media_data=${rfc3986Encode(mediaDataBase64)}`;
  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: authHeader,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  const payload = (await res.json()) as {
    media_id_string?: string;
    errors?: Array<{ message?: string }>;
  };

  if (!res.ok || !payload.media_id_string) {
    const errMsg = payload.errors?.[0]?.message || `HTTP ${res.status}`;
    throw new Error(`X 媒体上传失败: ${errMsg}`);
  }

  return payload.media_id_string;
}
