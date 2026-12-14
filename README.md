# XBot — 多平台自动发布管理后台

> 基于 Cloudflare Workers 的边缘原生社交发布控制台：定时抓取素材 → AI 打分与改写 → 一源多端派生 → 多平台自动分发。

一条素材进来，AI 负责判断值不值得发、按各平台的字数与调性改写，CAS 原子锁保证并发下不重复发推，后台看板实时展示整条流水线。

[![XBOT 30 秒介绍片](docs/media/xbot-intro.mp4)](docs/media/xbot-intro.mp4)

> ▶ [观看 30 秒介绍片](docs/media/xbot-intro.mp4) · 1920×1080 · H.264 · 无音轨

---

## 目录

- [核心特性](#核心特性)
- [技术栈](#技术栈)
- [系统架构](#系统架构)
- [目录结构](#目录结构)
- [快速开始](#快速开始)
- [环境变量](#环境变量)
- [常用命令](#常用命令)
- [查看设计图](#查看设计图)
- [使用指南](#使用指南)
- [数据模型与状态机](#数据模型与状态机)
- [部署](#部署)

---

## 核心特性

| 能力 | 说明 |
| --- | --- |
| 定时抓取 | 内置 6 个免费 RSS 源（OpenAI / HuggingFace / Yahoo Finance / TechCrunch / Lobsters / Simon Willison），支持自定义源；按 `AI / FINANCE / INDIE` 三个领域自动分类 |
| AI 打分与派生 | 接入任意 OpenAI 兼容接口，Zod Schema 强制输出结构；输出异常自动修复（`<think>` 剥离、引号补全、缺失括号补齐），失败时回退本地启发式改写 |
| 一源多端 | 按 `PLATFORM_LIMITS`（X 280 / LinkedIn 3000 / Bluesky 300 / Threads 500）自动裁剪与派生文案，支持交叉发布规则（如「高于 80 分自动派生至 LinkedIn」） |
| 并发安全 | 分发任务用 `UPDATE ... RETURNING` 做 CAS 原子认领，`attempts` 由数据库原子递增，多实例并发下不会重复发布 |
| 多平台授权 | X 支持 OAuth 1.0a（RFC 5849 签名）与 OAuth 2.0 三段式（PKCE S256）；LinkedIn / Threads 走 OAuth 2.0；凭据用 Web Crypto AES-GCM 加密后入库 |
| 安全门禁 | Better Auth + 管理员邮箱白名单，公开注册接口熔断；全部数据按 `user_id` 隔离 |
| 中英双语 | 全局 `ZH / EN` 切换，AI 侧写中文简报、保持行业术语 |
| 观测 | `cloudflare.config.ts` 已开启 Cloudflare Workers Observability，可在 Cloudflare 控制台查看请求与日志 |

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 框架 / 运行时 | TanStack Start 1.170 + Vite-Plus 1.10，`workerd` SSR，Cron Triggers |
| 边缘平台 | Cloudflare Workers · D1（SQLite）· R2（素材） |
| 数据层 | Drizzle ORM + Drizzle Kit，SQLite CAS 原子锁 |
| 认证 | Better Auth 1.7（Drizzle 适配器），邮箱白名单 + 常量时间比较 |
| 加密 | Web Crypto AES-GCM（`TOKEN_ENCRYPTION_KEY`） |
| AI | Vercel AI SDK 7 + `@ai-sdk/openai-compatible`（自定义 baseURL），Zod Schema 校验 |
| 前端 | React 19 · TanStack Router · Shadcn UI（Base UI）· Tailwind v4 |
| 测试 | Vitest 5（`vp test --run`） |
| 设计 | Leaf 设计画布（`.leaf`）+ 位图快照（PNG） |

---

## 系统架构

```mermaid
flowchart TD
    subgraph S["素材来源"]
        RSS["免费 RSS 源<br/>OpenAI · HF · Yahoo Finance<br/>TechCrunch · Lobsters · Simon Willison"]
        CUSTOM["自定义 RSS 源"]
    end

    subgraph W["Cloudflare Worker (workerd)"]
        CRON["Cron Trigger<br/>*/15 * * * *"]
        SCRAPE["抓取 + 领域分类<br/>AI / FINANCE / INDIE"]
        SCORE["AI 打分 0-100<br/>结构化输出 (Zod)"]
        DERIVE["多端文案派生<br/>按平台字数与调性裁剪"]
        QUEUE["写入队列<br/>posts + platform_tasks"]
        CAS["CAS 原子认领<br/>UPDATE ... RETURNING"]
        ADAPTER["平台适配器<br/>OAuth 1.0a / OAuth 2.0 / Webhook"]
        RECEIPT["回执落库<br/>published / failed / unknown"]
        CRON --> SCRAPE --> SCORE --> DERIVE --> QUEUE --> CAS --> ADAPTER --> RECEIPT
    end

    subgraph C["管理控制台 (TanStack Start SSR)"]
        UI["Pipeline 看板<br/>待审 · 队列 · 已发布"]
        SIDE["侧栏配置<br/>AI · 渠道授权 · 排期"]
        FN["Server Functions<br/>console.functions.ts"]
        UI --> FN
        SIDE --> FN
    end

    subgraph D["存储"]
        D1[("D1<br/>users · posts<br/>platform_tasks · ai_settings")]
        R2[("R2<br/>媒体素材")]
    end

    OUT["X · LinkedIn · Threads · Bluesky<br/>Webhook / n8n"]

    S --> SCRAPE
    QUEUE --> D1
    RECEIPT --> D1
    ADAPTER --> OUT
    FN --> D1
    FN --> R2
```

关键路径说明：

- **调度**：Worker 的 `scheduled` 钩子调用 `runScheduledPipeline`，也可在控制台手动触发。
- **认领**：`claimPlatformTaskCAS` 用单条 `UPDATE ... RETURNING` 把任务从 `pending` 改写为 `publishing`，只有命中的那一行返回结果，天然互斥。
- **兜底**：发布结果不确定时置为 `unknown`，控制台提供人工核验与重试入口，不会盲目重发。
- **本地开发**：Worker 在本地以 `workerd` 运行，数据库通过 Cloudflare D1 的 REST API 直连远端库（需 `.env` 中的 token），与线上同一份数据。

---

## 目录结构

```text
├── cloudflare.config.ts   # Worker、D1 / R2 绑定、Secrets、Cron 配置
├── drizzle/               # D1 迁移文件（由 drizzle-kit 生成）
├── designs/               # Leaf 设计画布 (.leaf) 与 PNG 快照
├── src/
│   ├── components/ui/     # Shadcn UI 基础组件（Base UI + Tailwind v4）
│   ├── lib/               # 平台字数限制、i18n、交叉发布规则、Auth 客户端
│   ├── routes/            # 控制台 `/`、登录 `/login`、Auth 与各平台 OAuth 回调
│   ├── server/            # 抓取、AI 流水线、CAS 调度、OAuth、D1 schema
│   └── __tests__/         # Vitest 单元与回归测试
└── .dev.vars.example      # Worker 运行时密钥模板
```

---

## 快速开始

**前置条件**：Node.js 20+、一个 Cloudflare 账号、D1 数据库（`xbot_db`）与 R2 桶（`xbot-media`）。

```bash
# 1. 安装依赖
npm install

# 2. 准备环境变量
cp .env.example .env            # 填 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_D1_DATABASE_ID
cp .dev.vars.example .dev.vars  # 填 ADMIN_EMAIL / ADMIN_PASSWORD / BETTER_AUTH_SECRET / TOKEN_ENCRYPTION_KEY

# 3. 把迁移应用到远端 D1
npm run db:migrate:remote

# 4. 启动开发服务器
npm run dev        # http://localhost:5173
```

打开 `http://localhost:5173` 会跳转到登录页，用 `.dev.vars` 中的管理员邮箱与密码登录。

> `.env` 与 `.dev.vars` 均已被 `.gitignore` 排除，切勿提交。

---

## 环境变量

**`.env`（本地工具与 CLI 使用，不进 Worker 运行时）**

| 变量 | 用途 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | `cf` CLI 与本地 D1 REST 驱动访问 Cloudflare API |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID |
| `CLOUDFLARE_D1_DATABASE_ID` | D1 数据库 UUID（`cf d1 list` 可查），数据库名固定为 `xbot_db` |

**`.dev.vars`（Worker 运行时密钥）**

| 变量 | 用途 |
| --- | --- |
| `ADMIN_EMAIL` | 管理员白名单邮箱，可用逗号分隔多个，第一个为主账号 |
| `ADMIN_PASSWORD` | 管理员密码 |
| `BETTER_AUTH_SECRET` | Better Auth 会话签名密钥 |
| `TOKEN_ENCRYPTION_KEY` | 平台 Token 的 AES-GCM 加密密钥 |
| `BETTER_AUTH_URL` | 站点地址，默认 `http://localhost:5173` |
| `AI_BASE_URL` / `AI_MODEL` / `AI_API_KEY` | 自定义 AI 接口的地址、模型与密钥 |

---

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 启动开发服务器（`workerd`，直连远端 D1） |
| `npm run build` | 构建生产 Worker 产物 |
| `npm run preview` | 本地预览生产构建 |
| `npm run check` | 代码检查 |
| `npm run typecheck` | 生成 Cloudflare 类型并执行 `tsc --noEmit` |
| `npm test` | 运行 Vitest 测试 |
| `npm run deploy` | 构建并部署到 Cloudflare Workers |
| `npm run db:generate` | 依据 Drizzle Schema 生成迁移文件 |
| `npm run db:migrate:local` | 应用迁移到本地 D1 |
| `npm run db:migrate:remote` | 应用迁移到远端 D1 |
| `npm run cf:whoami` | 检查当前 Cloudflare 凭据 |
| `npm run cf:types` | 重新生成 `worker-configuration.d.ts` |

---

## 查看设计图

设计稿为 Leaf 设计画布（HTML/CSS），可直接在画布上选层、留言给 agent：

```bash
leaf design designs/xbot-console.leaf          # 打开设计画布
leaf design check designs/xbot-console.leaf     # 校验并列出画板
leaf design tree  designs/xbot-console.leaf     # 输出图层树
leaf design comments designs/xbot-console.leaf  # 打印已保存的评论
```

画布包含三个画板，与控制台一一对应：

| 画板 | 内容 | 尺寸 |
| --- | --- | --- |
| `multi-platform-console` | 多平台自动发布总控台（X 主力 + 横向流水线） | 1480×980 |
| `multi-platform-composer` | 多平台内容编辑器（一条素材 → AI 按各平台派生） | 1480×980 |
| `multi-platform-adapters` | 渠道授权与插件化适配器 | 1480×760 |

同目录的 PNG 是位图快照，可用 `leaf open designs/xbot-console-multi-platform-console.png` 翻看。

想直接在终端里看跑起来的控制台：

```bash
leaf browser http://localhost:5173        # Terminal Browser
leaf browser --webkit http://localhost:5173  # macOS 内置 WebKit（可选中元素向 agent 提问）
```

---

## 使用指南

**1. 配置 AI 接口** —— 侧栏 `GLOBAL AI & CREDENTIALS` 填入 base URL、API Key，点击「🔍 获取可用模型列表」从 `/models` 拉取并选择模型。

**2. 授权平台账号** —— 侧栏 `XBOT // CHANNEL ADAPTERS`：X 可用 OAuth 1.0a（填 Consumer Key / Secret）或 OAuth 2.0 三段式授权；LinkedIn / Threads 走 OAuth 2.0 回调，授权后 Token 加密入库。

**3. 抓取与派生** —— 点击「立即抓取并打分」（Scrape & Score Now）手动跑一次抓取，素材经 AI 打分后达到阈值（`min_auto_approve_score`，列默认 82 分）即自动进入发布队列并按 15–30 分钟抖动排期，低于阈值则留在待审区等人工处理。

**4. 交叉发布规则** —— 在 AI 设置里配置规则文本，例如 `高于80分自动改写派生至 LinkedIn` 或 `仅发送至X`，解析逻辑见 `src/lib/crosspost-rule.ts`。

**5. 发布与核验** —— 队列中的任务可单独发布；状态为 `unknown` 的任务需要在控制台人工核验后再决定重试，避免网络抖动导致重推。

**6. 排期与语言** —— 可设置暂停开关、单条发布间隔（默认 15–30 分钟）、Cron 排期，以及控制台中英文切换。

---

## 数据模型与状态机

核心表（全部按 `user_id` 隔离）：

| 表 | 用途 |
| --- | --- |
| `user` / `session` / `account` / `verification` | Better Auth 标准表 |
| `posts` | 素材母表：标题、原文、评分、状态、计划发布时间 |
| `platform_tasks` | 多平台子任务：目标平台、文案、状态、尝试次数、平台回执 |
| `platform_adapters` | 各平台的授权凭据（加密）与开关 |
| `ai_settings` | 每个用户的 AI 配置、评分阈值、排期、交叉发布规则 |

```mermaid
stateDiagram-v2
    [*] --> draft: 抓取入库
    draft --> approved: 评分达标 / 人工审核
    draft --> [*]: 丢弃（删除记录）
    approved --> scheduled: 命中交叉发布规则
    approved --> publishing: 立即发布
    scheduled --> publishing
    publishing --> published: 全部平台成功
    publishing --> partial_failed: 部分平台失败
    publishing --> unknown: 回执不确定
    unknown --> publishing: 人工核验后重试
    published --> [*]
```

上图把素材（`posts`）与分发任务（`platform_tasks`）的状态合并展示：`posts` 使用 `draft / approved / scheduled / publishing / published / partial_failed`，`platform_tasks` 额外有 `pending / queued / failed / unknown`；丢弃素材是直接删除记录，没有单独的终态。

---

## 部署

```bash
npm run deploy
```

部署前请确认：

1. 生产环境的 D1 / R2 绑定已在 `cloudflare.config.ts` 中配置；
2. `ADMIN_EMAIL`、`ADMIN_PASSWORD`、`BETTER_AUTH_SECRET`、`TOKEN_ENCRYPTION_KEY` 已通过 `cf workers secret put` 写入 Worker（本地 `.dev.vars` 只对 `vp dev` 生效）；
3. 远端 D1 已应用最新迁移：`npm run db:migrate:remote`。
