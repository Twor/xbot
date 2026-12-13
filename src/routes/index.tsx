import { createFileRoute, redirect } from "@tanstack/react-router";
import * as React from "react";
import { authClient } from "@/lib/auth-client";
import { translations, type UiLang } from "@/lib/i18n";
import { PLATFORM_LIMITS, type PlatformId } from "@/lib/platforms";
import {
  aiDeriveDraftFn,
  clearOldTweetsFn,
  discardPostFn,
  fetchAiModelsFn,
  getConsoleSnapshotFn,
  publishSingleTaskFn,
  resolveUnknownTaskFn,
  runScrapeNowFn,
  saveAiSettingsFn,
  saveComposerPostFn,
  triggerScheduledRunFn,
  updateAdapterFn,
  uploadMediaToR2Fn,
} from "@/server/console.functions";

export const Route = createFileRoute("/")({
  loader: async () => {
    try {
      return await getConsoleSnapshotFn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNAUTHORIZED/i.test(msg)) {
        throw redirect({ to: "/login" });
      }
      throw err;
    }
  },
  component: OmniChannelConsolePage,
});

type SnapshotData = Awaited<ReturnType<typeof getConsoleSnapshotFn>>;
type PostItem = SnapshotData["posts"][number];

function formatRelativeAgo(iso: string | null): string {
  if (!iso) return "刚刚";
  const diffMin = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (diffMin < 60) return `${diffMin}m ago`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function formatCountdownBadge(iso: string | null, fallback: string): string {
  if (!iso) return fallback;
  const diffMin = Math.round((new Date(iso).getTime() - Date.now()) / 60_000);
  if (diffMin <= 0) return "READY";
  if (diffMin < 60) return `IN ${diffMin}M`;
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} 发送`;
}

function extractSourceHandle(post: PostItem): { text: string; isNewsTag: boolean } {
  if (post.sourceTitle.startsWith("HACKER NEWS")) {
    return { text: post.sourceTitle, isNewsTag: true };
  }
  if (post.sourceTitle.startsWith("@") || post.sourceTitle.startsWith("Reply →")) {
    return { text: post.sourceTitle.split("·")[0].trim(), isNewsTag: false };
  }
  if (post.sourceUrl) {
    try {
      const u = new URL(post.sourceUrl);
      const seg = u.pathname.split("/").filter(Boolean)[0];
      if (u.hostname.includes("x.com") && seg) {
        return { text: `@${seg}`, isNewsTag: false };
      }
      return { text: u.hostname.replace(/^www\./, ""), isNewsTag: true };
    } catch {
      // ignore invalid url
    }
  }
  return { text: post.sourceTitle.slice(0, 24), isNewsTag: false };
}

function renderHashtagPreview(text: string): React.ReactNode {
  const parts = text.split(/(#[A-Za-z0-9_一-龥]+)/g);
  return parts.map((part, idx) =>
    part.startsWith("#") ? (
      <span key={idx} style={{ color: "var(--accent-blue)" }}>
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    ),
  );
}

export function OmniChannelConsolePage(): React.JSX.Element {
  const initialData = Route.useLoaderData();
  const [data, setData] = React.useState<SnapshotData>(initialData);
  const [activeView, setActiveView] = React.useState<"console" | "adapters">("console");
  const [activePlatformFilter, setActivePlatformFilter] = React.useState<PlatformId | "all">("all");
  const [sidebarTab, setSidebarTab] = React.useState<"x" | "linkedin" | "threads" | "global">("x");

  // Global Language Toggle state (cn / en)
  const [lang, setLang] = React.useState<UiLang>("zh");
  const t = translations[lang];

  // Subtle status toast in topbar (replaces intrusive window.alert)
  const [toastMsg, setToastMsg] = React.useState<string | null>(null);
  const notify = React.useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  React.useEffect(() => {
    if (!toastMsg) return;
    const timer = window.setTimeout(() => setToastMsg(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toastMsg]);

  // Worker global pause state
  const [isPaused, setIsPaused] = React.useState(false);
  const [isBusy, setIsBusy] = React.useState(false);

  // Selected card in X Post Queue
  const [selectedPostId, setSelectedPostId] = React.useState<string | null>(
    initialData.posts[0]?.id ?? null,
  );

  // Artboard 2: Slide-over Multi-Platform Composer Drawer state
  const [isDrawerOpen, setIsDrawerOpen] = React.useState(false);
  const [drawerMode, setDrawerMode] = React.useState<"create" | "edit">("edit");
  const [activePostId, setActivePostId] = React.useState<string | null>(null);
  const [activePostScore, setActivePostScore] = React.useState<number>(94);
  const [sourceTitle, setSourceTitle] = React.useState("@karpathy · Context Engineering 编译器优化");
  const [sourceUrl, setSourceUrl] = React.useState("https://x.com/karpathy/status/1900104");
  const [sourceMaterial, setSourceMaterial] = React.useState(
    "The hottest new programming language is still English, but context engineering is quietly becoming the real compiler optimization pass for production LLM apps.",
  );
  const [uploadedMediaKeys, setUploadedMediaKeys] = React.useState<string[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const [selectedPlatforms, setSelectedPlatforms] = React.useState<Record<PlatformId, boolean>>({
    x: true,
    linkedin: true,
    threads: true,
    bluesky: false,
  });
  const [editingPlatform, setEditingPlatform] = React.useState<PlatformId>("x");
  const [scheduleOffsetMin, setScheduleOffsetMin] = React.useState<number>(15);
  const [variantsText, setVariantsText] = React.useState<Record<PlatformId, string>>({
    x: "Prompting 只是写语法，Context Engineering 才是真正的「编译器优化」。\n\n很多团队还在死磕花哨的提示词模板，实际上把 50KB 杂乱上下文裁剪成 4KB 高信噪比输入，准确率提升往往远超换更贵的模型。\n\n#AI #ContextEngineering #IndieDev",
    linkedin:
      "Why most engineering teams are optimizing the wrong layer of their LLM stack: Prompt templates are syntax; Context Engineering is the compiler pass.\n\n1. Prune 50KB noisy context into 4KB high-signal payloads\n2. Enforce deterministic Zod schemas via AI SDK\n3. Run edge dispatchers with atomic CAS locks.",
    threads:
      "很多团队还在死磕花哨的 Prompt 模板，其实 Context Engineering 才是真正的编译器优化——把 50KB 杂乱上下文裁成 4KB 高信噪比输入，比盲目换昂贵模型管用太多了。",
    bluesky:
      "Context Engineering > Prompt tinkering. Pruning 50KB noisy context down to 4KB clean signal beats swapping to a 10x pricier model.",
  });

  // Artboard 3: Adapter credential config modal state
  const [editingAdapterPlatform, setEditingAdapterPlatform] = React.useState<PlatformId | null>(
    null,
  );
  const [adapterHandleInput, setAdapterHandleInput] = React.useState("");
  const [adapterTokenInput, setAdapterTokenInput] = React.useState("");
  const [xOauthApiKey, setXOauthApiKey] = React.useState("");
  const [xOauthApiSecret, setXOauthApiSecret] = React.useState("");
  const [xOauthAccessToken, setXOauthAccessToken] = React.useState("");
  const [xOauthAccessSecret, setXOauthAccessSecret] = React.useState("");
  const [adapterEnabledInput, setAdapterEnabledInput] = React.useState(true);
  const [adapterQuotaInput, setAdapterQuotaInput] = React.useState(24);
  const [customRssUrl, setCustomRssUrl] = React.useState("");

  // Left Sidebar Settings State
  const xAdapter = data.adapters.find((a) => a.platform === "x");
  const linkedinAdapter = data.adapters.find((a) => a.platform === "linkedin");
  const threadsAdapter = data.adapters.find((a) => a.platform === "threads");
  const blueskyAdapter = data.adapters.find((a) => a.platform === "bluesky");

  const [xIntervalMin, setXIntervalMin] = React.useState(15);
  const [xIntervalMax, setXIntervalMax] = React.useState(30);
  const [xPostsPerDay, setXPostsPerDay] = React.useState(xAdapter?.dailyQuotaLimit ?? 24);
  const [minScoreThreshold, setMinScoreThreshold] = React.useState(
    data.aiSettings.minAutoApproveScore,
  );
  const [cronSchedule, setCronSchedule] = React.useState("0 */2 * * *");
  const [crosspostRule, setCrosspostRule] = React.useState("≥88分自动改写派生至 LinkedIn");

  // Global Custom AI Settings State
  const [aiBaseUrl, setAiBaseUrl] = React.useState(data.aiSettings.baseUrl);
  const [aiModel, setAiModel] = React.useState(data.aiSettings.model);
  const [aiSystemPrompt, setAiSystemPrompt] = React.useState(data.aiSettings.systemPrompt);
  const [aiApiKeyInput, setAiApiKeyInput] = React.useState("");

  // Fetched Model List State
  const [availableModels, setAvailableModels] = React.useState<string[]>([]);
  const [isFetchingModels, setIsFetchingModels] = React.useState(false);

  // ESC key closes drawer or modal
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingAdapterPlatform) {
          setEditingAdapterPlatform(null);
        } else if (isDrawerOpen) {
          setIsDrawerOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDrawerOpen, editingAdapterPlatform]);

  const refreshSnapshot = async () => {
    const fresh = await getConsoleSnapshotFn();
    setData(fresh);
  };

  const openComposerForPost = (post?: PostItem, focusPlatform?: PlatformId) => {
    if (post) {
      setDrawerMode("edit");
      setActivePostId(post.id);
      setSelectedPostId(post.id);
      setActivePostScore(post.aiScore ?? 88);
      setSourceTitle(post.sourceTitle);
      setSourceUrl(post.sourceUrl ?? "");
      setSourceMaterial(post.rawContent);
      try {
        setUploadedMediaKeys(JSON.parse(post.mediaKeysJson || "[]"));
      } catch {
        setUploadedMediaKeys([]);
      }

      const nextChecked: Record<PlatformId, boolean> = {
        x: false,
        linkedin: false,
        threads: false,
        bluesky: false,
      };
      const nextVariants: Record<PlatformId, string> = {
        x: post.canonicalDraft,
        linkedin: post.rawContent,
        threads: post.canonicalDraft,
        bluesky: post.canonicalDraft.slice(0, 300),
      };

      for (const task of post.tasks) {
        nextChecked[task.platform] = true;
        nextVariants[task.platform] = task.variantContent;
      }
      if (!Object.values(nextChecked).some(Boolean)) {
        nextChecked.x = true;
      }

      setSelectedPlatforms(nextChecked);
      setVariantsText(nextVariants);
      const initialTab =
        focusPlatform ??
        (Object.keys(nextChecked) as PlatformId[]).find((p) => nextChecked[p]) ??
        "x";
      setEditingPlatform(initialTab);
    } else {
      setDrawerMode("create");
      setActivePostId(null);
      setActivePostScore(92);
      setSourceTitle("@karpathy · Context Engineering 编译器优化");
      setSourceUrl("");
      setSourceMaterial("");
      setUploadedMediaKeys([]);
      setSelectedPlatforms({ x: true, linkedin: true, threads: true, bluesky: false });
      setVariantsText({
        x: "",
        linkedin: "",
        threads: "",
        bluesky: "",
      });
      setEditingPlatform("x");
    }
    setIsDrawerOpen(true);
  };

  const handleAiDerive = async (
    styleHint: "default" | "translate_en" | "thread_split" | "sharper" = "default",
  ) => {
    const raw = sourceMaterial.trim() || variantsText[editingPlatform].trim();
    if (raw.length < 4) {
      notify("请先输入至少 4 个字符的统一内容源素材");
      return;
    }
    setIsBusy(true);
    try {
      const res = await aiDeriveDraftFn({
        data: {
          sourceTitle: sourceTitle.trim() || "多平台素材派生",
          rawContent: raw,
          sourceUrl: sourceUrl.trim() || undefined,
          styleHint,
          targetPlatform: editingPlatform,
          currentVariant: variantsText[editingPlatform],
        },
      });
      setActivePostScore(res.score);
      if (styleHint === "default") {
        setVariantsText(res.variants);
        notify(`AI 已完成全平台派生 (Score ${res.score} · ${res.mode === "ai" ? "自定义网关" : "本地智能改写"})`);
      } else {
        setVariantsText((prev) => ({
          ...prev,
          [editingPlatform]: res.variants[editingPlatform],
        }));
        notify(`已更新 ${editingPlatform.toUpperCase()} 专属版本`);
      }
    } catch (err) {
      notify(`AI 派生失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleSaveComposer = async (onlyTwitter: boolean) => {
    const raw = sourceMaterial.trim() || variantsText.x.trim();
    if (raw.length < 4) {
      notify("请先填写统一内容源或专属文案");
      return;
    }
    const chosenPlatforms: PlatformId[] = onlyTwitter
      ? ["x"]
      : (Object.keys(selectedPlatforms) as PlatformId[]).filter((p) => selectedPlatforms[p]);

    if (chosenPlatforms.length === 0) {
      notify("请至少勾选 1 个目标分发平台");
      return;
    }

    setIsBusy(true);
    try {
      const res = await saveComposerPostFn({
        data: {
          postId: drawerMode === "edit" && activePostId ? activePostId : undefined,
          sourceTitle: sourceTitle.trim() || raw.slice(0, 32),
          sourceUrl: sourceUrl.trim() || undefined,
          rawContent: raw,
          platforms: chosenPlatforms,
          variants: variantsText,
          scheduleMinutesFromNow: scheduleOffsetMin,
        },
      });
      await refreshSnapshot();
      setSelectedPostId(res.postId);
      setIsDrawerOpen(false);
      notify(`已确认排期并分发至 ${res.count} 个平台队列`);
    } catch (err) {
      notify(`保存排期失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDiscardComposer = async () => {
    if (drawerMode === "edit" && activePostId) {
      setIsBusy(true);
      try {
        await discardPostFn({ data: { postId: activePostId } });
        await refreshSnapshot();
        notify("已从流水线丢弃该内容及其子任务");
      } catch (err) {
        notify(`丢弃失败: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setIsBusy(false);
      }
    }
    setIsDrawerOpen(false);
  };

  const handlePublishTaskNow = async (taskId: string) => {
    if (isPaused) {
      notify("当前处于全局暂停态，请先点击右上角「恢复全局」");
      return;
    }
    setIsBusy(true);
    try {
      const res = await publishSingleTaskFn({ data: { taskId } });
      await refreshSnapshot();
      notify(
        !res.skipped
          ? `CAS 原子锁认领成功 · 状态: ${res.receipt.outcome.toUpperCase()}`
          : `任务跳过: ${res.reason}`,
      );
    } catch (err) {
      notify(`发布失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleResolveUnknown = async (taskId: string, resolution: "published" | "failed") => {
    setIsBusy(true);
    try {
      await resolveUnknownTaskFn({ data: { taskId, resolution } });
      await refreshSnapshot();
      notify(resolution === "published" ? "已核验标记为成功发布" : "已解除防重锁定并放回待发队列");
    } catch (err) {
      notify(`核验失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    setIsBusy(true);
    try {
      await saveAiSettingsFn({
        data: {
          baseUrl: aiBaseUrl.trim(),
          model: aiModel.trim(),
          minAutoApproveScore: minScoreThreshold,
          systemPrompt:
            aiSystemPrompt.trim() ||
            "You are an expert bilingual tech social media editor generating platform-native posts.",
          apiKey: aiApiKeyInput.trim() ? aiApiKeyInput.trim() : undefined,
          xDailyQuota: xPostsPerDay,
        },
      });
      setAiApiKeyInput("");
      await refreshSnapshot();
      notify("配置已加密持久化至 Cloudflare D1");
    } catch (err) {
      notify(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleFetchAiModels = async () => {
    if (!aiBaseUrl.trim()) {
      notify(lang === "zh" ? "请先填写 Base URL" : "Please enter Base URL first");
      return;
    }
    setIsFetchingModels(true);
    try {
      const res = await fetchAiModelsFn({
        data: {
          baseUrl: aiBaseUrl.trim(),
          apiKey: aiApiKeyInput.trim() ? aiApiKeyInput.trim() : undefined,
        },
      });
      setAvailableModels(res.models);
      if (res.models.length > 0) {
        if (!res.models.includes(aiModel)) {
          setAiModel(res.models[0]);
        }
        notify(
          lang === "zh"
            ? `成功获取 ${res.models.length} 个可用模型`
            : `Successfully fetched ${res.models.length} models`,
        );
      } else {
        notify(
          lang === "zh"
            ? "接口未返回模型列表，请确认 Base URL 与 Key 是否有效"
            : "No models returned by API",
        );
      }
    } catch (err) {
      notify(
        lang === "zh"
          ? `获取模型失败: ${err instanceof Error ? err.message : String(err)}`
          : `Fetch models failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setIsFetchingModels(false);
    }
  };

  const handleRunScrapeNow = async () => {
    setIsBusy(true);
    notify(lang === "zh" ? "正在并发抓取最新信号并调用 AI 评分派生…" : "Scraping signals & generating AI variants…");
    try {
      const res = await runScrapeNowFn({
        data: {
          customRssUrl: customRssUrl.trim() || undefined,
        },
      });
      await refreshSnapshot();
      if (res.count === 0) {
        notify(res.scrapedTitle);
      } else if (res.aiError) {
        notify(
          `已抓取入库 ${res.count} 条（AI 网关回退本地改写: ${res.aiError.slice(0, 60)}）`,
        );
      } else {
        notify(
          `已抓取 ${res.count} 条信号 (${res.mode === "ai" ? "AI 深度改写" : "本地启发式"}) · 首条: ${res.scrapedTitle} (${res.score}分 → ${res.platforms}平台)`,
        );
      }
    } catch (err) {
      notify(`抓取失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleClearOldTweets = async () => {
    setIsBusy(true);
    try {
      const res = await clearOldTweetsFn();
      await refreshSnapshot();
      notify(`已清理 ${res.cleared} 条异常历史任务`);
    } catch (err) {
      notify(`清理失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const handleMediaFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64Data = btoa(binary);
      const res = await uploadMediaToR2Fn({
        data: {
          postId: activePostId ?? "draft",
          fileName: file.name,
          contentType: file.type || "application/octet-stream",
          base64Data,
        },
      });
      setUploadedMediaKeys((prev) => [...prev, res.objectKey]);
      if (activePostId) await refreshSnapshot();
      notify(`媒体附件已上传至 Cloudflare R2 (${file.name})`);
    } catch (err) {
      notify(`R2 上传失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
      e.target.value = "";
    }
  };

  const openAdapterConfigModal = (platform: PlatformId) => {
    const found = data.adapters.find((a) => a.platform === platform);
    setEditingAdapterPlatform(platform);
    setAdapterHandleInput(found?.handle ?? `@angus_${platform}`);
    setAdapterEnabledInput(found?.enabled ?? true);
    setAdapterQuotaInput(found?.dailyQuotaLimit ?? 12);
    setAdapterTokenInput("");
    setXOauthApiKey("");
    setXOauthApiSecret("");
    setXOauthAccessToken("");
    setXOauthAccessSecret("");
  };

  const handleSaveAdapterModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAdapterPlatform) return;
    const found = data.adapters.find((a) => a.platform === editingAdapterPlatform);
    if (!found) return;

    const hasAnyOauth1 =
      xOauthApiKey.trim() ||
      xOauthApiSecret.trim() ||
      xOauthAccessToken.trim() ||
      xOauthAccessSecret.trim();

    if (
      editingAdapterPlatform === "x" &&
      hasAnyOauth1 &&
      (!xOauthApiKey.trim() ||
        !xOauthApiSecret.trim() ||
        !xOauthAccessToken.trim() ||
        !xOauthAccessSecret.trim())
    ) {
      notify("X OAuth 1.0a 需要完整填写 4 项密钥（留空则仅更新配额与 Handle）");
      return;
    }

    setIsBusy(true);
    try {
      await updateAdapterFn({
        data: {
          adapterId: found.id,
          enabled: adapterEnabledInput,
          handle: adapterHandleInput.trim(),
          dailyQuotaLimit: adapterQuotaInput,
          oauth1a:
            editingAdapterPlatform === "x" && hasAnyOauth1
              ? {
                  apiKey: xOauthApiKey.trim(),
                  apiSecret: xOauthApiSecret.trim(),
                  accessToken: xOauthAccessToken.trim(),
                  accessTokenSecret: xOauthAccessSecret.trim(),
                }
              : undefined,
          apiToken:
            editingAdapterPlatform !== "x" ? adapterTokenInput.trim() || undefined : undefined,
        },
      });
      await refreshSnapshot();
      setEditingAdapterPlatform(null);
      notify(`${found.displayName} 凭据已通过 AES-256-GCM 加密持久化`);
    } catch (err) {
      notify(`更新适配器失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsBusy(false);
    }
  };

  // Partition D1 data across the 3 Multi-Platform Rows & 9 Kanban Lanes
  const allPosts = data.posts;
  const xTasks = allPosts.flatMap((p) =>
    p.tasks.filter((t) => t.platform === "x").map((t) => ({ ...t, post: p })),
  );
  const linkedinTasks = allPosts.flatMap((p) =>
    p.tasks.filter((t) => t.platform === "linkedin").map((t) => ({ ...t, post: p })),
  );
  const threadsTasks = allPosts.flatMap((p) =>
    p.tasks
      .filter((t) => t.platform === "threads" || t.platform === "bluesky")
      .map((t) => ({ ...t, post: p })),
  );

  const xQueued = xTasks.filter((t) => t.status === "queued" || t.status === "pending");
  const xHistory = xTasks.filter(
    (t) => t.status === "published" || t.status === "unknown" || t.status === "failed",
  );

  const linkedinSyncSources = allPosts.filter(
    (p) => (p.aiScore ?? 0) >= 85 || p.tasks.some((t) => t.platform === "linkedin"),
  );
  const linkedinQueued = linkedinTasks.filter(
    (t) => t.status === "queued" || t.status === "pending",
  );
  const linkedinHistory = linkedinTasks.filter(
    (t) => t.status === "published" || t.status === "unknown" || t.status === "failed",
  );

  const threadsPoolSources = allPosts.filter(
    (p) =>
      p.sourceTitle.startsWith("HACKER NEWS") ||
      p.tasks.some((t) => t.platform === "threads" || t.platform === "bluesky"),
  );
  const threadsQueued = threadsTasks.filter(
    (t) => t.status === "queued" || t.status === "pending",
  );
  const threadsHistory = threadsTasks.filter(
    (t) => t.status === "published" || t.status === "unknown" || t.status === "failed",
  );

  const enabledAdapterCount = data.adapters.filter((a) => a.enabled).length;
  const checkedDrawerCount = Object.values(selectedPlatforms).filter(Boolean).length;

  return (
    <div className="xbot-shell fixed-viewport">
      {/* =====================================================================
          TOP NAVIGATION BAR (1:1 Artboard 1 & Artboard 3)
         ===================================================================== */}
      {activeView === "adapters" ? (
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="brand"
              onClick={() => setActiveView("console")}
            >
              <span className="brand-mark">𝕏</span>
              <span>XBOT // CHANNEL ADAPTERS</span>
            </button>
            <span style={{ fontSize: "var(--text-xs)", color: "var(--fg-muted)" }}>
              统一 PublisherAdapter 接口：新增平台只需实现 authorize() / validatePost() / publish()
            </span>
          </div>
          <div className="topbar-right">
            {toastMsg && (
              <span className="leaf-badge queued" style={{ textTransform: "none" }}>
                {toastMsg}
              </span>
            )}
            <button
              type="button"
              className="btn-top-ghost"
              style={{ color: "var(--fg-secondary)" }}
              onClick={() => setActiveView("console")}
            >
              ← 返回流水线总控台
            </button>
          </div>
        </header>
      ) : (
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="brand"
              onClick={() => {
                setActiveView("console");
                setActivePlatformFilter("all");
              }}
            >
              <span className="brand-mark">𝕏</span>
              <span>XBOT // OMNI-CHANNEL</span>
            </button>

            <button
              type="button"
              className={`channel-pill ${
                activePlatformFilter === "all" || activePlatformFilter === "x" ? "active" : ""
              }`}
              onClick={() =>
                setActivePlatformFilter((prev) => (prev === "x" ? "all" : "x"))
              }
            >
              <span className={xAdapter?.enabled !== false ? "dot-live" : "dot-off"} />
              <span>𝕏 {xAdapter?.handle || "@angus_ai"}</span>
            </button>

            <button
              type="button"
              className={`channel-pill ${
                activePlatformFilter === "all" || activePlatformFilter === "linkedin"
                  ? "active"
                  : ""
              }`}
              onClick={() =>
                setActivePlatformFilter((prev) => (prev === "linkedin" ? "all" : "linkedin"))
              }
            >
              <span className={linkedinAdapter?.enabled !== false ? "dot-live" : "dot-off"} />
              <span>in Angus Dev</span>
            </button>

            <button
              type="button"
              className={`channel-pill ${activePlatformFilter === "threads" ? "active" : ""}`}
              onClick={() =>
                setActivePlatformFilter((prev) => (prev === "threads" ? "all" : "threads"))
              }
            >
              <span className={threadsAdapter?.enabled !== false ? "dot-live" : "dot-off"} />
              <span>@ Threads</span>
            </button>

            <button
              type="button"
              className="channel-pill muted"
              onClick={() => setActiveView("adapters")}
            >
              <span>＋ 接入新平台 (小红书 / Telegram / Blog)</span>
            </button>
          </div>

          <div className="topbar-right">
            {toastMsg && (
              <span className="leaf-badge queued" style={{ textTransform: "none" }}>
                {toastMsg}
              </span>
            )}
            <button
              type="button"
              className="btn-lang-toggle"
              onClick={() => {
                const nextLang: UiLang = lang === "zh" ? "en" : "zh";
                setLang(nextLang);
                notify(nextLang === "zh" ? "已切换至中文界面" : "Switched to English interface");
              }}
              title="切换全局中英文语言 / Toggle Language"
            >
              🌐 {lang === "zh" ? "CN / EN" : "EN / 中文"}
            </button>
            <span className="stat-kv">
              WORKER:{" "}
              <strong
                style={{
                  color: isPaused ? "var(--accent-amber-bright)" : "var(--accent-green)",
                }}
              >
                {isPaused ? (lang === "zh" ? "PAUSED" : "PAUSED") : t.workerOnline}
              </strong>
            </span>
            <span className="stat-kv">
              {t.postedToday}:{" "}
              <strong>
                {data.metrics.publishedTasks} / {data.metrics.dailyCapTotal}
              </strong>
            </span>
            <button
              type="button"
              className={`btn-top-ghost ${isPaused ? "paused" : ""}`}
              onClick={() => {
                setIsPaused((p) => !p);
                notify(!isPaused ? t.globalPause : t.globalResume);
              }}
            >
              {isPaused ? t.globalResume : t.globalPause}
            </button>
            <button
              type="button"
              className="btn-top"
              onClick={() => openComposerForPost()}
            >
              {t.newPost}
            </button>
          </div>
        </header>
      )}

      {/* =====================================================================
          ARTBOARD 1: MAIN WORKSPACE (LEFT SIDEBAR + 3-ROW PIPELINES)
         ===================================================================== */}
      {activeView === "console" ? (
        <div className="workspace">
          {/* Left Settings Sidebar */}
          <aside className="sidebar">
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span className="field-label">
                <span>{t.switchPlatform}</span>
                <span className="field-hint">{enabledAdapterCount} {t.enabledCount}</span>
              </span>
              <div className="platform-tabs">
                <button
                  type="button"
                  className={`p-tab ${sidebarTab === "x" ? "active" : "enabled"}`}
                  onClick={() => setSidebarTab("x")}
                >
                  {t.tabX}
                </button>
                <button
                  type="button"
                  className={`p-tab ${sidebarTab === "linkedin" ? "active" : "enabled"}`}
                  onClick={() => setSidebarTab("linkedin")}
                >
                  {t.tabLinkedin}
                </button>
                <button
                  type="button"
                  className={`p-tab ${sidebarTab === "threads" ? "active" : "enabled"}`}
                  onClick={() => setSidebarTab("threads")}
                >
                  {t.tabThreads}
                </button>
                <button
                  type="button"
                  className={`p-tab ${sidebarTab === "global" ? "active" : ""}`}
                  onClick={() => setSidebarTab("global")}
                >
                  {t.tabGlobal}
                </button>
              </div>
            </div>

            {sidebarTab === "x" && (
              <div className="settings-group">
                <div className="section-heading">
                  <span>{t.xSettingsTitle}</span>
                  <span
                    style={{
                      color: isPaused ? "var(--accent-amber)" : "var(--accent-green)",
                      fontSize: "10px",
                    }}
                  >
                    ● {isPaused ? "PAUSED" : "RUNNING"}
                  </span>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.postInterval}</span>
                    <span className="field-hint">{t.randomJitter}</span>
                  </div>
                  <div className="input-row-2">
                    <div className="input-box">
                      <input
                        className="input-raw"
                        type="number"
                        value={xIntervalMin}
                        onChange={(e) => setXIntervalMin(Number(e.target.value))}
                      />
                      <span className="stepper">
                        <button
                          type="button"
                          onClick={() => setXIntervalMin((v) => v + 5)}
                          aria-label="Increase minimum interval"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          onClick={() => setXIntervalMin((v) => Math.max(5, v - 5))}
                          aria-label="Decrease minimum interval"
                        >
                          ▼
                        </button>
                      </span>
                    </div>
                    <div className="input-box">
                      <input
                        className="input-raw"
                        type="number"
                        value={xIntervalMax}
                        onChange={(e) => setXIntervalMax(Number(e.target.value))}
                      />
                      <span className="stepper">
                        <button
                          type="button"
                          onClick={() => setXIntervalMax((v) => v + 5)}
                          aria-label="Increase maximum interval"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          onClick={() => setXIntervalMax((v) => Math.max(10, v - 5))}
                          aria-label="Decrease maximum interval"
                        >
                          ▼
                        </button>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>Posts Per Day (X 每日上限)</span>
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="number"
                      value={xPostsPerDay}
                      onChange={(e) => setXPostsPerDay(Number(e.target.value))}
                    />
                    <span className="stepper">
                      <button
                        type="button"
                        onClick={() => setXPostsPerDay((v) => v + 1)}
                        aria-label="Increase posts per day"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        onClick={() => setXPostsPerDay((v) => Math.max(1, v - 1))}
                        aria-label="Decrease posts per day"
                      >
                        ▼
                      </button>
                    </span>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.minScoreLabel}</span>
                    <span className="field-hint">{t.minScoreHint}</span>
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="number"
                      value={minScoreThreshold}
                      onChange={(e) => setMinScoreThreshold(Number(e.target.value))}
                    />
                    <span className="stepper">
                      <button
                        type="button"
                        onClick={() => setMinScoreThreshold((v) => Math.min(100, v + 1))}
                        aria-label="Increase minimum score"
                      >
                        ▲
                      </button>
                      <button
                        type="button"
                        onClick={() => setMinScoreThreshold((v) => Math.max(0, v - 1))}
                        aria-label="Decrease minimum score"
                      >
                        ▼
                      </button>
                    </span>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>Scrape Schedule (cron)</span>
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="text"
                      value={cronSchedule}
                      onChange={(e) => setCronSchedule(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.crosspostRule}</span>
                  </div>
                  <div
                    className="input-box"
                    style={{ fontSize: "var(--text-xs)", fontWeight: 500 }}
                  >
                    <select
                      className="input-raw"
                      value={crosspostRule}
                      onChange={(e) => setCrosspostRule(e.target.value)}
                    >
                      <option value="≥88分自动改写派生至 LinkedIn">
                        ≥88分自动改写派生至 LinkedIn
                      </option>
                      <option value="≥80分自动镜像同步至 Threads">
                        ≥80分自动镜像同步至 Threads
                      </option>
                      <option value="仅人工审核后跨平台分发">仅人工审核后跨平台分发</option>
                    </select>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.customRssLabel}</span>
                    <span className="field-hint">{t.customRssHint}</span>
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="url"
                      style={{ fontSize: "11px" }}
                      value={customRssUrl}
                      onChange={(e) => setCustomRssUrl(e.target.value)}
                      placeholder={t.customRssPlaceholder}
                    />
                  </div>
                </div>

                <div className="btn-stack">
                  <button
                    type="button"
                    className="leaf-btn primary"
                    onClick={handleSaveSettings}
                    disabled={isBusy}
                  >
                    {t.saveXSettings}
                  </button>
                  <button
                    type="button"
                    className="leaf-btn"
                    onClick={handleRunScrapeNow}
                    disabled={isBusy}
                  >
                    {t.runScrapeNow}
                  </button>
                  <button
                    type="button"
                    className="leaf-btn amber"
                    onClick={handleClearOldTweets}
                    disabled={isBusy}
                  >
                    {t.clearOldTweets}
                  </button>
                </div>
              </div>
            )}

            {(sidebarTab === "linkedin" || sidebarTab === "threads") && (
              <div className="settings-group">
                <div className="section-heading">
                  <span>
                    {sidebarTab === "linkedin" ? "LINKEDIN SETTINGS" : "THREADS / BLOG SETTINGS"}
                  </span>
                  <span style={{ color: "var(--accent-blue-bright)", fontSize: "10px" }}>
                    ● {sidebarTab === "linkedin" ? "SYNC READY" : "MIRROR ON"}
                  </span>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>绑定账号标识</span>
                  </div>
                  <div className="input-box">
                    <span>
                      {sidebarTab === "linkedin"
                        ? linkedinAdapter?.handle || "Angus Dev"
                        : threadsAdapter?.handle || "@angus_threads"}
                    </span>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>每日配额上限</span>
                  </div>
                  <div className="input-box">
                    <span>
                      {sidebarTab === "linkedin"
                        ? `${linkedinAdapter?.dailyQuotaLimit ?? 4} posts / day`
                        : `${threadsAdapter?.dailyQuotaLimit ?? 6} posts / day`}
                    </span>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>单帖字符上限</span>
                  </div>
                  <div className="input-box">
                    <span>{PLATFORM_LIMITS[sidebarTab]} chars</span>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>错峰延迟策略</span>
                  </div>
                  <div
                    className="input-box"
                    style={{ fontSize: "var(--text-xs)", fontWeight: 500 }}
                  >
                    <span>
                      {sidebarTab === "linkedin"
                        ? "X 首发后 +180m 职场深度长文"
                        : "X 首发后 +15m 去标签口语化"}
                    </span>
                  </div>
                </div>

                <div className="btn-stack">
                  <button
                    type="button"
                    className="leaf-btn primary"
                    onClick={() => {
                      setActiveView("adapters");
                      openAdapterConfigModal(sidebarTab);
                    }}
                  >
                    配置 {sidebarTab === "linkedin" ? "LinkedIn" : "Threads"} 授权凭据
                  </button>
                  <button
                    type="button"
                    className="leaf-btn"
                    onClick={async () => {
                      setIsBusy(true);
                      try {
                        await triggerScheduledRunFn();
                        await refreshSnapshot();
                        notify("已手动执行一次 Worker Cron 队列调度");
                      } finally {
                        setIsBusy(false);
                      }
                    }}
                    disabled={isBusy}
                  >
                    立即执行队列调度
                  </button>
                </div>
              </div>
            )}

            {sidebarTab === "global" && (
              <div className="settings-group">
                <div className="section-heading accent-blue">
                  <span>CUSTOM AI GATEWAY</span>
                  <span style={{ fontSize: "10px", color: "var(--accent-green)" }}>
                    {data.aiSettings.hasApiKey ? "KEY ENCRYPTED" : "FALLBACK"}
                  </span>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.aiBaseUrlLabel}</span>
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="url"
                      style={{ fontSize: "var(--text-xs)" }}
                      value={aiBaseUrl}
                      onChange={(e) => setAiBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                    />
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.aiModelLabel}</span>
                    {availableModels.length > 0 && (
                      <span className="field-hint" style={{ color: "var(--accent-green)" }}>
                        {availableModels.length} {t.modelsFoundCount}
                      </span>
                    )}
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="text"
                      style={{ fontSize: "var(--text-xs)" }}
                      value={aiModel}
                      onChange={(e) => setAiModel(e.target.value)}
                      placeholder={t.aiModelPlaceholder}
                    />
                  </div>

                  {/* Dynamic model selector dropdown if models are fetched */}
                  {availableModels.length > 0 && (
                    <div style={{ marginTop: "6px" }}>
                      <select
                        className="ai-model-select"
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                      >
                        <option value="" disabled>
                          {t.selectModelPrompt}
                        </option>
                        {availableModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div style={{ marginTop: "6px" }}>
                    <button
                      type="button"
                      className="leaf-btn"
                      style={{
                        width: "100%",
                        height: "28px",
                        fontSize: "11px",
                        borderColor: "var(--accent-blue-border)",
                        color: "var(--accent-blue-bright)",
                      }}
                      onClick={handleFetchAiModels}
                      disabled={isFetchingModels || isBusy}
                    >
                      {isFetchingModels ? t.fetchingModels : t.fetchModelsBtn}
                    </button>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.aiApiKeyLabel} (AES-256-GCM)</span>
                    <span className="field-hint">{data.aiSettings.keySource}</span>
                  </div>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="password"
                      style={{ fontSize: "var(--text-xs)" }}
                      value={aiApiKeyInput}
                      onChange={(e) => setAiApiKeyInput(e.target.value)}
                      placeholder={t.aiApiKeyPlaceholder}
                    />
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>{t.systemPromptLabel}</span>
                  </div>
                  <textarea
                    className="input-raw"
                    rows={3}
                    style={{
                      background: "var(--bg-input)",
                      border: "1px solid var(--border-default)",
                      borderRadius: "var(--radius-sm)",
                      padding: "6px 8px",
                      fontSize: "11px",
                      resize: "vertical",
                    }}
                    value={aiSystemPrompt}
                    onChange={(e) => setAiSystemPrompt(e.target.value)}
                  />
                </div>

                <div className="btn-stack">
                  <button
                    type="button"
                    className="leaf-btn primary"
                    onClick={handleSaveSettings}
                    disabled={isBusy}
                  >
                    {t.saveAiSettings}
                  </button>
                  <button
                    type="button"
                    className="leaf-btn"
                    onClick={async () => {
                      setIsBusy(true);
                      try {
                        const res = await triggerScheduledRunFn();
                        await refreshSnapshot();
                        notify(
                          lang === "zh"
                            ? `Cron 调度完成 · 认领分发 ${res.dispatchedTasks} 条任务`
                            : `Cron dispatch complete · processed ${res.dispatchedTasks} tasks`,
                        );
                      } finally {
                        setIsBusy(false);
                      }
                    }}
                    disabled={isBusy}
                  >
                    {t.triggerCron}
                  </button>
                  <button
                    type="button"
                    className="leaf-btn danger"
                    onClick={() =>
                      authClient.signOut({
                        fetchOptions: {
                          onSuccess: () => {
                            window.location.href = "/login";
                          },
                        },
                      })
                    }
                  >
                    {t.signOut}
                  </button>
                </div>
              </div>
            )}

            {/* Multi-Platform Quick Status Summary (1:1 Artboard 1) */}
            <div className="settings-group" style={{ marginTop: "auto" }}>
              <div className="section-heading accent-blue">
                <span>MULTI-PLATFORM CHANNELS</span>
                <span style={{ fontSize: "10px", color: "var(--fg-muted)" }}>点击切换</span>
              </div>
              <div className="channel-status-list">
                <button
                  type="button"
                  className="channel-status-row"
                  onClick={() => setSidebarTab("x")}
                >
                  <span>
                    <strong>𝕏 Twitter</strong> · {xPostsPerDay}/day
                  </span>
                  <span style={{ color: "var(--accent-green)" }}>队列 {xQueued.length} 条</span>
                </button>
                <button
                  type="button"
                  className="channel-status-row"
                  onClick={() => setSidebarTab("linkedin")}
                >
                  <span>
                    <strong>in LinkedIn</strong> · {linkedinAdapter?.dailyQuotaLimit ?? 4}/day
                  </span>
                  <span style={{ color: "var(--accent-blue-bright)" }}>
                    队列 {linkedinQueued.length} 条
                  </span>
                </button>
                <button
                  type="button"
                  className="channel-status-row"
                  onClick={() => setSidebarTab("threads")}
                >
                  <span>
                    <strong>@ Threads</strong> · {threadsAdapter?.dailyQuotaLimit ?? 6}/day
                  </span>
                  <span style={{ color: "var(--accent-purple)" }}>
                    队列 {threadsQueued.length} 条
                  </span>
                </button>
                <button
                  type="button"
                  className="channel-status-row"
                  style={{ color: "var(--fg-muted)" }}
                  onClick={() => setActiveView("adapters")}
                >
                  <span>
                    <strong>B Blog / Webhook</strong>
                  </span>
                  <span>{blueskyAdapter?.enabled ? "已开启 →" : "待开启 →"}</span>
                </button>
              </div>
            </div>
          </aside>

          {/* Right Stage: 3 Horizontal Multi-Platform Pipeline Rows */}
          <main className="pipelines">
            {/* ROW 1: X / TWITTER */}
            {(activePlatformFilter === "all" || activePlatformFilter === "x") && (
              <section className="pipeline-row">
                <div className="pipeline-header">
                  <div className="pipeline-title">
                    <span className="p-glyph x">𝕏</span>
                    <span>X / TWITTER · 主力首发流水线</span>
                  </div>
                  <div className="pipeline-metrics">
                    <span>
                      Scraped: <strong>{allPosts.length}</strong>
                    </span>
                    <span>
                      Queued: <strong>{xQueued.length}</strong>
                    </span>
                    <span>
                      Posted:{" "}
                      <strong>{xHistory.filter((t) => t.status === "published").length}</strong>
                    </span>
                  </div>
                </div>

                <div className="lanes-3">
                  {/* X Col 1: Tweets & Feeds */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Tweets &amp; Feeds</span>
                        <span className="lane-sub">素材抓取</span>
                      </div>
                      <span className="count-pill">{allPosts.length}</span>
                    </div>
                    <div className="lane-body">
                      {allPosts.map((post) => {
                        const src = extractSourceHandle(post);
                        return (
                          <article
                            key={post.id}
                            className="item-card clickable"
                            onClick={() => openComposerForPost(post, "x")}
                          >
                            <div className="card-meta">
                              <span className={src.isNewsTag ? "source-tag" : "handle"}>
                                {src.text}
                              </span>
                              <span className="time-ago">
                                SCORE {post.aiScore ?? "--"} · {formatRelativeAgo(post.createdAtIso)}
                              </span>
                            </div>
                            <p className="card-text">{post.rawContent}</p>
                          </article>
                        );
                      })}
                    </div>
                  </div>

                  {/* X Col 2: Post Queue */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Post Queue</span>
                        <span className="lane-sub">X 待发队列</span>
                      </div>
                      <span className="count-pill">{xQueued.length}</span>
                    </div>
                    <div className="lane-body">
                      {xQueued.map((task, idx) => {
                        const hasCrosspost = task.post.tasks.some((t) => t.platform !== "x");
                        const isSelected = selectedPostId
                          ? task.postId === selectedPostId
                          : idx === 0;
                        const isReplyReview = task.status === "pending";
                        return (
                          <article
                            key={task.id}
                            className={`item-card ${isSelected ? "selected" : ""}`}
                            onClick={() => setSelectedPostId(task.postId)}
                          >
                            <div className="card-meta">
                              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                <span className="handle">
                                  {task.post.sourceTitle.startsWith("Reply →")
                                    ? task.post.sourceTitle
                                    : xAdapter?.handle || "@angus_ai"}
                                </span>
                                {hasCrosspost && <span className="sync-tag">⇄ 已派生 in / @</span>}
                              </div>
                              {isReplyReview ? (
                                <span className="leaf-badge generated">
                                  REVIEW · {task.post.aiScore ?? 78}分
                                </span>
                              ) : (
                                <span className="leaf-badge queued">
                                  {formatCountdownBadge(task.post.scheduledAtIso, "IN 14M")}
                                </span>
                              )}
                            </div>
                            <p className="card-text">{task.variantContent}</p>
                            <div className="card-footer">
                              <span>
                                {task.variantContent.length}/280 · Score {task.post.aiScore ?? 85}
                              </span>
                              <div className="mini-actions">
                                <button
                                  type="button"
                                  className="mini-btn primary"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openComposerForPost(task.post, "x");
                                  }}
                                >
                                  多平台编辑
                                </button>
                                <button
                                  type="button"
                                  className="mini-btn approve"
                                  disabled={isBusy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handlePublishTaskNow(task.id);
                                  }}
                                >
                                  立即发
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>

                  {/* X Col 3: Posted & Unknown Anti-Duplicate Guard */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Posted</span>
                        <span className="lane-sub">X 已发布</span>
                      </div>
                      <span className="count-pill">{xHistory.length}</span>
                    </div>
                    <div className="lane-body">
                      {xHistory.map((task) => {
                        const isUnknownOrFailed =
                          task.status === "unknown" || task.status === "failed";
                        return (
                          <article
                            key={task.id}
                            className={`item-card ${isUnknownOrFailed ? "error" : ""}`}
                          >
                            <div className="card-meta">
                              {isUnknownOrFailed ? (
                                <span
                                  style={{
                                    color: "var(--accent-red)",
                                    fontWeight: 600,
                                  }}
                                >
                                  {task.lastError || "HTTP 504 · 防重锁定"}
                                </span>
                              ) : (
                                <span className="handle">{xAdapter?.handle || "@angus_ai"}</span>
                              )}
                              <span
                                className={`leaf-badge ${isUnknownOrFailed ? "failed" : "posted"}`}
                              >
                                {task.status === "published"
                                  ? "POSTED"
                                  : task.status.toUpperCase()}
                              </span>
                            </div>
                            <p className="card-text">{task.variantContent}</p>
                            <div className="card-footer">
                              <span>{formatRelativeAgo(task.publishedAtIso)}</span>
                              {task.status === "unknown" ? (
                                <div className="mini-actions">
                                  <button
                                    type="button"
                                    className="mini-btn approve"
                                    disabled={isBusy}
                                    onClick={() => handleResolveUnknown(task.id, "published")}
                                  >
                                    确认已发
                                  </button>
                                  <button
                                    type="button"
                                    className="mini-btn retry"
                                    disabled={isBusy}
                                    onClick={() => handleResolveUnknown(task.id, "failed")}
                                  >
                                    重回队列
                                  </button>
                                </div>
                              ) : task.externalPostUrl ? (
                                <a
                                  href={task.externalPostUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  style={{ color: "var(--fg-muted)", textDecoration: "none" }}
                                >
                                  x.com ↗
                                </a>
                              ) : (
                                <span>x.com ↗</span>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* ROW 2: LINKEDIN */}
            {(activePlatformFilter === "all" || activePlatformFilter === "linkedin") && (
              <section className="pipeline-row">
                <div className="pipeline-header">
                  <div className="pipeline-title">
                    <span className="p-glyph in">in</span>
                    <span>LINKEDIN · 深度长帖流水线（支持从 X 高分推文自动扩写）</span>
                  </div>
                  <div className="pipeline-metrics">
                    <span>
                      Discovered: <strong>{linkedinSyncSources.length}</strong>
                    </span>
                    <span>
                      Queued: <strong>{linkedinQueued.length}</strong>
                    </span>
                    <span>
                      Posted:{" "}
                      <strong>
                        {linkedinHistory.filter((t) => t.status === "published").length}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="lanes-3">
                  {/* LinkedIn Col 1: News & X Sync */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">News &amp; X Sync</span>
                        <span className="lane-sub">资讯与联动</span>
                      </div>
                      <span className="count-pill">{linkedinSyncSources.length}</span>
                    </div>
                    <div className="lane-body">
                      {linkedinSyncSources.map((post) => (
                        <article
                          key={post.id}
                          className="item-card clickable"
                          onClick={() => openComposerForPost(post, "linkedin")}
                        >
                          <div className="card-meta">
                            <span className="sync-tag">
                              FROM 𝕏 #{post.id.slice(0, 4).toUpperCase()} ({post.aiScore ?? 90}分)
                            </span>
                            <span className="time-ago">{formatRelativeAgo(post.createdAtIso)}</span>
                          </div>
                          <p className="card-text">
                            已从 X 高分素材「{post.sourceTitle}」捕获，点击扩写或调整职场深度长帖...
                          </p>
                        </article>
                      ))}
                    </div>
                  </div>

                  {/* LinkedIn Col 2: Generated Posts */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Generated Posts</span>
                        <span className="lane-sub">领英待发</span>
                      </div>
                      <span className="count-pill">{linkedinQueued.length}</span>
                    </div>
                    <div className="lane-body">
                      {linkedinQueued.map((task) => (
                        <article key={task.id} className="item-card">
                          <div className="card-meta">
                            <span className="handle">
                              LinkedIn Long-form ({task.variantContent.length}字)
                            </span>
                            <span className="leaf-badge queued">17:30 发送</span>
                          </div>
                          <p className="card-text">{task.variantContent}</p>
                          <div className="card-footer">
                            <span>{task.variantContent.length}/3000</span>
                            <div className="mini-actions">
                              <button
                                type="button"
                                className="mini-btn primary"
                                onClick={() => openComposerForPost(task.post, "linkedin")}
                              >
                                多平台编辑
                              </button>
                              <button
                                type="button"
                                className="mini-btn approve"
                                disabled={isBusy}
                                onClick={() => handlePublishTaskNow(task.id)}
                              >
                                立即发
                              </button>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>

                  {/* LinkedIn Col 3: Posted */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Posted</span>
                        <span className="lane-sub">领英已发布</span>
                      </div>
                      <span className="count-pill">{linkedinHistory.length}</span>
                    </div>
                    <div className="lane-body">
                      {linkedinHistory.map((task) => (
                        <article key={task.id} className="item-card">
                          <div className="card-meta">
                            <span className="handle">Angus Dev</span>
                            <span className="leaf-badge posted">POSTED</span>
                          </div>
                          <p className="card-text">{task.variantContent}</p>
                        </article>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* ROW 3: THREADS / BLOG */}
            {(activePlatformFilter === "all" || activePlatformFilter === "threads") && (
              <section className="pipeline-row">
                <div className="pipeline-header">
                  <div className="pipeline-title">
                    <span className="p-glyph th">@</span>
                    <span>THREADS / BLOG · 同步分发与长文归档流水线</span>
                  </div>
                  <div className="pipeline-metrics">
                    <span>
                      Synced: <strong>{threadsPoolSources.length}</strong>
                    </span>
                    <span>
                      Generated: <strong>{threadsQueued.length}</strong>
                    </span>
                    <span>
                      Published:{" "}
                      <strong>
                        {threadsHistory.filter((t) => t.status === "published").length}
                      </strong>
                    </span>
                  </div>
                </div>

                <div className="lanes-3">
                  {/* Threads Col 1: Cross-Post Pool */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Cross-Post Pool</span>
                        <span className="lane-sub">多端素材池</span>
                      </div>
                      <span className="count-pill">{threadsPoolSources.length}</span>
                    </div>
                    <div className="lane-body">
                      {threadsPoolSources.map((post) => (
                        <article
                          key={post.id}
                          className="item-card clickable"
                          onClick={() => openComposerForPost(post, "threads")}
                        >
                          <div className="card-meta">
                            <span className="source-tag">{post.sourceTitle}</span>
                            <span className="time-ago">{formatRelativeAgo(post.createdAtIso)}</span>
                          </div>
                          <p className="card-text">{post.rawContent}</p>
                        </article>
                      ))}
                    </div>
                  </div>

                  {/* Threads Col 2: Generated Drafts */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Generated Drafts</span>
                        <span className="lane-sub">待发草稿</span>
                      </div>
                      <span className="count-pill">{threadsQueued.length}</span>
                    </div>
                    <div className="lane-body">
                      {threadsQueued.map((task) => (
                        <article key={task.id} className="item-card">
                          <div className="card-meta">
                            <span style={{ color: "var(--accent-purple)", fontWeight: 600 }}>
                              {task.platform === "bluesky"
                                ? "Bluesky / Blog 300字版"
                                : "Threads 500字口语版"}
                            </span>
                            <span className="leaf-badge generated">GENERATED</span>
                          </div>
                          <p className="card-text">{task.variantContent}</p>
                          <div className="card-footer">
                            <span>
                              {task.variantContent.length}/{PLATFORM_LIMITS[task.platform]}
                            </span>
                            <div className="mini-actions">
                              <button
                                type="button"
                                className="mini-btn primary"
                                onClick={() => openComposerForPost(task.post, task.platform)}
                              >
                                多平台编辑
                              </button>
                              <button
                                type="button"
                                className="mini-btn approve"
                                disabled={isBusy}
                                onClick={() => handlePublishTaskNow(task.id)}
                              >
                                立即发
                              </button>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>

                  {/* Threads Col 3: Published */}
                  <div className="lane">
                    <div className="lane-header">
                      <div>
                        <span className="lane-title">Published</span>
                        <span className="lane-sub">已发布</span>
                      </div>
                      <span className="count-pill">{threadsHistory.length}</span>
                    </div>
                    <div className="lane-body">
                      {threadsHistory.map((task) => (
                        <article key={task.id} className="item-card">
                          <div className="card-meta">
                            <span style={{ color: "var(--accent-purple)", fontWeight: 600 }}>
                              {threadsAdapter?.handle || "@angus_threads"}
                            </span>
                            <span className="leaf-badge posted">POSTED</span>
                          </div>
                          <p className="card-text">{task.variantContent}</p>
                        </article>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}
          </main>
        </div>
      ) : (
        /* =====================================================================
            ARTBOARD 3: CHANNEL ADAPTERS REGISTRY
           ===================================================================== */
        <div className="adapters-page">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "12px",
            }}
          >
            <div>
              <h2 style={{ fontSize: "var(--text-lg)", fontWeight: 700 }}>
                多平台发布渠道管理 (Channel Registry)
              </h2>
              <p
                style={{
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-secondary)",
                  marginTop: "4px",
                }}
              >
                每个渠道独立维护 OAuth 令牌刷新、字数/媒体校验规则、每日限流配额与防重复状态机
              </p>
            </div>
            <button
              type="button"
              className="leaf-btn primary"
              style={{ padding: "0 16px" }}
              onClick={() => openAdapterConfigModal("bluesky")}
            >
              ＋ 添加自定义 Webhook 渠道
            </button>
          </div>

          <div className="adapters-grid">
            {/* Adapter 1: X (V1 Core) */}
            <div className="adapter-card active">
              <div className="card-meta">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="p-glyph x">𝕏</span>
                  <strong style={{ fontSize: "var(--text-md)" }}>
                    X / Twitter (V1 首发实现)
                  </strong>
                </div>
                <span className="leaf-badge posted">
                  {xAdapter?.enabled !== false ? "CONNECTED" : "DISABLED"}
                </span>
              </div>
              <p style={{ fontSize: "var(--text-xs)", color: "var(--fg-secondary)" }}>
                官方 X API v2 + OAuth 1.0a 静态四件套签名（永不过期、零掉线率）。支持文字推文与 R2 多图上传。
              </p>
              <div
                className="item-card"
                style={{
                  background: "var(--bg-input)",
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-muted)",
                }}
              >
                <div>
                  绑定账号:{" "}
                  <strong style={{ color: "var(--fg-primary)" }}>
                    {xAdapter?.handle || "@angus_ai"}
                  </strong>
                </div>
                <div>校验规则: 280 chars (中文聚焦 AI / 金融 / 独立开发) · 最多 4 图</div>
                <div>
                  Token 状态:{" "}
                  {xAdapter?.hasCredentials
                    ? "OAuth 1.0a 四件套已 AES-256-GCM 加密绑定 (永不过期)"
                    : "本地沙盒模拟模式 (点击下方「配置 OAuth 1.0a」填入四件套)"}
                </div>
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  className="leaf-btn"
                  style={{ flex: 1, height: "32px", fontSize: "var(--text-xs)" }}
                  disabled={isBusy}
                  onClick={async () => {
                    if (xQueued[0]) {
                      await handlePublishTaskNow(xQueued[0].id);
                    } else {
                      notify("待发队列暂无 X 任务，请先新建一条内容");
                    }
                  }}
                >
                  测试发推
                </button>
                <button
                  type="button"
                  className="leaf-btn primary"
                  style={{ flex: 1, height: "32px", fontSize: "var(--text-xs)" }}
                  onClick={() => openAdapterConfigModal("x")}
                >
                  配置 OAuth 1.0a
                </button>
              </div>
            </div>

            {/* Adapter 2: LinkedIn */}
            <div className={`adapter-card ${linkedinAdapter?.hasCredentials ? "active" : ""}`}>
              <div className="card-meta">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="p-glyph in">in</span>
                  <strong style={{ fontSize: "var(--text-md)" }}>LinkedIn (预留适配器)</strong>
                </div>
                <span
                  className={`leaf-badge ${linkedinAdapter?.hasCredentials ? "posted" : "queued"}`}
                >
                  {linkedinAdapter?.hasCredentials ? "CONNECTED" : "PLUGIN READY"}
                </span>
              </div>
              <p style={{ fontSize: "var(--text-xs)", color: "var(--fg-secondary)" }}>
                支持个人 Profile 与公司主页长帖发布。可配置将 X 高互动/高分推文自动扩写为职场深度帖。
              </p>
              <div
                className="item-card"
                style={{
                  background: "var(--bg-input)",
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-muted)",
                }}
              >
                <div>认证方式: LinkedIn OAuth 2.0 (w_member_social)</div>
                <div>校验规则: 3,000 chars · 支持文章外链卡片</div>
                <div>默认排期: 工作日 09:00 / 17:30</div>
              </div>
              <button
                type="button"
                className="leaf-btn primary"
                style={{ height: "32px", fontSize: "var(--text-xs)" }}
                onClick={() => openAdapterConfigModal("linkedin")}
              >
                连接 LinkedIn 账号
              </button>
            </div>

            {/* Adapter 3: Threads / Bluesky */}
            <div className={`adapter-card ${threadsAdapter?.hasCredentials ? "active" : ""}`}>
              <div className="card-meta">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="p-glyph th">@</span>
                  <strong style={{ fontSize: "var(--text-md)" }}>
                    Threads / Bluesky (预留适配器)
                  </strong>
                </div>
                <span
                  className={`leaf-badge ${threadsAdapter?.hasCredentials ? "posted" : "queued"}`}
                >
                  {threadsAdapter?.hasCredentials ? "CONNECTED" : "PLUGIN READY"}
                </span>
              </div>
              <p style={{ fontSize: "var(--text-xs)", color: "var(--fg-secondary)" }}>
                短内容社交平台零成本同步分发。支持与 X 队列错峰 15 分钟自动镜像或微调语气发布。
              </p>
              <div
                className="item-card"
                style={{
                  background: "var(--bg-input)",
                  fontSize: "var(--text-xs)",
                  color: "var(--fg-muted)",
                }}
              >
                <div>认证方式: Meta Threads API / AT Protocol</div>
                <div>校验规则: 500 chars (Threads) / 300 chars (Bsky)</div>
                <div>同步模式: 镜像 X 推文并去除 #Hashtag 堆砌</div>
              </div>
              <button
                type="button"
                className="leaf-btn primary"
                style={{ height: "32px", fontSize: "var(--text-xs)" }}
                onClick={() => openAdapterConfigModal("threads")}
              >
                连接 Threads / Bluesky
              </button>
            </div>

            {/* Adapter 4: Telegram Channel */}
            <div className="adapter-card">
              <div className="card-meta">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="p-glyph in">✈</span>
                  <strong style={{ fontSize: "var(--text-md)" }}>
                    Telegram 频道 (预留适配器)
                  </strong>
                </div>
                <span className="leaf-badge generated">EXTENSIBLE</span>
              </div>
              <p style={{ fontSize: "var(--text-xs)", color: "var(--fg-secondary)" }}>
                通过 Bot Token 同步推送至 TG 资讯频道或社群，适合科技/Crypto/AI 快讯类账号双端沉淀粉丝。
              </p>
              <button
                type="button"
                className="leaf-btn"
                style={{ height: "32px", fontSize: "var(--text-xs)", marginTop: "auto" }}
                onClick={() => openAdapterConfigModal("threads")}
              >
                配置 Bot Token
              </button>
            </div>

            {/* Adapter 5: Universal Webhook / Blog */}
            <div className={`adapter-card ${blueskyAdapter?.enabled ? "active" : ""}`}>
              <div className="card-meta">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <span className="p-glyph blog">⌘</span>
                  <strong style={{ fontSize: "var(--text-md)" }}>
                    通用 Webhook / 博客 / 国内平台
                  </strong>
                </div>
                <span className="leaf-badge generated">UNIVERSAL</span>
              </div>
              <p style={{ fontSize: "var(--text-xs)", color: "var(--fg-secondary)" }}>
                标准签名 HTTP POST 接口：可对接自有博客、n8n、小红书/公众号自动化脚本或任意第三方发帖服务。
              </p>
              <button
                type="button"
                className="leaf-btn"
                style={{ height: "32px", fontSize: "var(--text-xs)", marginTop: "auto" }}
                onClick={() => openAdapterConfigModal("bluesky")}
              >
                配置 Webhook Endpoint
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          ARTBOARD 2: RIGHT SLIDE-OVER MULTI-PLATFORM COMPOSER DRAWER
         ===================================================================== */}
      {isDrawerOpen && (
        <div className="backdrop" onClick={() => setIsDrawerOpen(false)}>
          <section
            className="drawer"
            onClick={(e) => e.stopPropagation()}
            aria-label="Multi-Platform Composer Drawer"
          >
            <div className="drawer-header">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontWeight: 700, fontSize: "var(--text-md)" }}>
                  {drawerMode === "edit" && activePostId
                    ? `OMNI-POST #${activePostId.slice(0, 4).toUpperCase()} · 一源多端改写与排期`
                    : "OMNI-POST · 新建一源多端改写与排期"}
                </span>
                <span className="leaf-badge queued">已勾选 {checkedDrawerCount} 个目标平台</span>
              </div>
              <button
                type="button"
                className="mini-btn"
                style={{ padding: "4px 10px", fontSize: "var(--text-xs)" }}
                onClick={() => setIsDrawerOpen(false)}
              >
                ESC 关闭 ✕
              </button>
            </div>

            <div className="drawer-body">
              {/* Shared Source Material */}
              <div className="item-card" style={{ background: "var(--bg-input)", gap: "8px" }}>
                <div className="card-meta" style={{ flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flex: 1 }}>
                    <span className="handle" style={{ whiteSpace: "nowrap" }}>
                      统一内容源 ·
                    </span>
                    <input
                      className="input-raw"
                      style={{
                        fontSize: "var(--text-xs)",
                        color: "var(--accent-blue-bright)",
                        fontWeight: 600,
                      }}
                      value={sourceTitle}
                      onChange={(e) => setSourceTitle(e.target.value)}
                      placeholder="输入素材来源或标题 (如 @karpathy)"
                    />
                    <span className="time-ago" style={{ whiteSpace: "nowrap" }}>
                      (Score {activePostScore})
                    </span>
                  </div>
                  <button
                    type="button"
                    className="mini-btn primary"
                    disabled={isBusy}
                    onClick={() => handleAiDerive("default")}
                  >
                    {isBusy ? "AI 派生中..." : "↻ 重新按此素材派生全平台文案"}
                  </button>
                </div>

                <textarea
                  className="input-raw"
                  rows={2}
                  style={{
                    fontSize: "var(--text-xs)",
                    color: "var(--fg-secondary)",
                    lineHeight: 1.5,
                    resize: "vertical",
                  }}
                  value={sourceMaterial}
                  onChange={(e) => setSourceMaterial(e.target.value)}
                  placeholder="粘贴英文推文、新闻摘要、GitHub Release 或原始灵感笔记，点击右上角一键派生 X / LinkedIn / Threads 专属文案..."
                />
              </div>

              {/* Target Platform Matrix (Check to publish, click card to preview/edit) */}
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <div className="field-label">
                  <span>选择分发平台与专属版本（每个平台独立字数校验与错峰时间）</span>
                  <span className="field-hint">点击卡片切换预览 · 点击勾选框启停</span>
                </div>

                <div className="target-channels">
                  {(
                    [
                      {
                        id: "x" as const,
                        label: "𝕏 Twitter",
                        time: "14:25",
                        sub: "首发短推",
                      },
                      {
                        id: "linkedin" as const,
                        label: "in LinkedIn",
                        time: "17:30",
                        sub: "AI 已扩写",
                      },
                      {
                        id: "threads" as const,
                        label: "@ Threads",
                        time: "14:40",
                        sub: "AI 口语版",
                      },
                      {
                        id: "bluesky" as const,
                        label: "B Blog",
                        time: "OFF",
                        sub: "点击启用派生",
                      },
                    ] as const
                  ).map((item) => {
                    const isChecked = selectedPlatforms[item.id];
                    const isEditing = editingPlatform === item.id;
                    const len = variantsText[item.id].length;
                    const limit = PLATFORM_LIMITS[item.id];
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        className={`target-card ${isChecked ? "checked" : ""} ${
                          isEditing ? "editing" : ""
                        }`}
                        onClick={() => {
                          setEditingPlatform(item.id);
                          if (!isChecked && item.id === "bluesky") {
                            setSelectedPlatforms((p) => ({ ...p, bluesky: true }));
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setEditingPlatform(item.id);
                          }
                        }}
                      >
                        <div className="card-meta">
                          <span
                            style={{
                              color: isChecked ? "var(--fg-primary)" : "var(--fg-muted)",
                              fontWeight: isChecked ? 700 : 500,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "4px",
                            }}
                          >
                            <span
                              role="checkbox"
                              aria-checked={isChecked}
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedPlatforms((p) => ({
                                  ...p,
                                  [item.id]: !p[item.id],
                                }));
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setSelectedPlatforms((p) => ({
                                    ...p,
                                    [item.id]: !p[item.id],
                                  }));
                                }
                              }}
                            >
                              {isChecked ? "✓" : "☐"}
                            </span>
                            <span>{item.label}</span>
                          </span>
                          {isChecked ? (
                            <span className="leaf-badge queued">
                              {item.time === "OFF" ? "18:00" : item.time}
                            </span>
                          ) : (
                            <span
                              style={{
                                fontSize: "10px",
                                color: "var(--fg-muted)",
                                flexShrink: 0,
                              }}
                            >
                              OFF
                            </span>
                          )}
                        </div>
                        <span
                          style={{
                            fontSize: "10px",
                            color: isEditing
                              ? "var(--accent-blue-bright)"
                              : isChecked
                                ? "var(--accent-green)"
                                : "var(--fg-muted)",
                          }}
                        >
                          {isEditing
                            ? `正在编辑 · ${len}/${limit}字`
                            : isChecked
                              ? `${item.sub} · ${len}/${limit}字`
                              : item.sub}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Split Editor (Left) + Platform Native Preview (Right) */}
              <div className="editor-split">
                <div className="editor-box">
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                      flex: 1,
                    }}
                  >
                    <div
                      className="card-meta"
                      style={{
                        paddingBottom: "8px",
                        borderBottom: "1px solid var(--border-subtle)",
                        flexWrap: "wrap",
                      }}
                    >
                      <span style={{ fontWeight: 600, color: "var(--accent-blue-bright)" }}>
                        {editingPlatform === "x"
                          ? "𝕏 Twitter 专属文案"
                          : editingPlatform === "linkedin"
                            ? "in LinkedIn 专属长文"
                            : editingPlatform === "threads"
                              ? "@ Threads 口语专属文案"
                              : "B Blog / Webhook 专属文案"}
                      </span>
                      <div className="mini-actions">
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={isBusy}
                          onClick={() => handleAiDerive("translate_en")}
                        >
                          ⇄ 转英文
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={isBusy}
                          onClick={() => handleAiDerive("thread_split")}
                        >
                          ≡ 拆成串推
                        </button>
                        <button
                          type="button"
                          className="mini-btn"
                          disabled={isBusy}
                          onClick={() => handleAiDerive("sharper")}
                        >
                          ✦ 更犀利
                        </button>
                      </div>
                    </div>

                    <textarea
                      className="input-raw"
                      style={{
                        flex: 1,
                        minHeight: "170px",
                        fontSize: "var(--text-base)",
                        lineHeight: 1.6,
                        resize: "vertical",
                        whiteSpace: "pre-line",
                      }}
                      value={variantsText[editingPlatform]}
                      onChange={(e) =>
                        setVariantsText((prev) => ({
                          ...prev,
                          [editingPlatform]: e.target.value,
                        }))
                      }
                      placeholder="在此编辑当前选中平台的专属文案..."
                    />
                  </div>

                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                      paddingTop: "10px",
                      borderTop: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="card-meta">
                      <span
                        style={{
                          color:
                            variantsText[editingPlatform].length >
                            PLATFORM_LIMITS[editingPlatform]
                              ? "var(--accent-red)"
                              : "var(--accent-green)",
                        }}
                      >
                        {variantsText[editingPlatform].length} / {PLATFORM_LIMITS[editingPlatform]}{" "}
                        字符
                      </span>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*,video/*"
                        style={{ display: "none" }}
                        onChange={handleMediaFileChange}
                      />
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={isBusy}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        ＋ 添加媒体附件 (全平台共享
                        {uploadedMediaKeys.length > 0 ? ` · ${uploadedMediaKeys.length}` : ""})
                      </button>
                    </div>
                    <div
                      className="input-box"
                      style={{
                        height: "32px",
                        fontSize: "var(--text-xs)",
                        fontWeight: 500,
                      }}
                    >
                      <select
                        className="input-raw"
                        value={scheduleOffsetMin}
                        onChange={(e) => setScheduleOffsetMin(Number(e.target.value))}
                      >
                        <option value={15}>
                          𝕏 排期: 今天 14:25 (早于 LinkedIn 3小时首发)
                        </option>
                        <option value={0}>立即进入下一轮 Cron 首发队列 (0m)</option>
                        <option value={60}>错峰 +60 分钟后自动分发</option>
                        <option value={180}>晚高峰 +3 小时深度阅读档期</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="preview-box">
                  <div className="card-meta">
                    <span style={{ color: "var(--fg-secondary)", fontWeight: 600 }}>
                      {editingPlatform === "x"
                        ? "𝕏 渲染预览"
                        : editingPlatform === "linkedin"
                          ? "in 渲染预览"
                          : "@ 渲染预览"}
                    </span>
                    <span style={{ color: "var(--fg-muted)" }}>Dark Mode</span>
                  </div>

                  <div className="item-card" style={{ padding: "12px", gap: "8px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <div
                        style={{
                          width: "30px",
                          height: "30px",
                          borderRadius: "999px",
                          background: "var(--accent-blue-bg)",
                          border: "1px solid var(--accent-blue-border)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontWeight: 700,
                          color: "var(--accent-blue-bright)",
                          flexShrink: 0,
                        }}
                      >
                        A
                      </div>
                      <div>
                        <div style={{ fontSize: "var(--text-xs)", fontWeight: 700 }}>Angus</div>
                        <div style={{ fontSize: "10px", color: "var(--fg-muted)" }}>
                          {xAdapter?.handle || "@angus_ai"} · 14:25
                        </div>
                      </div>
                    </div>
                    <p
                      style={{
                        fontSize: "var(--text-xs)",
                        lineHeight: 1.5,
                        whiteSpace: "pre-line",
                      }}
                    >
                      {renderHashtagPreview(
                        variantsText[editingPlatform] || "预览区将实时渲染当前平台文案与标签高亮...",
                      )}
                    </p>
                    {uploadedMediaKeys.length > 0 && (
                      <div
                        style={{
                          padding: "6px 8px",
                          borderRadius: "var(--radius-xs)",
                          background: "var(--bg-input)",
                          border: "1px solid var(--border-subtle)",
                          fontSize: "10px",
                          color: "var(--accent-green)",
                        }}
                      >
                        R2 媒体已挂载: {uploadedMediaKeys.length} 个文件
                      </div>
                    )}
                  </div>

                  <div
                    className="item-card"
                    style={{
                      background: "var(--bg-input)",
                      borderStyle: "dashed",
                      marginTop: "auto",
                    }}
                  >
                    <div className="card-meta">
                      <span style={{ color: "var(--fg-secondary)" }}>联动排期时间轴</span>
                    </div>
                    <div
                      style={{
                        fontSize: "11px",
                        color: "var(--fg-muted)",
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                      }}
                    >
                      {selectedPlatforms.x && <span>14:25 → 𝕏 Twitter (首发短推)</span>}
                      {selectedPlatforms.threads && <span>14:40 → @ Threads (同步口语帖)</span>}
                      {selectedPlatforms.linkedin && <span>17:30 → in LinkedIn (深度扩写帖)</span>}
                      {selectedPlatforms.bluesky && <span>18:00 → B Blog / Webhook (长文归档)</span>}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="drawer-footer">
              <button
                type="button"
                className="leaf-btn danger"
                style={{ padding: "0 14px" }}
                disabled={isBusy}
                onClick={handleDiscardComposer}
              >
                全部丢弃
              </button>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="leaf-btn"
                  style={{ padding: "0 16px" }}
                  disabled={isBusy}
                  onClick={() => handleSaveComposer(true)}
                >
                  仅发 𝕏 Twitter
                </button>
                <button
                  type="button"
                  className="leaf-btn primary"
                  style={{ padding: "0 18px" }}
                  disabled={isBusy}
                  onClick={() => handleSaveComposer(false)}
                >
                  确认排期 · 分发至 {checkedDrawerCount} 个平台队列
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* =====================================================================
          ADAPTER CREDENTIALS MODAL (AES-256-GCM D1 Persistence)
         ===================================================================== */}
      {editingAdapterPlatform && (
        <div
          className="backdrop"
          style={{ alignItems: "center", justifyContent: "center" }}
          onClick={() => setEditingAdapterPlatform(null)}
        >
          <form
            className="sidebar"
            style={{ width: "min(440px, 92vw)", padding: "20px", gap: "12px" }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveAdapterModal}
          >
            <div className="section-heading">
              <span>配置渠道授权 · {editingAdapterPlatform.toUpperCase()}</span>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setEditingAdapterPlatform(null)}
              >
                ESC ✕
              </button>
            </div>

            <div className="field">
              <label className="field-label">
                <span>账号 Handle / 标识</span>
              </label>
              <div className="input-box">
                <input
                  className="input-raw"
                  type="text"
                  required
                  value={adapterHandleInput}
                  onChange={(e) => setAdapterHandleInput(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label className="field-label">
                <span>每日最大发帖配额</span>
              </label>
              <div className="input-box">
                <input
                  className="input-raw"
                  type="number"
                  min={1}
                  max={500}
                  value={adapterQuotaInput}
                  onChange={(e) => setAdapterQuotaInput(Number(e.target.value))}
                />
              </div>
            </div>

            {editingAdapterPlatform === "x" ? (
              <>
                <div className="field">
                  <label className="field-label">
                    <span>1. API Key (Consumer Key)</span>
                    <span className="field-hint">OAuth 1.0a 永不过期</span>
                  </label>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="password"
                      value={xOauthApiKey}
                      onChange={(e) => setXOauthApiKey(e.target.value)}
                      placeholder="X Developer Portal → Consumer Keys → API Key"
                    />
                  </div>
                </div>

                <div className="field">
                  <label className="field-label">
                    <span>2. API Key Secret (Consumer Secret)</span>
                    <span className="field-hint">AES-256-GCM</span>
                  </label>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="password"
                      value={xOauthApiSecret}
                      onChange={(e) => setXOauthApiSecret(e.target.value)}
                      placeholder="X Developer Portal → Consumer Keys → API Secret"
                    />
                  </div>
                </div>

                <div className="field">
                  <label className="field-label">
                    <span>3. Access Token (需开启 Read and Write 权限后生成)</span>
                  </label>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="password"
                      value={xOauthAccessToken}
                      onChange={(e) => setXOauthAccessToken(e.target.value)}
                      placeholder="Authentication Tokens → Access Token"
                    />
                  </div>
                </div>

                <div className="field">
                  <label className="field-label">
                    <span>4. Access Token Secret</span>
                  </label>
                  <div className="input-box">
                    <input
                      className="input-raw"
                      type="password"
                      value={xOauthAccessSecret}
                      onChange={(e) => setXOauthAccessSecret(e.target.value)}
                      placeholder="Authentication Tokens → Access Token Secret"
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="field">
                <label className="field-label">
                  <span>OAuth 2.0 Bearer Token / Webhook URL</span>
                  <span className="field-hint">AES-256-GCM</span>
                </label>
                <div className="input-box">
                  <input
                    className="input-raw"
                    type="password"
                    value={adapterTokenInput}
                    onChange={(e) => setAdapterTokenInput(e.target.value)}
                    placeholder="粘贴真实 API Token 或 https:// Webhook 地址（留空保持原密钥）"
                  />
                </div>
              </div>
            )}

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "var(--text-xs)",
                color: "var(--fg-secondary)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={adapterEnabledInput}
                onChange={(e) => setAdapterEnabledInput(e.target.checked)}
              />
              <span>启用该渠道参与自动排期分发</span>
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
              <button
                type="button"
                className="leaf-btn"
                style={{ padding: "0 14px" }}
                onClick={() => setEditingAdapterPlatform(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className="leaf-btn primary"
                style={{ padding: "0 16px" }}
                disabled={isBusy}
              >
                加密保存凭据
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
