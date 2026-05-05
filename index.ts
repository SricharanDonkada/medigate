import * as tools from "./tools";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp";
import type { IMcpTool } from "./IMcpTool";
import cors from "cors";
import { log, logLevel } from "./logger";
import { registerAuditViewer } from "./audit-viewer";
import { registerPoliciesEditor } from "./policies-editor";

const env = process.env["PO_ENV"]?.toString();

// ALLOWED_HOSTS lets self-hosted deployments (e.g. Cloud Run) accept their own
// service URL. Comma-separated; "*" disables the host-header check entirely
// (acceptable for hackathon/prototype only — see SECURITY note above CORS).
const extraHosts =
  process.env["ALLOWED_HOSTS"]
    ?.split(",")
    .map((h) => h.trim())
    .filter(Boolean) ?? [];
const skipHostCheck = extraHosts.includes("*");

let allowedHosts: string[] | undefined;
if (!skipHostCheck) {
  allowedHosts = extraHosts.filter((h) => h !== "*");
  switch (env) {
    case "dev":
      allowedHosts.push("ts.fhir-mcp.dev.promptopinion.ai");
      break;
    case "prod":
      allowedHosts.push("ts.fhir-mcp.promptopinion.ai");
      break;
    default:
      if (allowedHosts.length === 0) allowedHosts.push("localhost");
  }
}

const app = createMcpExpressApp({
  host: "0.0.0.0",
  ...(allowedHosts ? { allowedHosts } : {}),
});

const port = process.env["PORT"] || 5000;

// SECURITY: wide-open CORS is for hackathon/prototype use only.
// Do NOT deploy to a real production environment without locking origins down.
app.use(cors());

app.get("/hello-world", async (_, res) => {
  res.send("Hello World");
});

registerAuditViewer(app);
registerPoliciesEditor(app);

app.post("/mcp", async (req, res) => {
  const body = req.body as
    | {
        method?: string;
        params?: {
          name?: string;
          arguments?: { patientId?: string };
        };
      }
    | undefined;
  log.debug("http.mcp.request", {
    host: req.headers.host,
    contentType: req.headers["content-type"],
    accept: req.headers.accept,
    hasFhirServerUrl: !!req.headers["x-fhir-server-url"],
    fhirServerUrl: req.headers["x-fhir-server-url"],
    hasFhirAccessToken: !!req.headers["x-fhir-access-token"],
    method: body?.method,
    toolName: body?.params?.name,
    patientId: body?.params?.arguments?.patientId,
  });
  try {
    const server = new McpServer(
      {
        name: "Typescript Template",
        version: "1.0.0",
      },
      {
        capabilities: {
          extensions: {
            "ai.promptopinion/fhir-context": {
              scopes: [
                {
                  name: "patient/Patient.rs",
                  required: true,
                },
                {
                  name: "offline_access",
                },
                {
                  name: "patient/Observation.rs",
                },
                {
                  name: "patient/MedicationStatement.rs",
                },
                {
                  name: "patient/Condition.rs",
                },
              ],
            },
          },
        },
      },
    );

    for (const tool of Object.values<IMcpTool>(tools)) {
      tool.registerTool(server, req);
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      log.debug("http.mcp.request.closed");
      transport.close();
      server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    log.error("http.mcp.handler-error", {
      message: (error as Error).message,
      stack: (error as Error).stack,
    });
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "Internal server error",
        },
        id: null,
      });
    }
  }
});

app.listen(port, () => {
  log.info("server.start", {
    port,
    env: env ?? "(unset)",
    logLevel,
    allowedHosts: allowedHosts ?? "(skipped)",
  });
});
