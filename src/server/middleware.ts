import { createMiddleware } from "@tanstack/react-start";
import { getRequest, setResponseHeaders } from "@tanstack/react-start/server";
import { getAdminSession } from "./auth";

export const adminAuthMiddleware = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const request = getRequest();
    const session = await getAdminSession(request);
    if (!session) {
      throw new Error("UNAUTHORIZED");
    }
    setResponseHeaders(
      new Headers({
        "Cache-Control": "no-store",
        Vary: "Cookie, Authorization",
      }),
    );
    return next({
      context: {
        session,
      },
    });
  },
);
