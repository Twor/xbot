import handler from "@tanstack/react-start/server-entry";
import { runScheduledPipeline } from "./server/pipeline";

export default {
  async fetch(request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
    return handler.fetch(request);
  },
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(runScheduledPipeline(env, controller.cron));
  },
} satisfies ExportedHandler<Env>;
