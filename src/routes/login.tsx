import { createFileRoute } from "@tanstack/react-router";
import * as React from "react";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/login")({
  component: LoginPage,
});

export function LoginPage(): React.JSX.Element {
  const [email, setEmail] = React.useState("");
  const [password, setpassword] = React.useState("");
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setLoading(true);

    try {
      const res = await authClient.signIn.email({
        email: email.trim(),
        password,
        fetchOptions: {
          onSuccess: () => {
            window.location.href = "/";
          },
          onError: (ctx) => {
            if (ctx.error.status === 403) {
              setErrorMsg("拒绝访问：该邮箱未在管理员白名单中。");
            } else if (ctx.error.status === 401) {
              setErrorMsg("密码错误，请检查管理员凭据。");
            } else {
              setErrorMsg(ctx.error.message || "登录失败，请稍后重试。");
            }
          },
        },
      });

      if (res?.error) {
        if (res.error.status === 403) {
          setErrorMsg("拒绝访问：该邮箱未在管理员白名单中。");
        } else if (res.error.status === 401) {
          setErrorMsg("密码错误，请检查管理员凭据。");
        } else {
          setErrorMsg(res.error.message || "登录失败");
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "发生意外错误");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg-canvas)",
        padding: "16px",
      }}
    >
      <div
        className="sidebar"
        style={{
          width: "100%",
          maxWidth: "420px",
          padding: "24px",
          gap: "16px",
          boxShadow: "0 20px 40px rgba(0,0,0,0.6)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", paddingBottom: "8px", borderBottom: "1px solid var(--border-subtle)" }}>
          <span className="brand-mark">𝕏</span>
          <div>
            <div style={{ fontWeight: 700, fontSize: "var(--text-md)", letterSpacing: "0.04em" }}>
              XBOT // OMNI-CHANNEL
            </div>
            <div style={{ fontSize: "var(--text-xs)", color: "var(--fg-muted)" }}>
              多平台自动发布管理后台 · 白名单安全门禁
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {errorMsg && (
            <div
              style={{
                padding: "8px 12px",
                borderRadius: "var(--radius-sm)",
                background: "var(--accent-red-bg)",
                border: "1px solid var(--accent-red-border)",
                color: "var(--accent-red)",
                fontSize: "var(--text-xs)",
              }}
            >
              {errorMsg}
            </div>
          )}

          <div className="field">
            <label className="field-label" htmlFor="email-input">
              <span>管理员邮箱 (Allowlist)</span>
            </label>
            <div className="input-box">
              <input
                id="email-input"
                className="input-raw"
                type="email"
                required
                autoComplete="email"
                placeholder="admin@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="password-input">
              <span>管理员密码</span>
            </label>
            <div className="input-box">
              <input
                id="password-input"
                className="input-raw"
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setpassword(e.target.value)}
              />
            </div>
          </div>

          <div style={{ fontSize: "11px", color: "var(--fg-muted)", lineHeight: 1.4, marginTop: "2px" }}>
            仅允许在 <code style={{ color: "var(--accent-blue-bright)" }}>.dev.vars</code> 配置的白名单邮箱与密码登录。公共注册接口已严格熔断。
          </div>

          <button
            type="submit"
            className="leaf-btn primary"
            style={{ width: "100%", marginTop: "6px" }}
            disabled={loading}
          >
            {loading ? "正在验证白名单..." : "登 录 控 制 台 →"}
          </button>
        </form>
      </div>
    </div>
  );
}
