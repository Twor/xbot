export type UiLang = "zh" | "en";

export interface Translations {
  // Topbar
  title: string;
  subTitle: string;
  workerOnline: string;
  workerOffline: string;
  postedToday: string;
  globalPause: string;
  globalResume: string;
  newPost: string;
  aiAndCredentials: string;
  addPlatformPill: string;

  // Sidebar
  switchPlatform: string;
  enabledCount: string;
  tabX: string;
  tabLinkedin: string;
  tabThreads: string;
  tabGlobal: string;

  // Settings
  xSettingsTitle: string;
  postInterval: string;
  randomJitter: string;
  minInterval: string;
  maxInterval: string;
  crosspostRule: string;
  customRssLabel: string;
  customRssHint: string;
  customRssPlaceholder: string;
  saveXSettings: string;
  runScrapeNow: string;
  clearOldTweets: string;

  // Global AI Settings
  globalAiTitle: string;
  aiBaseUrlLabel: string;
  aiApiKeyLabel: string;
  aiApiKeyHint: string;
  aiApiKeyPlaceholder: string;
  aiModelLabel: string;
  aiModelPlaceholder: string;
  fetchModelsBtn: string;
  fetchingModels: string;
  selectModelPrompt: string;
  modelsFoundCount: string;
  minScoreLabel: string;
  minScoreHint: string;
  systemPromptLabel: string;
  saveAiSettings: string;
  triggerCron: string;
  signOut: string;

  // Multi-Platform Pipeline
  xPipelineTitle: string;
  linkedinPipelineTitle: string;
  threadsPipelineTitle: string;
  statScraped: string;
  statQueued: string;
  statPosted: string;
  colFeeds: string;
  colFeedsSub: string;
  colQueue: string;
  colQueueSub: string;
  colPosted: string;
  colPostedSub: string;

  // Actions
  multiEdit: string;
  postNow: string;
  verifyingUnknown: string;
  reviewBadge: string;
  recheckUnknown: string;

  // Composer
  composerTitleEdit: string;
  composerTitleCreate: string;
  composerSub: string;
  sourceTitleLabel: string;
  sourceUrlLabel: string;
  sourceContentLabel: string;
  aiDeriveAll: string;
  aiDeriveCurrent: string;
  aiTranslating: string;
  aiThreadSplit: string;
  aiSharper: string;
  mediaUploadLabel: string;
  scheduleDelayLabel: string;
  postNowDirectly: string;
  saveAndSchedule: string;
  discardPost: string;

  // Adapters Modal
  adapterModalTitle: string;
  adapterModalDesc: string;
  adapterHandleLabel: string;
  dailyQuotaLabel: string;
  channelEnabledLabel: string;
  saveAdapterSettings: string;
}

