import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";
import { z } from "zod";
import { classifySignalDomain } from "./scraper";

export const PLATFORM_LIMITS = {
  x: 280,
  linkedin: 3000,
  bluesky: 300,
  threads: 500,
} as const;

export const DEFAULT_CHINESE_SYSTEM_PROMPT = [
  "你是一位深耕【AI、金融市场与独立开发】领域的中文主理人，擅长把一手英文技术/财经/开源动态提炼成高信噪比的简体中文社媒内容。",
  "写作铁律：",
  "1. 全程使用地道、克制、犀利的简体中文输出（技术与金融专有名词如 LLM、Agent、ARR、SaaS、ETF、Fed 保留英文原词，中英文之间留空格）。",
  "2. 严禁翻译腔、严禁空洞口号与感叹号堆砌；首句直接抛核心数据、拐点结论或反直觉洞察。",
  "3. 必须保留原文中的关键数字（融资金额、收益率、涨跌幅、延迟、成本降幅、Star 数、ARR 等），并点出这对开发者或投资者意味着什么。",
  "4. 各平台差异化：X 紧凑有锋芒（<=280字，结尾仅带1-2个精准标签如 #AI #金融 #独立开发）；LinkedIn 为结构化深度拆解（背景→数据→3点商业/技术启示）；Threads 为去标签化的口语化内幕锐评（<=500字）。",
].join("\n");

const RawOmniDraftSchema = z.object({
  score: z.coerce
    .number()
    .transform((n) => Math.round(Math.min(100, Math.max(0, Number.isFinite(n) ? n : 78)))),
  summary: z.string().min(1).catch("AI 自动提炼信号摘要"),
  canonicalDraft: z.string().min(1),
  variants: z.object({
    x: z.string().min(1),
    linkedin: z.string().optional(),
    bluesky: z.string().optional(),
    threads: z.string().optional(),
  }),
});

export const OmniDraftSchema = z.object({
  score: z.number().int().min(0).max(100),
  summary: z.string().min(1),
  canonicalDraft: z.string().min(1),
  variants: z.object({
    x: z.string().min(1),
    linkedin: z.string().min(1),
    bluesky: z.string().min(1),
    threads: z.string().min(1),
  }),
});

export type OmniDraftResult = z.infer<typeof OmniDraftSchema> & {
  mode: "ai" | "fallback";
};

export interface AiEndpointConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
}

