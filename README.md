# XBot — Omni-Channel Auto-Posting Console

Edge-native multi-platform social publishing & AI curation console built on Cloudflare Workers.

## Stack

- **Framework**: TanStack Start + Vite-Plus (`workerd` SSR & Cron Triggers)
- **Database & Storage**: Cloudflare D1 (Drizzle ORM + SQL CAS atomic locks) & R2
- **Auth & Security**: Better Auth (strict admin email/password allowlist) + Web Crypto AES-GCM credential encryption
- **AI Pipeline**: Vercel AI SDK (`@ai-sdk/openai-compatible`) + resilient JSON schema parser
- **Channels**: X / Twitter (RFC 5849 OAuth 1.0a + media upload), LinkedIn, Threads, Bluesky / Webhook

## Directory Structure

```text
├── cloudflare.config.ts   # Cloudflare Worker, D1, R2, Secrets & Cron config
├── drizzle/               # D1 SQLite schema migrations
├── designs/               # Leaf UI design canvas (.leaf) & reference exports
└── src/
    ├── components/ui/     # Shadcn UI (Base UI + Tailwind v4) primitives
    ├── lib/               # Platform limits, i18n (ZH/EN), Better Auth client
    ├── routes/            # Console UI (`/`), Admin Login (`/login`), Auth API
    ├── server/            # Scraper, AI SDK pipeline, CAS dispatcher, OAuth 1.0a, D1 schema
    └── __tests__/         # Vitest unit & regression tests
```

## Quick Start

```bash
cp .env.example .env             # Fill CLOUDFLARE_API_TOKEN (for remote D1 & deployments)
cp .dev.vars.example .dev.vars   # Fill ADMIN_EMAIL, ADMIN_PASSWORD, BETTER_AUTH_SECRET, TOKEN_ENCRYPTION_KEY
npm install
npm run db:migrate:remote        # Applies Drizzle migrations to Cloudflare D1 (xbot_db)
npm run dev                      # http://localhost:5173 (local dev talks to Cloudflare D1 over its REST API)
```

## Verification & Deploy

```bash
npm run typecheck
npm test
npm run deploy
```
