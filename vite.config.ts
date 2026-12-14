import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

try {
  process.loadEnvFile?.(".env");
} catch {}

const isVitest = process.env.VITEST === "true";

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  plugins: isVitest
    ? [viteReact()]
    : [
        cloudflare({ viteEnvironment: { name: "ssr" } }),
        tailwindcss(),
        tanstackStart({
          srcDirectory: "src",
        }),
        viteReact(),
      ],
});
