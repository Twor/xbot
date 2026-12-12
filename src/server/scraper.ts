/**
 * Zero-cost, Cloudflare Workers compatible multi-source signal scraper.
 * Focus domains: AI (大模型/Agent) · 金融 (宏观/美股/FinTech/量化) · 独立开发 (SaaS/开源/出海).
 */

export type SignalDomain = "AI" | "FINANCE" | "INDIE";

export interface ScrapedSignal {
  sourceTitle: string;
  sourceUrl: string;
  rawContent: string;
  domain: SignalDomain;
  sourceKind: "hackernews" | "github" | "rss";
}

export const DEFAULT_FREE_RSS_FEEDS: ReadonlyArray<{
  name: string;
  url: string;
  defaultDomain: SignalDomain;
}> = [
  {
    name: "OpenAI News",
    url: "https://openai.com/news/rss.xml",
    defaultDomain: "AI",
  },
  {
    name: "HuggingFace Blog",
    url: "https://huggingface.co/blog/feed.xml",
    defaultDomain: "AI",
  },
  {
    name: "Yahoo Finance",
    url: "https://finance.yahoo.com/news/rssindex",
    defaultDomain: "FINANCE",
  },
  {
    name: "TechCrunch FinTech",
    url: "https://techcrunch.com/category/fintech/feed/",
    defaultDomain: "FINANCE",
  },
  {
    name: "Lobsters AI & Indie",
    url: "https://lobste.rs/t/ai,finance,practices.rss",
    defaultDomain: "INDIE",
  },
  {
    name: "Simon Willison",
    url: "https://simonwillison.net/atom/everything/",
    defaultDomain: "AI",
  },
];

const AI_KEYWORDS =
  /\b(ai|llm|gpt|claude|anthropic|openai|deepseek|qwen|gemini|agent|agents|rag|inference|cuda|transformer|vllm|benchmark|mcp|context)\b/i;
const FINANCE_KEYWORDS =
  /\b(finance|fintech|market|stock|nasdaq|fed|treasury|yield|quant|trading|revenue|arr|valuation|ipo|stripe|payment|macro|etf|crypto|bitcoin|liquidity)\b/i;
const INDIE_KEYWORDS =
  /\b(indie|solo|saas|bootstrapped|open-source|opensource|sqlite|cloudflare|workers|postgres|launch|show hn|mrr|cli|developer|typescript|rust)\b/i;

export function classifySignalDomain(
  text: string,
  fallback: SignalDomain = "INDIE",
): { domain: SignalDomain; matched: boolean } {
  if (FINANCE_KEYWORDS.test(text)) return { domain: "FINANCE", matched: true };
  if (AI_KEYWORDS.test(text)) return { domain: "AI", matched: true };
  if (INDIE_KEYWORDS.test(text)) return { domain: "INDIE", matched: true };
  return { domain: fallback, matched: false };
}

export function cleanXmlText(raw: string): string {
  const unwrapped = raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  return unwrapped
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = block.match(re);
  return match?.[1] ? cleanXmlText(match[1]) : "";
}

function extractAtomLink(block: string): string {
  const altMatch = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i);
  if (altMatch?.[1]) return altMatch[1].trim();
  const hrefMatch = block.match(/<link[^>]*href=["']([^"']+)["']/i);
  return hrefMatch?.[1]?.trim() ?? "";
}

/**
 * Parses both RSS 2.0 (<item>) and Atom (<entry>) XML documents in Workers without DOM dependencies.
 */
export function parseRssOrAtomXml(
  xml: string,
  feedName: string,
  defaultDomain: SignalDomain = "AI",
  maxItems = 5,
): ScrapedSignal[] {
  const items: ScrapedSignal[] = [];
  const itemBlocks =
    xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ??
    xml.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) ??
    [];

  for (const block of itemBlocks.slice(0, maxItems)) {
    const title = extractTag(block, "title");
    const link = extractTag(block, "link") || extractAtomLink(block);
    const desc =
      extractTag(block, "description") ||
      extractTag(block, "summary") ||
      extractTag(block, "content:encoded") ||
      extractTag(block, "content");

    if (!title || !link) continue;

    const combined = `${title} ${desc}`.trim();
    const { domain } = classifySignalDomain(combined, defaultDomain);
    const domainLabel =
      domain === "AI" ? "AI" : domain === "FINANCE" ? "金融" : "独立开发";

    items.push({
      sourceTitle: `${feedName.toUpperCase()} · [${domainLabel}] ${title.slice(0, 68)}`,
      sourceUrl: link,
      rawContent: desc ? `${title}. ${desc}`.slice(0, 700) : title,
      domain,
      sourceKind: "rss",
    });
  }

  return items;
}

