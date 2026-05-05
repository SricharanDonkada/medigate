import type { Request } from "express";
import { log } from "./logger";

const DEFAULT_ADMIN_PASSWORD = "admin";
export const ADMIN_PASSWORD = process.env["ADMIN_PASSWORD"] ?? DEFAULT_ADMIN_PASSWORD;
if (ADMIN_PASSWORD === DEFAULT_ADMIN_PASSWORD) {
  log.warn("admin-auth.default-password", {
    message:
      "ADMIN_PASSWORD not set; /audit and /policies are using the demo default. Do not deploy this way.",
  });
}
const AUTH_COOKIE = "mg_admin";
const AUTH_VALUE = "ok";

export function isAdminAuthed(req: Request): boolean {
  const header = req.headers.cookie;
  if (!header) return false;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === AUTH_COOKIE && v.join("=") === AUTH_VALUE) return true;
  }
  return false;
}

export function adminAuthCookieHeader(): string {
  return `${AUTH_COOKIE}=${AUTH_VALUE}; HttpOnly; Path=/; SameSite=Lax`;
}

export function checkAdminPassword(value: unknown): boolean {
  return typeof value === "string" && value === ADMIN_PASSWORD;
}

export function escapeHtml(s: unknown): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function loginPage(opts: {
  title: string;
  action: string;
  error?: string;
}): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${escapeHtml(opts.title)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 380px; margin: 5rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; margin-bottom: 1rem; }
  form { display: flex; flex-direction: column; gap: 0.75rem; }
  input { padding: 0.55rem; font-size: 1rem; border: 1px solid #bbb; border-radius: 4px; }
  button { padding: 0.55rem; font-size: 1rem; cursor: pointer; border: 0; border-radius: 4px; background: #0044aa; color: white; }
  button:hover { background: #003388; }
  .err { color: #c00; font-size: 0.9rem; margin-bottom: 0.5rem; }
  .hint { color: #888; font-size: 0.8rem; margin-top: 1rem; }
  .nav { font-size: 0.85rem; color: #888; margin-top: 1.5rem; }
  .nav a { color: #0044aa; text-decoration: none; }
</style>
</head><body>
<h1>${escapeHtml(opts.title)}</h1>
${opts.error ? `<p class="err">${escapeHtml(opts.error)}</p>` : ""}
<form method="post" action="${escapeHtml(opts.action)}">
  <input type="password" name="password" placeholder="Password" autofocus required>
  <button type="submit">Sign in</button>
</form>
<p class="hint">Prototype demo. Password is hardcoded in <code>admin-auth.ts</code>.</p>
<p class="nav"><a href="/audit">Audit log</a> &middot; <a href="/policies">Policies</a></p>
</body></html>`;
}
