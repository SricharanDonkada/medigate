import express from "express";
import { readFile } from "node:fs/promises";
import type { Express } from "express";
import type { AuditRecord } from "./schemas";
import { log } from "./logger";
import {
  isAdminAuthed,
  adminAuthCookieHeader,
  checkAdminPassword,
  loginPage,
  escapeHtml,
} from "./admin-auth";

const AUDIT_PATH = "./logs/audit.jsonl";

export function registerAuditViewer(app: Express): void {
  // Only attaches when content-type is application/x-www-form-urlencoded;
  // the MCP route stays JSON-only.
  app.use(express.urlencoded({ extended: false }));

  app.get("/audit", async (req, res) => {
    if (!isAdminAuthed(req)) {
      res
        .type("html")
        .send(loginPage({ title: "MediGate audit", action: "/audit/login" }));
      return;
    }
    const records = await readAuditRecords();
    res.type("html").send(listPage(records));
  });

  app.post("/audit/login", (req, res) => {
    const password = (req.body as { password?: string } | undefined)?.password;
    if (!checkAdminPassword(password)) {
      res
        .status(401)
        .type("html")
        .send(
          loginPage({
            title: "MediGate audit",
            action: "/audit/login",
            error: "Wrong password.",
          }),
        );
      return;
    }
    res.setHeader("Set-Cookie", adminAuthCookieHeader());
    res.redirect("/audit");
  });
}

async function readAuditRecords(): Promise<AuditRecord[]> {
  let raw: string;
  try {
    raw = await readFile(AUDIT_PATH, "utf-8");
  } catch (err) {
    log.warn("audit-viewer.read-failed", {
      path: AUDIT_PATH,
      message: (err as Error).message,
    });
    return [];
  }
  const records: AuditRecord[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as AuditRecord);
    } catch {
      // skip malformed lines
    }
  }
  records.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return records;
}

function listPage(records: AuditRecord[]): string {
  const outcomeColor: Record<string, string> = {
    allow: "#1e7a1e",
    filter: "#a06a00",
    deny: "#a01010",
    "not-found": "#666",
    error: "#a01010",
  };
  const items = records
    .map((r) => {
      const color = outcomeColor[r.outcome] ?? "#444";
      return `
<details>
  <summary>
    <span class="ts">${escapeHtml(r.timestamp)}</span>
    <span class="tool">${escapeHtml(r.toolName)}</span>
    <span class="role">${escapeHtml(r.role)} / ${escapeHtml(r.purpose)}</span>
    <span class="patient">${escapeHtml(r.patientId)}</span>
    <span class="outcome" style="color:${color}">${escapeHtml(r.outcome)}</span>
  </summary>
  <pre>${escapeHtml(JSON.stringify(r, null, 2))}</pre>
</details>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>MediGate audit (${records.length})</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 1100px; margin: 1.5rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; margin: 0; }
  h1 .count { color: #888; font-weight: normal; font-size: 1rem; }
  .header { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 1rem; }
  .nav a { color: #0044aa; text-decoration: none; margin-left: 1rem; }
  details { border: 1px solid #ddd; border-radius: 4px; margin: 0.4rem 0; padding: 0.5rem 0.75rem; }
  details[open] { background: #fafafa; }
  summary { cursor: pointer; display: grid; grid-template-columns: 220px 220px 200px 1fr 90px; gap: 0.5rem; align-items: center; font-size: 0.9rem; }
  summary > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ts { color: #666; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
  .tool { font-weight: 600; }
  .role { color: #555; }
  .patient { color: #555; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
  .outcome { font-weight: 600; text-transform: uppercase; font-size: 0.8rem; text-align: right; }
  pre { background: #f4f4f4; padding: 0.75rem; border-radius: 4px; overflow-x: auto; font-size: 0.85rem; margin-top: 0.5rem; }
  .empty { color: #888; padding: 2rem; text-align: center; border: 1px dashed #ccc; border-radius: 4px; }
</style>
</head><body>
<div class="header">
  <h1>Audit log <span class="count">(${records.length} record${records.length === 1 ? "" : "s"}, newest first)</span></h1>
  <div class="nav"><a href="/policies">Policies</a></div>
</div>
${records.length === 0 ? `<p class="empty">No audit records yet. Make some calls against <code>/mcp</code>.</p>` : items}
</body></html>`;
}