async function fetchWithTimeout(url: string, timeoutMs = 6500, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "User-Agent": "XBot-OmniChannel-Reader/1.0",
        Accept: "application/json, application/rss+xml, application/xml, text/xml, */*",
        ...(init?.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function scrapeHackerNewsSignals(limit = 4): Promise<ScrapedSignal[]> {
  try {
    const idsRes = await fetchWithTimeout(
      "https://hacker-news.firebaseio.com/v0/topstories.json",
      5000,
    );
    if (!idsRes.ok) return [];
    const ids = ((await idsRes.json()) as number[]).slice(0, 22);

    const stories = await Promise.all(
      ids.map(async (id) => {
        try {
          const r = await fetchWithTimeout(
            `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
            4000,
          );
          if (!r.ok) return null;
          return (await r.json()) as {
            id: number;
            title?: string;
            url?: string;
            text?: string;
            score?: number;
            descendants?: number;
          };
        } catch {
          return null;
        }
      }),
    );

    const signals: ScrapedSignal[] = [];
    for (const s of stories) {
      if (!s?.title || (s.score ?? 0) < 40) continue;
      const bodyText = s.text ? cleanXmlText(s.text) : "";
      const check = classifySignalDomain(`${s.title} ${bodyText}`, "INDIE");
      if (!check.matched) continue;

      const url = s.url || `https://news.ycombinator.com/item?id=${s.id}`;
      const domainLabel =
        check.domain === "AI" ? "AI" : check.domain === "FINANCE" ? "金融" : "独立开发";

      signals.push({
        sourceTitle: `HACKER NEWS · [${domainLabel}] ${s.title.slice(0, 64)}`,
        sourceUrl: url,
        rawContent: `${s.title} (HN Score ${s.score}, ${s.descendants ?? 0} comments). ${bodyText}`.trim().slice(0, 700),
        domain: check.domain,
        sourceKind: "hackernews",
      });
      if (signals.length >= limit) break;
    }
    return signals;
  } catch {
    return [];
  }
}

async function scrapeGitHubTrendingSignals(limit = 2): Promise<ScrapedSignal[]> {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const q = encodeURIComponent(`created:>${sevenDaysAgo} stars:>80`);
    const res = await fetchWithTimeout(
      `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=8`,
      5500,
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: Array<{
        full_name: string;
        html_url: string;
        description: string | null;
        stargazers_count: number;
        language: string | null;
      }>;
    };

    const signals: ScrapedSignal[] = [];
    for (const repo of data.items ?? []) {
      if (!repo.description) continue;
      const combined = `${repo.full_name} ${repo.description} ${repo.language ?? ""}`;
      const { domain } = classifySignalDomain(combined, "INDIE");
      const domainLabel =
        domain === "AI" ? "AI" : domain === "FINANCE" ? "金融" : "独立开发";

      signals.push({
        sourceTitle: `GITHUB ★${repo.stargazers_count} · [${domainLabel}] ${repo.full_name}`,
        sourceUrl: repo.html_url,
        rawContent: `开源热榜项目 ${repo.full_name} (7天内获 ${repo.stargazers_count} Stars${
          repo.language ? ` · ${repo.language}` : ""
        }): ${repo.description}`,
        domain,
        sourceKind: "github",
      });
      if (signals.length >= limit) break;
    }
    return signals;
  } catch {
    return [];
  }
}

async function scrapeRssFeeds(
  customUrls: string[] = [],
  limitPerFeed = 2,
): Promise<ScrapedSignal[]> {
  const feeds = [
    ...DEFAULT_FREE_RSS_FEEDS,
    ...customUrls
      .map((u) => u.trim())
      .filter((u) => u.startsWith("http"))
      .map((url) => {
        let host = "RSS";
        try {
          host = new URL(url).hostname.replace(/^www\./, "");
        } catch {
          // ignore
        }
        return { name: host, url, defaultDomain: "INDIE" as SignalDomain };
      }),
  ];

  const settled = await Promise.all(
    feeds.map(async (feed) => {
      try {
        const res = await fetchWithTimeout(feed.url, 5500);
        if (!res.ok) return [];
        const xml = await res.text();
        return parseRssOrAtomXml(xml, feed.name, feed.defaultDomain, limitPerFeed);
      } catch {
        return [];
      }
    }),
  );

  return settled.flat();
}

/**
 * Fetches live free signals from Hacker News + GitHub + AI/Finance/Indie RSS feeds,
 * deduplicating against `existingUrls` already stored in D1.
 */
export async function scrapeFreshSignals(options: {
  existingUrls: Set<string>;
  customRssUrls?: string[];
  maxPick?: number;
}): Promise<ScrapedSignal[]> {
  const maxPick = options.maxPick ?? 2;
  const [hn, gh, rss] = await Promise.all([
    scrapeHackerNewsSignals(4),
    scrapeGitHubTrendingSignals(3),
    scrapeRssFeeds(options.customRssUrls ?? [], 2),
  ]);

  // Interleave across sources & domains so AI, Finance, and Indie Dev stay balanced
  const pool = [...hn, ...rss, ...gh];
  const seen = new Set<string>(options.existingUrls);
  const picked: ScrapedSignal[] = [];

  // First pass: try to pick distinct domains if available
  const domainsWanted: SignalDomain[] = ["AI", "FINANCE", "INDIE"];
  for (const targetDomain of domainsWanted) {
    if (picked.length >= maxPick) break;
    const candidate = pool.find(
      (item) => item.domain === targetDomain && !seen.has(item.sourceUrl),
    );
    if (candidate) {
      seen.add(candidate.sourceUrl);
      picked.push(candidate);
    }
  }

  // Fill remaining slots from any unseen signal
  for (const item of pool) {
    if (picked.length >= maxPick) break;
    if (seen.has(item.sourceUrl)) continue;
    seen.add(item.sourceUrl);
    picked.push(item);
  }

  return picked;
}