function truncateToLimit(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

export function buildHeuristicOmniDraft(
  sourceTitle: string,
  rawContent: string,
  sourceUrl?: string,
): OmniDraftResult {
  const body = rawContent.trim().replace(/\s+/g, " ");
  const linkSuffix = sourceUrl ? `\n${sourceUrl}` : "";
  const hasNumbers = /\d+%|\d+x|\$\d+|\b\d+\s*(ms|s|kb|mb|gb|stars|m|b)\b/i.test(body);
  const { domain } = classifySignalDomain(`${sourceTitle} ${body}`, "INDIE");

  const domainMeta =
    domain === "AI"
      ? {
          tag: "#AI #大模型",
          hook: "【AI 前沿信号】",
          takeaway: "推理成本与上下文工程正在重塑 AI 应用的商业化边际。",
        }
      : domain === "FINANCE"
        ? {
            tag: "#金融 #宏观科技",
            hook: "【市场与资本信号】",
            takeaway: "宏观流动性与科技股资本开支周期依然是今年最核心的定价锚。",
          }
        : {
            tag: "#独立开发 #SaaS",
            hook: "【独立开发观察】",
            takeaway: "极简技术栈 + 自动化杠杆，正在持续放大一人公司的交付上限。",
          };

  const score = Math.min(
    96,
    Math.max(66, 72 + Math.min(14, Math.floor(body.length / 55)) + (hasNumbers ? 10 : 0)),
  );

  const cleanHeadline = sourceTitle.replace(/^[A-Z0-9 ★._-]+\s*·\s*/, "").trim();
  const shortFact = body.slice(0, 130);

  const xText = truncateToLimit(
    `${domainMeta.hook}${cleanHeadline}\n\n核心动态：${shortFact}\n${domainMeta.takeaway}\n\n${domainMeta.tag}${linkSuffix}`,
    PLATFORM_LIMITS.x,
  );

  const linkedinText = truncateToLimit(
    `${domainMeta.hook}${cleanHeadline}\n\n一手信息摘要：\n${body}\n\n核心启示：\n1. ${domainMeta.takeaway}\n2. 关注底层单位经济模型（Unit Economics）而非短期噪音。\n3. 对独立开发者与技术投资人而言，工具链简化即直接利润。${linkSuffix}\n\n${domainMeta.tag} #IndieDev`,
    PLATFORM_LIMITS.linkedin,
  );

  const threadsText = truncateToLimit(
    `刚刷到一条挺值得留意的动态：${cleanHeadline}。\n\n${shortFact}\n\n说白了，${domainMeta.takeaway}${linkSuffix}`,
    PLATFORM_LIMITS.threads,
  );

  const blueskyText = truncateToLimit(
    `${domainMeta.hook}${cleanHeadline} — ${shortFact}${linkSuffix}`,
    PLATFORM_LIMITS.bluesky,
  );

  return {
    score,
    summary: `本地中文启发式评估（填入自定义 AI API Key 后自动切换大模型深度改写）：信号分 ${score}/100`,
    canonicalDraft: xText,
    variants: {
      x: xText,
      linkedin: linkedinText,
      bluesky: blueskyText,
      threads: threadsText,
    },
    mode: "fallback",
  };
}

function isJsonWhitespace(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function nextNonWsIndex(s: string, from: number): number {
  let i = from;
  while (i < s.length && isJsonWhitespace(s[i])) i++;
  return i;
}

/**
 * Resiliently extracts and repairs a JSON object from LLM text output:
 * - Strips `<think>...</think>` reasoning blocks
 * - Extracts fenced ```json ... ``` blocks when present
 * - Repairs raw newlines/tabs inside JSON string literals
 * - Escapes unescaped inner ASCII double quotes `"` inside string values
 * - Strips trailing commas before `}` or `]`
 * - Auto-closes missing trailing `}` / `]` at EOF (common in nested `variants` outputs)
 */
export function repairAndExtractJsonObject(raw: string): unknown {
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[\s\S]*?<\/think>/i, "")
    .trim();

  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1]! : withoutThink).trim();
  const start = candidate.indexOf("{");
  if (start === -1) {
    throw new Error("AI response did not contain a JSON object");
  }

  const lastBrace = candidate.lastIndexOf("}");
  if (lastBrace > start) {
    try {
      return JSON.parse(candidate.slice(start, lastBrace + 1));
    } catch {
      // Fall through to deterministic state-machine repair
    }
  }

  const src = candidate.slice(start);
  let out = "";
  const stack: Array<"}" | "]"> = [];
  let inString = false;
  let escaped = false;
  let expectingObjectValue = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (ch === '"') {
        const nextIdx = nextNonWsIndex(src, i + 1);
        const nextCh = src[nextIdx];
        const topContainer = stack[stack.length - 1];

        let isClosingQuote = false;
        if (nextCh === undefined) {
          isClosingQuote = true;
        } else if (topContainer === "}" && !expectingObjectValue) {
          isClosingQuote = nextCh === ":";
        } else if (nextCh === "}" || nextCh === "]") {
          isClosingQuote = true;
        } else if (nextCh === ",") {
          if (topContainer === "}") {
            const afterComma = src[nextNonWsIndex(src, nextIdx + 1)];
            isClosingQuote =
              afterComma === '"' || afterComma === "}" || afterComma === undefined;
          } else {
            isClosingQuote = true;
          }
        }

        if (isClosingQuote) {
          inString = false;
          out += '"';
        } else {
          out += '\\"';
        }
        continue;
      }

      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === "{") {
      stack.push("}");
      expectingObjectValue = false;
      out += ch;
      continue;
    }

    if (ch === "[") {
      stack.push("]");
      out += ch;
      continue;
    }

    if (ch === ":" && stack[stack.length - 1] === "}") {
      expectingObjectValue = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      const nextCh = src[nextNonWsIndex(src, i + 1)];
      if (nextCh === "}" || nextCh === "]" || nextCh === undefined) {
        continue;
      }
      if (stack[stack.length - 1] === "}") {
        expectingObjectValue = false;
      }
      out += ch;
      continue;
    }

    if (ch === "}" || ch === "]") {
      if (stack.length === 0) break;
      const expected = stack[stack.length - 1];
      if (ch === expected) {
        stack.pop();
        out += ch;
        if (stack.length === 0) break;
      }
      continue;
    }

    out += ch;
  }

  if (inString) {
    if (escaped) out += "\\";
    out += '"';
  }
  while (stack.length > 0) {
    out += stack.pop();
  }

  return JSON.parse(out);
}

