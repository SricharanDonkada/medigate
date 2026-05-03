# CODE.md — MCP Server Boilerplate (Prompt Opinion Agent Platform)

This repository is a TypeScript boilerplate for building an **MCP (Model Context Protocol) server** that the **Prompt Opinion** AI agent platform can call into. The server exposes healthcare-flavored tools that read patient data from a **FHIR R4** server, and is structured so that adding new tools is a small, well-defined change.

This document walks through every file and explains how the pieces fit together.

---

## 1. High-level architecture

```
                ┌─────────────────────────────┐
                │   Prompt Opinion agent      │
                │   (LLM client / planner)    │
                └──────────────┬──────────────┘
                               │  HTTP POST /mcp  (JSON-RPC over Streamable HTTP)
                               │  Headers: x-fhir-server-url, x-fhir-access-token, x-patient-id
                               ▼
                ┌─────────────────────────────┐
                │   Express app (index.ts)    │
                │   - createMcpExpressApp     │
                │   - cors, /hello-world      │
                │   - /mcp handler            │
                └──────────────┬──────────────┘
                               │  per-request McpServer + StreamableHTTPServerTransport
                               ▼
                ┌─────────────────────────────┐
                │   Tools (tools/*.ts)        │
                │   - GetPatientAge           │
                │   - FindPatientId           │
                └──────────────┬──────────────┘
                               │  FhirClientInstance.read / .search
                               ▼
                ┌─────────────────────────────┐
                │   External FHIR R4 server   │
                │   (URL + bearer token from  │
                │   request headers)          │
                └─────────────────────────────┘
```

Key idea: the server itself is **stateless and per-request**. For every incoming `POST /mcp`, a brand-new `McpServer` instance is constructed, all tools are registered against it, a transport is wired up, and the connection is torn down when the response closes. The FHIR server URL and access token live on the **request headers**, not in server-side state — so the same process can serve many users / many FHIR backends concurrently.

---

## 2. Project layout

```
.
├── index.ts                  # Entry point: Express + MCP wiring
├── IMcpTool.ts               # Tool contract (interface)
├── tools/
│   ├── index.ts              # Re-exports every tool instance
│   ├── PatientAgeTool.ts     # "GetPatientAge" tool
│   └── PatientIdTool.ts      # "FindPatientId" tool
├── fhir-client.ts            # Thin axios wrapper for FHIR read/search
├── fhir-context.ts           # FhirContext type (url + token)
├── fhir-utilities.ts         # Extract FHIR context / patient id from request
├── mcp-constants.ts          # Header name constants
├── mcp-utilities.ts          # createTextResponse helper
├── null-utilities.ts         # getOrThrow null guard
├── package.json              # Deps + npm scripts
├── tsconfig.json             # Strict TS config (no emit; tsx runs .ts directly)
├── eslint.config.mjs         # ESLint flat config (TS + prettier)
├── .prettierrc.json          # Formatter config
├── .vscode/launch.json       # tsx debug config for VS Code
├── Dockerfile                # node:alpine image, runs `npm run start`
└── README.md                 # Local dev / debugging instructions
```

---

## 3. Entry point — `index.ts`

The whole HTTP surface lives in `index.ts:1-105`.

### 3.1 Allowed-host gating per environment (`index.ts:8-25`)

```ts
const env = process.env["PO_ENV"]?.toString();
const allowedHosts: string[] = [];

switch (env) {
  case "dev":
    allowedHosts.push("ts.fhir-mcp.dev.promptopinion.ai");
    break;
  case "prod":
    allowedHosts.push("ts.fhir-mcp.promptopinion.ai");
    break;
  default:
    allowedHosts.push("localhost");
}

const app = createMcpExpressApp({
  host: "0.0.0.0",
  allowedHosts,
});
```

- `PO_ENV` (Prompt Opinion environment) chooses which public hostname the server is willing to answer on.
- `createMcpExpressApp` is a helper from `@modelcontextprotocol/sdk` that returns an Express app preconfigured with MCP-aware host validation (DNS-rebinding protection) — the Prompt Opinion deployment domains are whitelisted; everything else falls back to `localhost` for local dev.

### 3.2 Middleware + health check (`index.ts:27-33`)

- `PORT` is read from env, defaulting to `5000`.
- `cors()` is applied globally so browser-based clients (and the Prompt Opinion agent platform) can call the server cross-origin.
- `GET /hello-world` is a trivial liveness probe — useful behind a load balancer.

### 3.3 The `/mcp` handler (`index.ts:35-100`)

Every JSON-RPC call from an agent comes in as one `POST /mcp`. The handler does five things:

