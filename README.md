# MediGate

[![CI](https://github.com/Sricharan2310/MediGate/actions/workflows/ci.yml/badge.svg)](https://github.com/Sricharan2310/MediGate/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](tsconfig.json)

**A policy-aware PHI access broker for healthcare AI agents.**

MediGate sits between AI agents and FHIR data and enforces _who_ can see _what_ and _for what reason_, on every single request. Same MCP server, same FHIR backend — different agents see different views, governed by data, not code.

## Why

The standard pattern for connecting an AI agent to a clinical record system is to give it raw FHIR access and trust the prompt. That works until the model hallucinates a billing claim, the research agent reads a depression diagnosis the patient withheld, or compliance asks who saw what.

MediGate inserts a broker between the agent and FHIR that, for every tool call, evaluates four questions:

1. **Role** — what kind of agent is asking? (physician, billing, research, scheduling)
2. **Purpose** — why? (treatment, billing, prior-auth, research, patient-outreach)
3. **Consent** — has the patient restricted any of this?
4. **Minimum necessary** — does this role/purpose actually need every field?

The broker returns the data, an explanation of how it was shaped, and an audit id. Every decision is logged.

## How it works

```
                ┌─────────────────────────────────────────────────────────┐
                │                       MediGate                          │
   Agent        │                                                         │     FHIR
   (Prompt  ───►│  Tool ─► Broker ─► PolicyEngine ─► FhirClient ──────────┼──►  server
   Opinion)     │             │            ▲                              │
                │             │            │ (consent overlay)            │
                │             ▼            │                              │
                │           Audit       Consent                           │
                │           sink        repo                              │
                └─────────────────────────────────────────────────────────┘
                       │
                       ▼
                  logs/audit.jsonl
```

- **Role and purpose** travel as tool-call arguments (zod-enum constrained), set per agent's system prompt.
- **Policies** are an ordered list of rules in `config/policies.json`. First match wins; no match = default deny.
- **Consent restrictions** in `config/consent.json` overlay rule decisions: a hard `effect: "deny"` overrides any allow; a `redact` effect appends a category-aware filter.
- **Categorization** maps a FHIR resource (by `code.coding[]`) to consent categories like `mental-health`. Defined in `config/category-mappings.json`.
- **Redactor** applies the resulting transformations: `allowFields`, `redactFields`, `maskFields` (stars, deterministic synthetic id, year-only date), `denyIfCategory`.
- **Audit sink** writes one JSONL row per decision to `logs/audit.jsonl`.

The whole system is data-driven behind repository interfaces — a post-MVP web portal can swap the JSON-file repos for a database without touching the broker. See [ARCHITECTURE.md](./ARCHITECTURE.md) for the longer tour.

## Quick start

```bash
npm install
npm test       # 54 unit + 1 e2e — all pass
npm start      # MCP server at http://localhost:5000/mcp
```

Point an MCP client at `http://localhost:5000/mcp` and supply:

- `x-fhir-server-url` header — your FHIR server base URL
- `x-fhir-access-token` header — bearer token
- Tool arguments must include `role` and `purpose` (see [sample_sys_prompts.md](./sample_sys_prompts.md) for ready-to-paste agent prompts)

To run a single test file:

```bash
npx tsx --test --test-reporter=spec broker.test.ts
```

To validate `config/*.json` after editing:

```bash
npm run validate-config
```

## Tools

Three MCP tools are exposed, all routed through the broker:

| Tool                   | Description                                                                     |
| ---------------------- | ------------------------------------------------------------------------------- |
| `FindPatientId`        | Look up a patient id by first/last name. Single-match required.                 |
| `GetPatientSummary`    | Read a Patient resource. Filter/redact applied per role + consent.              |
| `GetPatientConditions` | Read the Condition bundle for a patient. Mental-health restrictions apply here. |

All three accept `role` and `purpose` arguments (zod-enum constrained) plus their tool-specific arguments.

## Demo roles

| Role         | Typical purpose    | What they see                                                                                            |
| ------------ | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `physician`  | `treatment`        | Full clinical view (HIPAA TPO)                                                                           |
| `billing`    | `billing`          | Demographics + identifiers; address line/city redacted; mental-health Conditions hidden via consent      |
| `research`   | `research`         | De-identified Patient (synthetic id, year-only birth date, no name/telecom/street); same consent overlay |
| `scheduling` | `patient-outreach` | Contact info only (name, telecom, language)                                                              |

Configured in `config/policies.json`. The demo consent record (Mary, `demo-patient-mary-001`) restricts mental-health Conditions from research and billing — visible end-to-end via `GetPatientConditions` once both the FHIR backend and policies are wired up.

See [sample_sys_prompts.md](./sample_sys_prompts.md) for the four agent system prompts that drive the demo.

## Admin UIs

Two password-protected HTML pages ship with the server (default password: `admin` — override with the `ADMIN_PASSWORD` env var):

- **`GET /audit`** — newest-first list of every broker decision, expand any row for the full JSON. The auditId in every MCP response indexes into this page.
- **`GET /policies`** — view the active rule set; click _Edit_ to load a JSON editor that validates the change against the zod schema on save. Hot-reload on the next MCP request — no restart.

## Environment variables

| Var                       | Purpose                                                                | Default                                 |
| ------------------------- | ---------------------------------------------------------------------- | --------------------------------------- |
| `PORT`                    | HTTP listen port                                                       | `5000` (or whatever Cloud Run injects)  |
| `LOG_LEVEL`               | `debug` / `info` / `warn` / `error`                                    | `info`                                  |
| `ALLOWED_HOSTS`           | Comma-separated accepted `Host` header values; `*` skips the check     | unset → falls back to `localhost`       |
| `PO_ENV`                  | `dev` / `prod` — adds Prompt Opinion's hosted domains to allowed hosts | unset                                   |
| `ADMIN_PASSWORD`          | Password for `/audit` and `/policies`                                  | `admin` (warns on startup if defaulted) |
| `MEDIGATE_SYNTHETIC_SALT` | Salt for deterministic synthetic ids in research views                 | hardcoded demo salt (warns on startup)  |

## Project layout

```
schemas.ts                     zod schemas + TS types (single source of truth)
field-ops.ts                   dot-path get/set/has utilities
broker.ts                      central orchestrator
wiring.ts                      Broker singleton (composition root)
redactor.ts                    applies field-level transformations
mcp-utilities.ts               createMediGateResponse helper
fhir-client.ts                 axios-backed FHIR client
logger.ts                      structured JSON logger (Cloud Logging friendly)

admin-auth.ts                  shared auth helpers for the admin UIs
audit-viewer.ts                GET /audit page
policies-editor.ts             GET /policies and edit handlers

policy/
  policy-engine.ts             first-match rule eval + consent overlay
  policy-repository.ts         JsonFilePolicyRepository (interface + impl)

consent/
  categorizer.ts               FHIR resource → ConsentCategory[] lookup
  consent-repository.ts        JsonFileConsentRepository (interface + impl)

audit/
  audit-sink.ts                JsonlFileAuditSink (fail-OPEN v1)

tools/
  FindPatientId.ts
  GetPatientSummary.ts
  GetPatientConditions.ts
  index.ts

config/
  policies.json                Demo rules
  consent.json                 Demo restrictions
  category-mappings.json       SNOMED + ICD-10 codes per category

scripts/
  validate-config.ts           One-shot zod validation of all three configs

test-fixtures/fhir-stub.ts     Tiny http server for the e2e test
e2e.test.ts                    End-to-end smoke through the MCP transport
```

## Configuration

The broker reads three JSON files at startup _and_ on every request, so edits take effect immediately:

- **`config/policies.json`** — ordered list of rules. Each has `match` (role / purpose / resourceType, with `*` wildcards), `decision` (`allow | deny | filter`), and an array of `transformations`.
- **`config/consent.json`** — per-patient restrictions. Each restriction names a `category`, optional `deniedRoles` / `deniedPurposes`, and an `effect` (`deny` or `redact`).
- **`config/category-mappings.json`** — for each consent category, the FHIR codings that belong to it.

Schemas are defined in `schemas.ts`. Run `npm run validate-config` after edits.

## Security notes (read before deploying)

This is an MVP/demo build. Several known gaps:

- **Audit fails OPEN** in v1: if the disk is full or the file is unwritable, the response is still returned with the failure logged. Production must fail-closed.
- **No identity attestation.** The agent declares its own role and purpose. The post-MVP design uses signed JWTs.
- **Single-tenant.** No org/tenant scoping in v1.
- **`MEDIGATE_SYNTHETIC_SALT` and `ADMIN_PASSWORD` default** to placeholders when the env vars are not set. Server logs a warning. Set them to real secrets before any non-demo use.
- **CORS is wide-open** for the prototype. Lock it down for production.

## Roadmap

- **Web portal** to edit policies, consent records, and category mappings without touching the codebase. Repository interfaces are in place.
- **DB-backed repositories** swap in behind `PolicyRepository`, `ConsentRepository`, `AuditSink` — broker code untouched.
- **Signed identity attestation** so role/purpose are non-repudiable.
- **Multi-tenant scoping.**
- **Fail-closed audit.**

## Pointers

- [ARCHITECTURE.md](./ARCHITECTURE.md) — the longer tour of the broker pipeline
- [CONTRIBUTING.md](./CONTRIBUTING.md) — setup, PR checklist, "add a tool" / "add a rule" recipes
- [DEPLOY.md](./DEPLOY.md) — Cloud Run deployment walkthrough
- [sample_sys_prompts.md](./sample_sys_prompts.md) — the four agent system prompts that drive the demo
