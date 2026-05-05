import { describe, it, before, after } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import type { Server } from "node:http";
import { startFhirStub } from "./test-fixtures/fhir-stub";

// Boot the real Express app on a random port.
// We can't import `index.ts` directly because it calls app.listen at module
// top-level. Instead we replicate the wiring inline against a fresh Express
// app so we can choose the port.

describe("MediGate end-to-end smoke", () => {
  let fhir: Awaited<ReturnType<typeof startFhirStub>>;
  let mcpUrl: string;
  let httpServer: Server;

  before(async () => {
    mkdirSync("./logs", { recursive: true });
    fhir = await startFhirStub();

    const { default: express } = await import("express");
    const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp");
    const { StreamableHTTPServerTransport } =
      await import("@modelcontextprotocol/sdk/server/streamableHttp");
    const tools = await import("./tools");
    const { default: cors } = await import("cors");

    const app = express();
    app.use(cors());
    app.use(express.json());
    app.post("/mcp", async (req, res) => {
      try {
        const server = new McpServer(
          { name: "Test", version: "0.0.0" },
          { capabilities: {} },
        );
        for (const t of Object.values(tools)) {
          (t as { registerTool: (s: unknown, r: unknown) => void }).registerTool(
            server,
            req,
          );
        }
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on("close", () => {
          transport.close();
          server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch {
        if (!res.headersSent) res.status(500).end();
      }
    });

    await new Promise<void>((r) => {
      httpServer = app.listen(0, "127.0.0.1", () => r());
    });
    const port = (httpServer.address() as { port: number }).port;
    mcpUrl = `http://127.0.0.1:${port}/mcp`;
  });

  after(async () => {
    await fhir.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it("billing GetPatientSummary returns a filtered Patient with auditId", async () => {
    const parsed = await callTool({
      mcpUrl,
      fhirUrl: fhir.url,
      tool: "GetPatientSummary",
      args: {
        patientId: "demo-patient-mary-001",
        role: "billing",
        purpose: "billing",
      },
    });
    assert.equal(parsed.outcome, "filter");
    assert.equal(parsed.data.resourceType, "Patient");
    assert.equal(parsed.data.telecom, undefined, "telecom should be stripped");
    assert.ok(typeof parsed.auditId === "string");

    const lastAudit = lastAuditRow();
    assert.equal(lastAudit.outcome, "filter");
    assert.equal(lastAudit.toolName, "GetPatientSummary");
    assert.equal(lastAudit.role, "billing");
  });

  it("physician GetPatientConditions returns allow with both conditions", async () => {
    const parsed = await callTool({
      mcpUrl,
      fhirUrl: fhir.url,
      tool: "GetPatientConditions",
      args: {
        patientId: "demo-patient-mary-001",
        role: "physician",
        purpose: "treatment",
      },
    });
    assert.equal(parsed.outcome, "allow");
    assert.equal(parsed.data.resourceType, "Bundle");
    assert.equal(parsed.data.entry.length, 2);
    assert.ok(typeof parsed.auditId === "string");
  });

  it("billing GetPatientConditions drops the mental-health entry via consent", async () => {
    const parsed = await callTool({
      mcpUrl,
      fhirUrl: fhir.url,
      tool: "GetPatientConditions",
      args: {
        patientId: "demo-patient-mary-001",
        role: "billing",
        purpose: "billing",
      },
    });
    assert.equal(parsed.outcome, "filter");
    assert.equal(parsed.data.resourceType, "Bundle");
    assert.equal(parsed.data.entry.length, 1, "depression entry should be dropped");
    const remaining = parsed.data.entry[0].resource;
    assert.equal(remaining.id, "cond-hypertension-1");
    assert.equal(remaining.note, undefined, "billing should not see note");

    const audit = lastAuditRow();
    assert.equal(audit.outcome, "filter");
    assert.ok(audit.appliedConsentIds.includes("mary-no-mh-research-billing"));
  });

  it("scheduling GetPatientConditions denies — no matching policy", async () => {
    const parsed = await callTool({
      mcpUrl,
      fhirUrl: fhir.url,
      tool: "GetPatientConditions",
      args: {
        patientId: "demo-patient-mary-001",
        role: "scheduling",
        purpose: "patient-outreach",
      },
    });
    assert.equal(parsed.outcome, "deny");
    assert.equal(parsed.data, null);
    assert.match(parsed.explanation.summary, /no policy/i);
    assert.ok(typeof parsed.auditId === "string");

    const audit = lastAuditRow();
    assert.equal(audit.outcome, "deny");
    assert.deepEqual(audit.matchedRuleIds, []);
  });

  it("GetPatientSummary for an unknown patient returns not-found", async () => {
    const parsed = await callTool({
      mcpUrl,
      fhirUrl: fhir.url,
      tool: "GetPatientSummary",
      args: {
        patientId: "patient-does-not-exist",
        role: "physician",
        purpose: "treatment",
      },
    });
    assert.equal(parsed.outcome, "not-found");
    assert.ok(typeof parsed.auditId === "string");

    const audit = lastAuditRow();
    assert.equal(audit.outcome, "not-found");
  });
});

type CallArgs = {
  mcpUrl: string;
  fhirUrl: string;
  tool: string;
  args: Record<string, string>;
};

type ToolResponse = {
  outcome: "allow" | "filter" | "deny" | "not-found" | "error";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test asserts shape inline
  data: any;
  auditId: string;
  explanation: { summary: string; [key: string]: unknown };
};

async function callTool({
  mcpUrl,
  fhirUrl,
  tool,
  args,
}: CallArgs): Promise<ToolResponse> {
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool, arguments: args },
  };
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-fhir-server-url": fhirUrl,
    },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  const text = await res.text();
  const json = parseEither(text);
  const inner = json.result.content[0]!.text;
  return JSON.parse(inner) as ToolResponse;
}

type AuditRow = {
  outcome: string;
  toolName: string;
  role: string;
  matchedRuleIds: string[];
  appliedConsentIds: string[];
};

function lastAuditRow(): AuditRow {
  assert.ok(existsSync("./logs/audit.jsonl"));
  const last = readFileSync("./logs/audit.jsonl", "utf-8").trim().split("\n").pop()!;
  return JSON.parse(last) as AuditRow;
}

function parseEither(text: string): { result: { content: { text: string }[] } } {
  if (text.startsWith("{")) return JSON.parse(text);
  const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
  if (!dataLine) throw new Error(`Unexpected response body: ${text}`);
  return JSON.parse(dataLine.slice("data:".length).trim());
}