1. **Construct a fresh `McpServer`** with a name + version, plus a `capabilities.extensions` block declaring the **`ai.promptopinion/fhir-context`** extension. Inside that extension is a list of OAuth-style FHIR scopes the server is willing to use:
   - `patient/Patient.rs` (required)
   - `offline_access`
   - `patient/Observation.rs`
   - `patient/MedicationStatement.rs`
   - `patient/Condition.rs`

   This is how the MCP server tells Prompt Opinion *“before you call me, please obtain a FHIR token with these scopes.”* Only `patient/Patient.rs` is marked `required: true`; the others are optional reads the server may use.

2. **Register every tool** by iterating `Object.values<IMcpTool>(tools)` and calling `tool.registerTool(server, req)`. Because the request object is passed in, tools can read per-request headers (FHIR URL, token, patient id) at the time their handler runs.

3. **Create a transport** — `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined`. Undefined sessions = **stateless mode**: each request is its own conversation, no MCP session is persisted between calls.

4. **Wire teardown**: `res.on("close", …)` closes the transport and the server when the HTTP response ends, so nothing leaks per-request.

5. **Connect + dispatch**: `server.connect(transport)` then `transport.handleRequest(req, res, req.body)` — the SDK takes over and returns a JSON-RPC response.

If anything throws, a JSON-RPC `-32603` (Internal error) response is returned, but only if headers haven't already been sent.

### 3.4 Listen (`index.ts:102-104`)

`app.listen(port, …)` boots the HTTP server.

---

## 4. The tool contract — `IMcpTool.ts`

```ts
export interface IMcpTool {
  registerTool: (server: McpServer, req: Request) => void;
}
```

Every tool exports a singleton class that implements this interface. The contract is intentionally minimal: given an `McpServer` and the current Express `Request`, register yourself. This lets each tool:

- **Capture `req`** in the closure of its async handler so it can read FHIR headers when invoked.
- Define its own **name, description, and input schema** via `server.registerTool(...)` from the MCP SDK.

### Adding a new tool — the recipe

1. Create `tools/MyNewTool.ts` exporting `class MyNewTool implements IMcpTool`.
2. Inside `registerTool`, call `server.registerTool("MyName", { description, inputSchema }, async (args) => { ... })`.
3. Use `zod` to declare the input schema (the MCP SDK turns it into a JSON schema for the agent).
4. Return `McpUtilities.createTextResponse(...)` — for both success and error cases.
5. Export a singleton: `export const MyNewToolInstance = new MyNewTool();`.
6. Re-export it from `tools/index.ts`. The `Object.values(tools)` loop in `index.ts` picks it up automatically.

---

## 5. The two example tools

### 5.1 `FindPatientId` — `tools/PatientIdTool.ts`

- **Inputs** (zod schema): `firstName` (required, non-empty), `lastName` (optional).
- **Behavior** (`tools/PatientIdTool.ts:24-46`):
  1. Calls `_patientSearcher(req, firstName, lastName)` against the FHIR server (`Patient?given=…&family=…`).
  2. If nothing comes back, **swaps first/last** and tries again — a pragmatic guard against users typing names in the wrong order.
  3. If more than one patient matches, returns an error response asking for more details (no silent guessing).
  4. If exactly one match, returns the patient's `id`.
  5. If still none, returns an error response.
- **Privacy/safety**: only returns the FHIR resource id, not the full patient. Callers can then use that id in other tools.

### 5.2 `GetPatientAge` — `tools/PatientAgeTool.ts`

- **Inputs**: `patientId` (optional — falls back to context if missing).
- **Behavior** (`tools/PatientAgeTool.ts:27-65`):
  1. If `patientId` is not supplied, calls `FhirUtilities.getPatientIdIfContextExists(req)` and `getOrThrow`s. (See §6.3 for what context means.)
  2. Reads `Patient/{id}` from FHIR.
  3. Returns errors for: patient not found, patient has no `birthDate`, or `birthDate` cannot be parsed.
  4. Otherwise computes `differenceInYears(now, parseISO(birthDate))` from `date-fns` and returns `"The patient's age is: N"`.

Together these two tools demonstrate the two most common patterns: **search/lookup** and **read-and-compute**.

---

## 6. FHIR layer

### 6.1 `FhirContext` — `fhir-context.ts`

```ts
export type FhirContext = {
  url: string;
  token?: string;
};
```

A trivial DTO: where to call, and (optionally) the bearer token to call with.

### 6.2 `FhirClient` — `fhir-client.ts`

`FhirClientInstance` (singleton) exposes two methods:

- `read<T extends DomainResource>(req, path)` → `GET {fhirContext.url}/{path}` and returns the parsed body as `T`.
- `search(req, resourceType, searchParameters)` → `GET {url}/{resourceType}?param1&param2…` and returns a `fhirR4.Bundle`.

Internals worth noting (`fhir-client.ts:36-55`):

- `_callAxios` injects `Authorization: Bearer <token>` if a token is present in the FHIR context.
- A `404` is treated as **not-an-error** and returns `null` — convenient for the “patient not found” paths in tools.
- Any other axios failure is logged and rethrown.
- `_addPath` strips a leading `/` before joining so callers can pass `Patient/123` or `/Patient/123` interchangeably.

