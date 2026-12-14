import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envFile = new URL("../.env", import.meta.url);
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
if (!databaseId) {
  console.error(
    "CLOUDFLARE_D1_DATABASE_ID is not set. Copy .env.example to .env and set it to your D1 database UUID (cf d1 list).",
  );
  process.exit(1);
}

const isLocal = process.argv.includes("--local");
const args = [
  "d1",
  "migrations",
  "apply",
  databaseId,
  "--dir",
  "./drizzle",
  ...(isLocal ? ["--local"] : []),
];

const cf = fileURLToPath(new URL("../node_modules/.bin/cf", import.meta.url));
const child = spawn(cf, args, { stdio: "inherit", env: process.env });
child.on("exit", (code) => process.exit(code ?? 0));
