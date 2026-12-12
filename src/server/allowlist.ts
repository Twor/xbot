const encoder = new TextEncoder();

export interface AllowlistConfig {
  adminEmail: string;
  adminPassword: string;
}

export type AllowlistResult =
  | { allowed: true; email: string }
  | { allowed: false; status: 401 | 403 | 500; message: string };

async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i]! ^ bytesB[i]!;
  }
  return diff === 0;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function verifyAdminAllowlist(
  input: { email: string; password: string },
  config: AllowlistConfig,
): Promise<AllowlistResult> {
  const configuredEmail = normalizeEmail(config.adminEmail ?? "");
  const configuredPassword = config.adminPassword ?? "";

  if (!configuredEmail || !configuredPassword) {
    return {
      allowed: false,
      status: 500,
      message: "服务端尚未配置 ADMIN_EMAIL 或 ADMIN_PASSWORD",
    };
  }

  const candidateEmail = normalizeEmail(input.email ?? "");
  const [emailMatches, passwordMatches] = await Promise.all([
    timingSafeStringEqual(candidateEmail, configuredEmail),
    timingSafeStringEqual(input.password ?? "", configuredPassword),
  ]);

  if (!emailMatches) {
    return {
      allowed: false,
      status: 403,
      message: "该邮箱不在管理员白名单中，拒绝访问",
    };
  }

  if (!passwordMatches) {
    return {
      allowed: false,
      status: 401,
      message: "管理员邮箱或密码错误",
    };
  }

  return { allowed: true, email: configuredEmail };
}