### 6.3 `FhirUtilities` — `fhir-utilities.ts`

Two helpers, both reading from request headers:

- `getFhirContext(req)` — reads `x-fhir-server-url` and `x-fhir-access-token`. If no URL is present, returns `null` (i.e. there is no FHIR context for this request).
- `getPatientIdIfContextExists(req)` — tries, in order:
  1. **Decode the JWT** in `x-fhir-access-token` (using `jose.decodeJwt`) and read the `patient` claim. This matches the SMART-on-FHIR convention where the launch token carries the in-context patient id.
  2. Fall back to the `x-patient-id` header.
  3. Otherwise `null`.

> Note: `decodeJwt` does **not** verify the token signature — it only extracts claims. The token is trusted because it is forwarded from the agent platform; the FHIR server itself will reject the token if it is invalid when the read is attempted.

### 6.4 `McpConstants` — `mcp-constants.ts`

Centralizes the three header names so they never drift between client and server:

```
x-fhir-server-url
x-fhir-access-token
x-patient-id
```

---

## 7. Helpers

### 7.1 `McpUtilities.createTextResponse` — `mcp-utilities.ts`

Wraps a string in the MCP `CallToolResult` shape:

```ts
{ content: [{ type: "text", text }], isError: options.isError }
```

Every tool returns through this helper, so success and error responses look uniform.

### 7.2 `NullUtilities.getOrThrow` — `null-utilities.ts`

Generic `T | null | undefined → T`, throwing if absent. Used wherever the code has *just* validated something but TypeScript still has the value as nullable (e.g. after `if (!patientId) { patientId = NullUtilities.getOrThrow(…); }`).

---

## 8. Tooling / dev environment

- **Runtime / build**: no compile step — `npm run start` runs `npx tsx index.ts`, which transpiles TypeScript on the fly. `tsconfig.json` is set up with strict checks (`strict`, `noUnusedLocals`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`, etc.) but is intended for type-checking, not emitting.
- **Lint**: `eslint.config.mjs` uses the flat-config form, combining `@eslint/js` recommended, `typescript-eslint` recommended, and `eslint-config-prettier` (so prettier and eslint don't fight).
- **Format**: `.prettierrc.json`.
- **Debug**: `.vscode/launch.json` defines a `tsx` configuration that launches the currently-open file under tsx with `NODE_TLS_REJECT_UNAUTHORIZED=0` (useful when hitting FHIR sandboxes with self-signed certs). README §"Debugging with vscode" walks through the workflow.
- **Container**: `Dockerfile` uses `node:alpine`, copies `./typescript` into `/app`, runs `npm install`, and starts via `npm run start`. (The `./typescript` source path implies the Dockerfile is built from a parent directory in which this project sits in a `typescript/` subfolder.)

---

## 9. Request lifecycle — end to end

Putting it all together, what happens when the Prompt Opinion agent decides to call `GetPatientAge`:

1. The agent sends `POST https://ts.fhir-mcp.promptopinion.ai/mcp` with:
   - JSON-RPC body: `{ method: "tools/call", params: { name: "GetPatientAge", arguments: { patientId: "..." } } }`
   - Headers: `x-fhir-server-url`, `x-fhir-access-token`, optionally `x-patient-id`.
2. `createMcpExpressApp` validates the host against `allowedHosts` for the current `PO_ENV`.
3. The `/mcp` handler builds a fresh `McpServer`, registers `FindPatientId` and `GetPatientAge` against it, and connects a `StreamableHTTPServerTransport`.
4. The SDK dispatches the call to the `GetPatientAge` handler.
5. The handler resolves the patient id (argument → JWT `patient` claim → `x-patient-id`), reads `Patient/{id}` from the FHIR server using the bearer token, computes the age via `date-fns`, and returns a text result.
6. The transport serializes the response, the response closes, and `res.on("close", …)` tears down both the transport and the server.

Stateless, per-request, multi-tenant by virtue of headers — that's the whole pattern this template establishes.

---

## 10. Where to extend

- **New tool** → add a file under `tools/`, export an instance, re-export from `tools/index.ts`. (See §4.)
- **Additional FHIR resources** → if a new tool needs e.g. `MedicationStatement`, the scope is already declared in the `capabilities.extensions["ai.promptopinion/fhir-context"].scopes` array in `index.ts`. If a tool needs a scope that isn't there, add it.
- **Non-FHIR data sources** → the `IMcpTool` contract says nothing about FHIR. A tool can call any external API; FHIR is just what the example tools happen to use.
- **New header / context** → add the header name to `McpConstants`, add a reader to `FhirUtilities` (or a new `*-utilities.ts`), and consume from tool handlers via `req.headers`.
