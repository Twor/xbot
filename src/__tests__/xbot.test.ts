import { describe, expect, it } from "vite-plus/test";
import {
  buildHeuristicOmniDraft,
  normalizeOmniDraftObject,
  PLATFORM_LIMITS,
  repairAndExtractJsonObject,
} from "../server/ai";
import {
  isPrimaryOwnerEmail,
  parseAllowlistEmails,
  verifyAdminAllowlist,
} from "../server/allowlist";
import { decryptSecret, encryptSecret } from "../server/crypto";
import { classifySignalDomain, parseRssOrAtomXml } from "../server/scraper";
import {
  buildOAuth2AuthorizeUrl,
  needsOAuth2Refresh,
  parseStoredOAuth2Credentials,
} from "../server/social-oauth2";
import {
  buildOAuth1AuthorizationHeader,
  parseStoredXCredentials,
  rfc3986Encode,
} from "../server/x-oauth1";

describe("XBot Security & Pipeline Primitives", () => {
  it("enforces strict email + password allowlist", async () => {
    const config = {
      adminEmail: "operator@xbot.dev",
      adminPassword: "correct-horse-battery",
    };

    const outsider = await verifyAdminAllowlist(
      { email: "intruder@evil.com", password: "correct-horse-battery" },
      config,
    );
    expect(outsider.allowed).toBe(false);
    if (!outsider.allowed) {
      expect(outsider.status).toBe(403);
    }

    const wrongPwd = await verifyAdminAllowlist(
      { email: "operator@xbot.dev", password: "wrong-pass" },
      config,
    );
    expect(wrongPwd.allowed).toBe(false);
    if (!wrongPwd.allowed) {
      expect(wrongPwd.status).toBe(401);
    }

    const valid = await verifyAdminAllowlist(
      { email: "  OPERATOR@xbot.dev ", password: "correct-horse-battery" },
      config,
    );
    expect(valid).toEqual({
      allowed: true,
      email: "operator@xbot.dev",
    });
  });

  it("encrypts and decrypts platform API tokens via Web Crypto AES-GCM", async () => {
    const masterSecret = "unit-test-32-byte-master-secret-key";
    const token = "x_oauth2_bearer_secret_token_99182";

    const encrypted = await encryptSecret(token, masterSecret);
    expect(encrypted).not.toContain(token);

    const decrypted = await decryptSecret(encrypted, masterSecret);
    expect(decrypted).toBe(token);

    await expect(decryptSecret(encrypted, "wrong-secret")).rejects.toThrow();
  });

  it("enforces per-platform character limits in omni-channel draft generation", () => {
    const longBody = "Cloudflare Workers edge runtime benchmark ".repeat(40);
    const result = buildHeuristicOmniDraft(
      "Edge Latency Report",
      longBody,
      "https://example.com/report",
    );

    expect(result.variants.x.length).toBeLessThanOrEqual(PLATFORM_LIMITS.x);
    expect(result.variants.bluesky.length).toBeLessThanOrEqual(
      PLATFORM_LIMITS.bluesky,
    );
    expect(result.variants.threads.length).toBeLessThanOrEqual(
      PLATFORM_LIMITS.threads,
    );
    expect(result.variants.linkedin.length).toBeLessThanOrEqual(
      PLATFORM_LIMITS.linkedin,
    );
    expect(result.variants.x).toContain("【");
  });

  it("signs X API v2 requests with deterministic RFC 5849 OAuth 1.0a HMAC-SHA1", async () => {
    expect(rfc3986Encode("Ladies + Gentlemen!")).toBe("Ladies%20%2B%20Gentlemen%21");

    const storedJson = JSON.stringify({
      kind: "oauth1a",
      apiKey: "xvz1evFS4wEEPTGEFPHBog",
      apiSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
      accessToken: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
      accessTokenSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
    });

    const parsed = parseStoredXCredentials(storedJson);
    expect(parsed?.kind).toBe("oauth1a");
    if (!parsed || parsed.kind !== "oauth1a") throw new Error("Expected oauth1a");

    const header = await buildOAuth1AuthorizationHeader({
      method: "POST",
      url: "https://api.x.com/2/tweets",
      credentials: parsed,
      nonce: "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
      timestampSec: "1318622958",
    });

    expect(header.startsWith("OAuth ")).toBe(true);
    expect(header).toContain('oauth_consumer_key="xvz1evFS4wEEPTGEFPHBog"');
    expect(header).toContain('oauth_signature_method="HMAC-SHA1"');
    expect(header).toContain("oauth_signature=");
  });

  it("supports 3-legged OAuth 1.0a consumer-only storage and request_token signing", async () => {
    const consumerOnly = parseStoredXCredentials(
      JSON.stringify({
        kind: "oauth1a_consumer_only",
        apiKey: "ck_demo_123",
        apiSecret: "cs_demo_456",
      }),
    );
    expect(consumerOnly).toEqual({
      kind: "oauth1a_consumer_only",
      apiKey: "ck_demo_123",
      apiSecret: "cs_demo_456",
    });

    const demoKey = "ck_demo_123";
    const reqHeader = await buildOAuth1AuthorizationHeader({
      method: "POST",
      url: "https://api.twitter.com/oauth/request_token",
      credentials: {
        apiKey: demoKey,
        apiSecret: "cs_demo_456",
      },
      extraOAuthParams: {
        oauth_callback: "http://localhost:5173/api/x/callback",
      },
      nonce: "nonce_3leg_test",
      timestampSec: "1700000000",
    });

    expect(reqHeader).toContain(`oauth_consumer_key="${demoKey}"`);
    expect(reqHeader).toContain(
      'oauth_callback="http%3A%2F%2Flocalhost%3A5173%2Fapi%2Fx%2Fcallback"',
    );
    expect(reqHeader).not.toContain("oauth_token=");
    expect(reqHeader).toContain("oauth_signature=");
  });

  it("parses RSS & Atom XML feeds and classifies AI / Finance / Indie domains", () => {
    expect(classifySignalDomain("Fed holds treasury yield steady amid Nasdaq rally").domain).toBe(
      "FINANCE",
    );
    expect(classifySignalDomain("DeepSeek releases vLLM inference kernel for Agents").domain).toBe(
      "AI",
    );
    expect(
      classifySignalDomain("Show HN: Bootstrapped SQLite SaaS hits $12k MRR").domain,
    ).toBe("INDIE");

    const sampleRss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <item>
            <title><![CDATA[Stripe FinTech Valuation & Payment Liquidity Report]]></title>
            <link>https://example.com/fintech-1</link>
            <description><![CDATA[<p>Global cross-border payment volume grew 28% YoY.</p>]]></description>
          </item>
        </channel>
      </rss>`;

    const items = parseRssOrAtomXml(sampleRss, "Yahoo Finance", "FINANCE");
    expect(items).toHaveLength(1);
    expect(items[0]?.domain).toBe("FINANCE");
    expect(items[0]?.sourceTitle).toContain("[金融]");
    expect(items[0]?.rawContent).toContain("28% YoY");
    expect(items[0]?.rawContent).not.toContain("<p>");
  });

  it("repairs malformed LLM JSON outputs (missing closing brace, <think> tags, unescaped quotes)", () => {
    const brokenLlmOutput = `<think>Let's draft {"score": 99} carefully.</think>
{
  "score": "88.6",
  "summary": "OpenAI 发布 "Astra" 推理更新，关注成本拐点",
  "canonicalDraft": "第一行主稿
第二行带真实换行与 "内部引号", 依然可解析",
  "variants": {
    "x": "OpenAI 推出 "Astra" 接口，关注每 1M token 成本。#AI",
    "linkedin": "深度拆解：接口签名、价格表、下线清单。",
    "bluesky": "极简笔记",
    "threads": "同行锐评：别只看演示页面。"
}`;

    const repaired = repairAndExtractJsonObject(brokenLlmOutput);
    const normalized = normalizeOmniDraftObject(repaired);

    expect(normalized.mode).toBe("ai");
    expect(normalized.score).toBe(89);
    expect(normalized.summary).toContain('"Astra"');
    expect(normalized.canonicalDraft).toContain("第二行");
    expect(normalized.variants.x).toContain('"Astra"');
    expect(normalized.variants.threads).toContain("同行锐评");
  });

  it("supports real 3-legged OAuth 2.0 (+ PKCE) authorize URLs, consumer-only storage, and refresh windows for X, LinkedIn & Threads", () => {
    const xAuthUrl = buildOAuth2AuthorizeUrl({
      provider: "x",
      clientId: "x_oauth2_client_123",
      callbackUrl: "http://localhost:5173/api/x/callback",
      state: "state_x_abc",
      codeChallenge: "pkce_s256_challenge_xyz",
    });
    expect(xAuthUrl).toContain("https://x.com/i/oauth2/authorize?");
    expect(xAuthUrl).toContain("client_id=x_oauth2_client_123");
    expect(xAuthUrl).toContain("code_challenge=pkce_s256_challenge_xyz");
    expect(xAuthUrl).toContain("code_challenge_method=S256");
    expect(xAuthUrl).toContain("offline.access");

    const linkedinAuthUrl = buildOAuth2AuthorizeUrl({
      provider: "linkedin",
      clientId: "li_client_123",
      callbackUrl: "http://localhost:5173/api/linkedin/callback",
      state: "state_li_abc",
    });
    expect(linkedinAuthUrl).toContain("https://www.linkedin.com/oauth/v2/authorization?");
    expect(linkedinAuthUrl).toContain("client_id=li_client_123");
    expect(linkedinAuthUrl).toContain("w_member_social");
    expect(linkedinAuthUrl).toContain("state=state_li_abc");

    const threadsAuthUrl = buildOAuth2AuthorizeUrl({
      provider: "threads",
      clientId: "th_app_456",
      callbackUrl: "http://localhost:5173/api/threads/callback",
      state: "state_th_xyz",
    });
    expect(threadsAuthUrl).toContain("https://www.threads.com/oauth/authorize?");
    expect(threadsAuthUrl).toContain("client_id=th_app_456");
    expect(threadsAuthUrl).toContain("threads_content_publish");

    const consumerOnly = parseStoredOAuth2Credentials(
      "linkedin",
      JSON.stringify({
        kind: "oauth2_client_only",
        provider: "linkedin",
        clientId: "li_client_123",
        clientSecret: "li_secret_999",
      }),
    );
    expect(consumerOnly?.kind).toBe("oauth2_client_only");

    const now = 1_760_000_000_000;
    const connected = parseStoredOAuth2Credentials(
      "threads",
      JSON.stringify({
        kind: "oauth2",
        provider: "threads",
        clientId: "th_app_456",
        clientSecret: "th_secret_888",
        accessToken: "th_long_lived_token",
        expiresAtMs: now + 3 * 24 * 60 * 60 * 1000, // 3 days left (< 7 days refresh threshold)
        externalUserId: "99887766",
      }),
    );
    expect(connected?.kind).toBe("oauth2");
    if (!connected || connected.kind !== "oauth2") {
      throw new Error("Expected oauth2 credentials");
    }
    expect(needsOAuth2Refresh(connected, now)).toBe(true);
    expect(
      needsOAuth2Refresh(
        { ...connected, expiresAtMs: now + 30 * 24 * 60 * 60 * 1000 },
        now,
      ),
    ).toBe(false);
  });

  it("distinguishes primary owner account from isolated secondary accounts", () => {
    const rawEnvEmails = "  owner@example.com , second@example.com ; ";
    expect(parseAllowlistEmails(rawEnvEmails)).toEqual([
      "owner@example.com",
      "second@example.com",
    ]);
    expect(isPrimaryOwnerEmail("OWNER@example.com", rawEnvEmails)).toBe(true);
    expect(isPrimaryOwnerEmail("second@example.com", rawEnvEmails)).toBe(false);
    expect(isPrimaryOwnerEmail("outsider@example.com", rawEnvEmails)).toBe(false);
  });
});
