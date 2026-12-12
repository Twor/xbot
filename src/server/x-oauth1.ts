/**
 * Pure Web Crypto (Cloudflare Workers compatible) OAuth 1.0a signer & X API client.
 * Supports static 4-tuple credentials (never expire, ideal for single-account cron automation)
 * as well as legacy Bearer token fallback.
 */

export interface XOAuth1Credentials {
  kind: "oauth1a";
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
}

export type ParsedXCredentials =
  | XOAuth1Credentials
  | { kind: "bearer"; bearerToken: string };

export function parseStoredXCredentials(decrypted: string): ParsedXCredentials | null {
  const trimmed = decrypted.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Partial<XOAuth1Credentials>;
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

/**
 * Builds an RFC 5849 `Authorization: OAuth ...` header.
 * Note: For JSON requests (`application/json`), body fields are NOT included in the OAuth signature base string.
 * For `application/x-www-form-urlencoded` requests, pass form params in `extraSignatureParams`.
 */
export async function buildOAuth1AuthorizationHeader(args: {
  method: "POST" | "GET";
  url: string;
  credentials: XOAuth1Credentials;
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
    oauth_token: args.credentials.accessToken,
    oauth_version: "1.0",
  };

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
    args.credentials.accessTokenSecret,
  )}`;

  const signature = await hmacSha1Base64(signingKey, signatureBaseString);
  oauthParams.oauth_signature = signature;

  const headerFields = Object.keys(oauthParams)
    .sort()
    .map((k) => `${rfc3986Encode(k)}="${rfc3986Encode(oauthParams[k]!)}"`)
    .join(", ");

  return `OAuth ${headerFields}`;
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
