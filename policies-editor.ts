import { readFile, writeFile } from "node:fs/promises";
import type { Express } from "express";
import { PolicyRulesSchema, type PolicyRule } from "./schemas";
import { log } from "./logger";
import {
  isAdminAuthed,
  adminAuthCookieHeader,
  checkAdminPassword,
  loginPage,
  escapeHtml,
} from "./admin-auth";

const POLICIES_PATH = "./config/policies.json";

export function registerPoliciesEditor(app: Express): void {
  app.get("/policies", async (req, res) => {
    if (!isAdminAuthed(req)) {
      res.type("html").send(
        loginPage({
          title: "MediGate policies",
          action: "/policies/login",
        }),
      );
      return;
    }
    const { rules, raw, parseError } = await readPolicies();
    res.type("html").send(listPage(rules, raw, parseError));
  });

  app.get("/policies/edit", async (req, res) => {
    if (!isAdminAuthed(req)) {
      res.redirect("/policies");
      return;
    }
    const { raw } = await readPolicies();
    res.type("html").send(editPage(raw));
  });

  app.post("/policies/save", async (req, res) => {
    if (!isAdminAuthed(req)) {
      res.redirect("/policies");
      return;
    }
    const submitted = (req.body as { json?: string } | undefined)?.json ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(submitted);
    } catch (err) {
      res
        .status(400)
        .type("html")
        .send(editPage(submitted, `Invalid JSON: ${(err as Error).message}`));
      return;
    }
    const validated = PolicyRulesSchema.safeParse(parsed);
    if (!validated.success) {
      const issues = validated.error.issues
        .map((i) => `  • ${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("\n");
      res
        .status(400)
        .type("html")
        .send(editPage(submitted, `Schema validation failed:\n${issues}`));
      return;
    }
    try {
      // Pretty-print with 2-space indent so the file stays human-readable.
      await writeFile(
        POLICIES_PATH,
        JSON.stringify(validated.data, null, 2) + "\n",
        "utf-8",
      );
      log.info("policies.saved", {
        path: POLICIES_PATH,
        ruleCount: validated.data.length,
      });
    } catch (err) {
      log.error("policies.save-failed", {
        path: POLICIES_PATH,
        message: (err as Error).message,
      });
      res
        .status(500)
        .type("html")
        .send(editPage(submitted, `Failed to write file: ${(err as Error).message}`));
      return;
    }
    res.redirect("/policies");
  });

  app.post("/policies/login", (req, res) => {
    const password = (req.body as { password?: string } | undefined)?.password;
    if (!checkAdminPassword(password)) {
      res
        .status(401)
        .type("html")
        .send(
          loginPage({
            title: "MediGate policies",
            action: "/policies/login",
            error: "Wrong password.",
          }),
        );
      return;
    }
    res.setHeader("Set-Cookie", adminAuthCookieHeader());
    res.redirect("/policies");
  });
}

async function readPolicies(): Promise<{
  rules: PolicyRule[];
  raw: string;
  parseError?: string;
}> {
  let raw: string;
  try {
    raw = await readFile(POLICIES_PATH, "utf-8");
  } catch (err) {
    return { rules: [], raw: "[]\n", parseError: (err as Error).message };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { rules: [], raw, parseError: `Invalid JSON: ${(err as Error).message}` };
  }
  const validated = PolicyRulesSchema.safeParse(parsed);
  if (!validated.success) {
    return {
      rules: [],
      raw,
      parseError: `Schema validation failed: ${validated.error.message}`,
    };
  }
  return { rules: validated.data, raw };
}

function decisionColor(decision: string): string {
  if (decision === "allow") return "#1e7a1e";
  if (decision === "filter") return "#a06a00";
  if (decision === "deny") return "#a01010";
  return "#444";
}

function listPage(
  rules: PolicyRule[],
  raw: string,
  parseError: string | undefined,
): string {
  void raw;
  const items = rules
    .map((r) => {
      const matchSummary = `${r.match.role} / ${r.match.purpose} / ${r.match.resourceType}`;
      const txKinds =
        r.transformations.length === 0
          ? "(none)"
          : r.transformations.map((t) => t.kind).join(", ");
      return `
<details${r.enabled ? "" : ' class="disabled"'}>
  <summary>
    <span class="rule-id">${escapeHtml(r.id)}</span>
    <span class="match">${escapeHtml(matchSummary)}</span>
    <span class="decision" style="color:${decisionColor(r.decision)}">${escapeHtml(r.decision)}</span>
    <span class="tx">${escapeHtml(txKinds)}</span>
    <span class="enabled">${r.enabled ? "enabled" : "DISABLED"}</span>
  </summary>
  <p class="desc">${escapeHtml(r.description)}</p>
  <p class="reason"><strong>Reason:</strong> ${escapeHtml(r.reason)}</p>
  <pre>${escapeHtml(JSON.stringify(r, null, 2))}</pre>
</details>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>MediGate policies (${rules.length})</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 1100px; margin: 1.5rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; margin: 0; }
  h1 .count { color: #888; font-weight: normal; font-size: 1rem; }
  .header { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 1rem; }
  .header-actions a, .header-actions button { color: white; background: #0044aa; text-decoration: none; padding: 0.45rem 0.9rem; border-radius: 4px; border: 0; font-size: 0.9rem; cursor: pointer; }
  .header-actions a:hover, .header-actions button:hover { background: #003388; }
  .nav { color: #888; font-size: 0.9rem; }
  .nav a { color: #0044aa; text-decoration: none; margin-left: 1rem; }
  details { border: 1px solid #ddd; border-radius: 4px; margin: 0.4rem 0; padding: 0.5rem 0.75rem; }
  details[open] { background: #fafafa; }
  details.disabled summary .rule-id { text-decoration: line-through; color: #888; }
  summary { cursor: pointer; display: grid; grid-template-columns: 240px 280px 90px 1fr 90px; gap: 0.5rem; align-items: center; font-size: 0.9rem; }
  summary > span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rule-id { font-weight: 600; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .match { color: #555; }
  .decision { font-weight: 600; text-transform: uppercase; font-size: 0.8rem; }
  .tx { color: #555; font-size: 0.85rem; }
  .enabled { color: #888; font-size: 0.75rem; text-align: right; text-transform: uppercase; letter-spacing: 0.04em; }
  .desc { margin: 0.5rem 0 0.25rem; color: #333; }
  .reason { margin: 0 0 0.5rem; color: #555; font-size: 0.9rem; }
  pre { background: #f4f4f4; padding: 0.75rem; border-radius: 4px; overflow-x: auto; font-size: 0.85rem; margin-top: 0.5rem; }
  .err { background: #ffe8e8; border: 1px solid #c00; color: #800; padding: 0.75rem; border-radius: 4px; margin-bottom: 1rem; white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
  .empty { color: #888; padding: 2rem; text-align: center; border: 1px dashed #ccc; border-radius: 4px; }
</style>
</head><body>
<div class="header">
  <h1>Policies <span class="count">(${rules.length} rule${rules.length === 1 ? "" : "s"})</span></h1>
  <div class="header-actions"><a href="/policies/edit">Edit</a></div>
</div>
${parseError ? `<pre class="err">${escapeHtml(parseError)}</pre>` : ""}
${rules.length === 0 && !parseError ? `<p class="empty">No policies. Click <a href="/policies/edit">Edit</a> to add some.</p>` : items}
<p class="nav">Signed in as admin &middot; <a href="/audit">Audit log</a></p>
</body></html>`;
}

function editPage(raw: string, error?: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>MediGate policies — edit</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; max-width: 1100px; margin: 1.5rem auto; padding: 0 1rem; color: #222; }
  h1 { font-size: 1.4rem; margin: 0 0 1rem; }
  form { display: flex; flex-direction: column; gap: 0.75rem; }
  textarea { width: 100%; min-height: 70vh; padding: 0.75rem; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; border: 1px solid #bbb; border-radius: 4px; box-sizing: border-box; }
  .actions { display: flex; gap: 0.5rem; align-items: center; }
  button { padding: 0.55rem 1.2rem; font-size: 0.95rem; cursor: pointer; border: 0; border-radius: 4px; background: #0044aa; color: white; }
  button:hover { background: #003388; }
  a.cancel { padding: 0.55rem 1.2rem; font-size: 0.95rem; color: #555; text-decoration: none; }
  .err { background: #ffe8e8; border: 1px solid #c00; color: #800; padding: 0.75rem; border-radius: 4px; white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.85rem; }
  .hint { color: #888; font-size: 0.85rem; margin-top: 0; }
</style>
</head><body>
<h1>Edit policies</h1>
<p class="hint">Validated against <code>PolicyRulesSchema</code> (see <code>schemas.ts</code>) on save. The file at <code>config/policies.json</code> is rewritten on success and the change is picked up on the next MCP request — no restart needed.</p>
${error ? `<pre class="err">${escapeHtml(error)}</pre>` : ""}
<form method="post" action="/policies/save">
  <textarea name="json" spellcheck="false">${escapeHtml(raw)}</textarea>
  <div class="actions">
    <button type="submit">Save</button>
    <a class="cancel" href="/policies">Cancel</a>
  </div>
</form>
</body></html>`;
}