export function normalizeOmniDraftObject(rawObj: unknown): OmniDraftResult {
  const parsed = RawOmniDraftSchema.parse(rawObj);
  const x = truncateToLimit(parsed.variants.x, PLATFORM_LIMITS.x);
  const linkedin = truncateToLimit(
    parsed.variants.linkedin?.trim() || parsed.canonicalDraft,
    PLATFORM_LIMITS.linkedin,
  );
  const bluesky = truncateToLimit(
    parsed.variants.bluesky?.trim() || x,
    PLATFORM_LIMITS.bluesky,
  );
  const threads = truncateToLimit(
    parsed.variants.threads?.trim() || parsed.canonicalDraft,
    PLATFORM_LIMITS.threads,
  );

  return {
    score: parsed.score,
    summary: parsed.summary,
    canonicalDraft: parsed.canonicalDraft,
    variants: { x, linkedin, bluesky, threads },
    mode: "ai",
  };
}

export async function generateOmniChannelDraft(
  input: {
    sourceTitle: string;
    rawContent: string;
    sourceUrl?: string;
  },
  config: AiEndpointConfig,
): Promise<OmniDraftResult> {
  if (!config.apiKey.trim()) {
    return buildHeuristicOmniDraft(input.sourceTitle, input.rawContent, input.sourceUrl);
  }

  const baseURL = config.baseUrl.replace(/\/+$/, "");

  const prompt = [
    `素材标题: ${input.sourceTitle}`,
    input.sourceUrl ? `原始链接: ${input.sourceUrl}` : null,
    `原始素材内容（可能为英文，请消化后用简体中文改写，不要生硬直译）:\n${input.rawContent}`,
    "",
    "请围绕【AI / 金融 / 独立开发】受众打分（0-100，硬核有数据>=85，普通资讯70-84，水文<70），并仅输出如下合法 JSON 对象（不要输出任何额外解释；字符串内部引用请使用中文直角引号「」或『』，勿在值内使用未转义英文双引号，并确保末尾两层花括号完整闭合）：",
    JSON.stringify(
      {
        score: 88,
        summary: "一句话中文评分理由（指出技术/金融/商业信号价值）",
        canonicalDraft: "提炼后的简体中文核心主稿（保留硬核数据与结论）",
        variants: {
          x: "<= 280 字符的简体中文 X 推文：首句抛犀利结论或关键数据，分段清晰，结尾带1-2个标签如 #AI #金融 #独立开发（如有原始链接可附在末尾）",
          linkedin:
            "简体中文 LinkedIn 深度长帖：结构化拆解事件背景、关键指标及对开发者/投资者的 3 条实战启示",
          bluesky: "<= 300 字符的简体中文极简技术/商业笔记",
          threads: "<= 500 字符的简体中文口语化锐评（不堆砌 # 标签，像同行私下交流洞察）",
        },
      },
      null,
      2,
    ),
  ]
    .filter(Boolean)
    .join("\n");

  const isOfficialOpenAI = /api\.openai\.com/i.test(baseURL);

  const runCompletion = async (useStructuredJsonMode: boolean) => {
    const provider = createOpenAICompatible({
      name: "xbot-custom-ai",
      baseURL,
      apiKey: config.apiKey,
      transformRequestBody: useStructuredJsonMode
        ? (body) => ({
            ...body,
            response_format: body.response_format ?? { type: "json_object" },
            ...(isOfficialOpenAI
              ? {}
              : {
                  chat_template_kwargs: {
                    enable_thinking: false,
                  },
                }),
          })
        : undefined,
    });

    const { text } = await generateText({
      model: provider.chatModel(config.model),
      system: config.systemPrompt || DEFAULT_CHINESE_SYSTEM_PROMPT,
      prompt,
      temperature: 0.45,
    });
    return text;
  };

  let text: string;
  try {
    text = await runCompletion(true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      /response_format|json_object|chat_template_kwargs|enable_thinking|unsupported|unrecognized|unknown|400/i.test(
        msg,
      )
    ) {
      text = await runCompletion(false);
    } else {
      throw err;
    }
  }

  return normalizeOmniDraftObject(repairAndExtractJsonObject(text));
}
