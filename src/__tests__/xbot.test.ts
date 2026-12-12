import { describe, expect, it } from "vite-plus/test";
import {
  buildHeuristicOmniDraft,
  normalizeOmniDraftObject,
  PLATFORM_LIMITS,
  repairAndExtractJsonObject,
} from "../server/ai";
import { verifyAdminAllowlist } from "../server/allowlist";
import { decryptSecret, encryptSecret } from "../server/crypto";
import { classifySignalDomain, parseRssOrAtomXml } from "../server/scraper";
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
});