export const translations: Record<UiLang, Translations> = {
  zh: {
    title: "XBOT // OMNI-CHANNEL",
    subTitle: "多平台自动发布管理后台 · 白名单安全门禁",
    workerOnline: "ONLINE",
    workerOffline: "OFFLINE",
    postedToday: "今日全平台已发",
    globalPause: "⏸ 全局暂停",
    globalResume: "▶ 恢复全局",
    newPost: "＋ 新建多平台内容",
    aiAndCredentials: "⚙ AI 与渠道管理",
    addPlatformPill: "＋ 接入新平台 (小红书 / Telegram / Blog)",

    switchPlatform: "切换平台独立参数",
    enabledCount: "已启用",
    tabX: "𝕏 X",
    tabLinkedin: "in 领英",
    tabThreads: "@ 串文",
    tabGlobal: "⚙ 全局",

    xSettingsTitle: "X / TWITTER SETTINGS",
    postInterval: "发帖间隔 (分钟)",
    randomJitter: "随机抖动",
    minInterval: "最小",
    maxInterval: "最大",
    crosspostRule: "多平台联动策略",
    customRssLabel: "附加 RSS 源 (AI / 金融 / 独开)",
    customRssHint: "内置 HN+GH+6源",
    customRssPlaceholder: "可选：填入任意 RSS/Atom URL",
    saveXSettings: "保存 X 设置",
    runScrapeNow: "立即抓取并打分",
    clearOldTweets: "清理历史推文",

    globalAiTitle: "GLOBAL AI & CREDENTIALS",
    aiBaseUrlLabel: "自定义 OpenAI 兼容接口 Base URL",
    aiApiKeyLabel: "API Key",
    aiApiKeyHint: "AES-256-GCM 加密存储",
    aiApiKeyPlaceholder: "sk-...",
    aiModelLabel: "模型名称 (Model)",
    aiModelPlaceholder: "gpt-4.1-mini / deepseek-chat / claude-3-5-sonnet...",
    fetchModelsBtn: "🔍 获取可用模型列表",
    fetchingModels: "正在获取模型列表...",
    selectModelPrompt: "▼ 从接口返回的模型中选择",
    modelsFoundCount: "个模型已拉取",
    minScoreLabel: "自动放行最低分",
    minScoreHint: "低于进待审",
    systemPromptLabel: "全局中文 System Prompt (AI / 金融 / 独立开发)",
    saveAiSettings: "保存自定义 AI 设置",
    triggerCron: "触发 Worker Cron 分发",
    signOut: "退出白名单会话",

    xPipelineTitle: "X / TWITTER · 主力首发流水线",
    linkedinPipelineTitle: "LINKEDIN · 职场深度长帖同步流水线",
    threadsPipelineTitle: "THREADS / BLUESKY · 极简动态与去标签化串文流水线",
    statScraped: "素材总数",
    statQueued: "队列待发",
    statPosted: "已发布",
    colFeeds: "素材抓取",
    colFeedsSub: "一手信号库",
    colQueue: "待发队列",
    colQueueSub: "排期中",
    colPosted: "发布历史",
    colPostedSub: "已成功出库",

    multiEdit: "多平台编辑",
    postNow: "立即发",
    verifyingUnknown: "防重核验",
    reviewBadge: "待复核",
    recheckUnknown: "核验解除锁定",

    composerTitleEdit: "多平台内容编辑器 (全端一键派生)",
    composerTitleCreate: "新建多平台内容 (AI 自动多端派生)",
    composerSub: "一条统一素材 → AI 针对各平台字数限制与调性智能改写",
    sourceTitleLabel: "素材标题 / 来源标识",
    sourceUrlLabel: "原文链接 (可选)",
    sourceContentLabel: "统一内容源素材 (支持英文原稿)",
    aiDeriveAll: "✨ AI 全平台智能派生",
    aiDeriveCurrent: "✨ 仅重新派生当前平台",
    aiTranslating: "🌐 深度本土化改写",
    aiThreadSplit: "🧵 拆解为 Thread 串文",
    aiSharper: "⚡ 风格更犀利有锋芒",
    mediaUploadLabel: "媒体图片上传至 R2 (最多4张)",
    scheduleDelayLabel: "延迟排期发布 (分钟后，0为立即进队)",
    postNowDirectly: "仅发 X (立即发布)",
    saveAndSchedule: "保存多端排期",
    discardPost: "丢弃内容",

    adapterModalTitle: "渠道凭据与适配器管理",
    adapterModalDesc: "所有敏感 Token 均采用 Cloudflare Workers 原生 Web Crypto AES-256-GCM 加密存储于 D1 数据库。",
    adapterHandleLabel: "账号 Handle / 标识",
    dailyQuotaLabel: "每日最大安全配额 (防风控)",
    channelEnabledLabel: "启用此分发渠道",
    saveAdapterSettings: "保存并加密持久化",
  },
  en: {
    title: "XBOT // OMNI-CHANNEL",
    subTitle: "Omni-Channel Auto-Posting Console · Whitelist Gatekeeper",
    workerOnline: "ONLINE",
    workerOffline: "OFFLINE",
    postedToday: "Posted Today",
    globalPause: "⏸ Pause All",
    globalResume: "▶ Resume All",
    newPost: "＋ New Omni Post",
    aiAndCredentials: "⚙ AI & Channels",
    addPlatformPill: "＋ Connect New Platform (RED / TG / Blog)",

    switchPlatform: "Select Platform Config",
    enabledCount: "Active",
    tabX: "𝕏 X",
    tabLinkedin: "in LinkedIn",
    tabThreads: "@ Threads",
    tabGlobal: "⚙ Global",

    xSettingsTitle: "X / TWITTER SETTINGS",
    postInterval: "Post Interval (min)",
    randomJitter: "Random Jitter",
    minInterval: "Min",
    maxInterval: "Max",
    crosspostRule: "Cross-Post Strategy",
    customRssLabel: "Additional RSS (AI / Finance / Indie)",
    customRssHint: "HN + GH + 6 Feeds",
    customRssPlaceholder: "Optional: any valid RSS / Atom URL",
    saveXSettings: "Save X Settings",
    runScrapeNow: "Scrape & Score Now",
    clearOldTweets: "Clear Old Tweets",

    globalAiTitle: "GLOBAL AI & CREDENTIALS",
    aiBaseUrlLabel: "Custom OpenAI-Compatible Base URL",
    aiApiKeyLabel: "API Key",
    aiApiKeyHint: "AES-256-GCM Encrypted",
    aiApiKeyPlaceholder: "sk-...",
    aiModelLabel: "Model Name",
    aiModelPlaceholder: "gpt-4.1-mini / deepseek-chat / claude-3-5-sonnet...",
    fetchModelsBtn: "🔍 Fetch Models from API",
    fetchingModels: "Fetching models...",
    selectModelPrompt: "▼ Select a model from API response",
    modelsFoundCount: "models fetched",
    minScoreLabel: "Auto-Approve Min Score",
    minScoreHint: "< enters Review",
    systemPromptLabel: "Global System Prompt (AI / Finance / Indie)",
    saveAiSettings: "Save Custom AI Settings",
    triggerCron: "Trigger Worker Cron",
    signOut: "Sign Out",

    xPipelineTitle: "X / TWITTER · Flagship Lead Pipeline",
    linkedinPipelineTitle: "LINKEDIN · Long-Form Insights Pipeline",
    threadsPipelineTitle: "THREADS / BLUESKY · Conversational Micro-Post Pipeline",
    statScraped: "Scraped",
    statQueued: "Queued",
    statPosted: "Posted",
    colFeeds: "Tweets & Feeds",
    colFeedsSub: "Raw Signal Pool",
    colQueue: "Post Queue",
    colQueueSub: "Scheduled",
    colPosted: "Posted History",
    colPostedSub: "Dispatched",

    multiEdit: "Multi-Edit",
    postNow: "Post Now",
    verifyingUnknown: "Verify CAS",
    reviewBadge: "REVIEW",
    recheckUnknown: "Resolve Lock",

    composerTitleEdit: "Omni-Channel Post Composer (AI Derived)",
    composerTitleCreate: "Create Omni-Channel Post (AI Multi-Platform)",
    composerSub: "1 Master Source → AI adapts to each platform's character limit and voice",
    sourceTitleLabel: "Source Title / Handle",
    sourceUrlLabel: "Original URL (Optional)",
    sourceContentLabel: "Unified Master Content",
    aiDeriveAll: "✨ AI Derive All Platforms",
    aiDeriveCurrent: "✨ Re-derive Active Platform",
    aiTranslating: "🌐 Deep Localization",
    aiThreadSplit: "🧵 Split to Thread",
    aiSharper: "⚡ Punchier Tone",
    mediaUploadLabel: "Upload Media to R2 (Up to 4 images)",
    scheduleDelayLabel: "Delay Schedule (Minutes from now, 0 = immediately)",
    postNowDirectly: "Post X Immediately",
    saveAndSchedule: "Save & Schedule All",
    discardPost: "Discard Content",

    adapterModalTitle: "Channel Credentials & Adapter Manager",
    adapterModalDesc: "All secrets are AES-256-GCM encrypted in Cloudflare D1 using Web Crypto.",
    adapterHandleLabel: "Account Handle / ID",
    dailyQuotaLabel: "Daily Quota Limit",
    channelEnabledLabel: "Enable Channel",
    saveAdapterSettings: "Save & Encrypt",
  },
};
