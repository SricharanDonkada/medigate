# Architecture

MediGate is a stateless HTTP service that intercepts MCP tool calls between AI agents and a FHIR R4 backend. For every call it asks four questions — _who, why, what about consent, and how much is necessary_ — and returns either the data (whole or filtered), a deny with an explanation, or a not-found / error outcome. Every decision lands as one JSONL row in the audit log.

## Request lifecycle

```
                    ┌──────────────────────────────────────────────────────┐
   POST /mcp ──────►│  index.ts                                            │
   (JSON-RPC)       │    Express + MCP Streamable HTTP transport           │
                    │    Per-request McpServer; tools register themselves  │
                    └────────────────────────┬─────────────────────────────┘
                                             │
                                             ▼
                    ┌──────────────────────────────────────────────────────┐
                    │  tools/*.ts                                          │
                    │    Build a BrokerContext { tool, role, purpose,      │
                    │      patientId, resourceType, fhirPath } and call    │
                    │    Broker.getResource / Broker.searchResource.       │
                    └────────────────────────┬─────────────────────────────┘
                                             │
                                             ▼
                    ┌──────────────────────────────────────────────────────┐
                    │  broker.ts  (the orchestrator)                       │
                    │                                                      │
                    │   1. PolicyRepository.getRules()        ──►          │
                    │   2. ConsentRepository.getForPatient()  ──►          │
                    │   3. PolicyEngine.evaluate(ctx, rules, consent)      │
                    │        first-match policy + consent overlay          │
                    │        → Decision { outcome, transformations,        │
                    │                     explanation, ... }               │
                    │   4. If allow/filter: FhirClient.read | .search      │
                    │   5. Redactor.apply(raw, transformations)            │
                    │   6. AuditSink.record(AuditRecord)                   │
                    │   7. Return BrokerResult to the tool                 │
                    └────────────────────────┬─────────────────────────────┘
                                             │
                                             ▼
                    ┌──────────────────────────────────────────────────────┐
                    │  Response: { outcome, data?, explanation, auditId }  │
                    └──────────────────────────────────────────────────────┘
```

The broker is the only path between a tool and the FHIR backend. Tools never call `FhirClient` directly; if they did, they'd bypass policy.

## Core abstractions

The broker depends on five collaborators, each behind an interface so swapping the storage layer (JSON file → DB → API) is a single-file change.

| Abstraction         | What it owns                                                         | v1 implementation                                                                |
| ------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `PolicyRepository`  | Ordered list of policy rules                                         | `JsonFilePolicyRepository` reads `config/policies.json` per request (hot reload) |
| `ConsentRepository` | Per-patient consent restrictions                                     | `JsonFileConsentRepository` reads `config/consent.json` per request              |
| `PolicyEngine`      | First-match rule evaluation + consent overlay                        | Stateless, pure function over `(ctx, rules, consent)`                            |
| `Redactor`          | Field-level transformations (allow / redact / mask / denyIfCategory) | Bundle-aware; descends into `entry.resource` for search results                  |
| `AuditSink`         | Append-only audit log                                                | `JsonlFileAuditSink` writes `logs/audit.jsonl`; fails OPEN in v1                 |

`wiring.ts` is the composition root — it constructs each collaborator, validates configs at startup, and exports the broker singleton. There is intentionally no DI framework.

## Decision model

The policy engine returns a `Decision`:

```ts
{
  outcome: "allow" | "filter" | "deny",
  matchedRule: { id, reason } | null,
  appliedConsent: { id, category, reason }[],
  transformations: Transformation[],
  explanation: { summary, policy, consent, fieldsRemoved, fieldsTransformed }
}
```

- **Allow** ⇒ raw data goes back, no transformations.
- **Filter** ⇒ fetch, then `Redactor.apply` the rule's `transformations` (allow-list / redact / mask / category-aware drop).
- **Deny** ⇒ no fetch, no data, just the audited explanation.
- **Consent overlay** ⇒ if a patient consent restriction matches the request's role/purpose and the rule's `decision` was `allow` or `filter`, the engine layers a `denyIfCategory` transformation onto the rule's transformations. The redactor then drops Bundle entries belonging to that category — or returns `null` if the whole resource matches.

First-match wins on policy. No match ⇒ default deny.

## Why data-driven

The four configuration files (`config/policies.json`, `config/consent.json`, `config/category-mappings.json`, and the runtime audit log) plus the repository interfaces mean a post-MVP web portal can edit policies and consent without touching the broker. The shipping `/policies` admin UI already does this: it writes `config/policies.json`, and `JsonFilePolicyRepository.getRules()` re-reads on the next request. No restart, no compile, no broker change. The same shape extends to a database-backed `PolicyRepository` later.

## Known gaps (v1)

- **Audit fails OPEN.** If the audit write throws, the response is still returned and the error is logged. Production must fail-CLOSED — no data leaves the broker until the audit row commits.
- **Role and purpose are agent-asserted.** A misconfigured or malicious agent could lie. The intended fix is a signed JWT carrying the role/purpose, attested by an identity layer.
- **Single-tenant.** No org or tenant scoping. Policies and consent are one global tree.
- **Synthetic-id salt has a hardcoded fallback.** Set `MEDIGATE_SYNTHETIC_SALT` to a real secret before production use.
- **Admin UI password is hardcoded** (`admin`) for the demo. Set `ADMIN_PASSWORD` to override.

## Where to look

| Area                             | File                                                      |
| -------------------------------- | --------------------------------------------------------- |
| HTTP surface, tool registration  | `index.ts`                                                |
| Broker orchestration             | `broker.ts`, `wiring.ts`                                  |
| Policy evaluation                | `policy/policy-engine.ts`                                 |
| Consent overlay                  | `consent/categorizer.ts`, `consent/consent-repository.ts` |
| Field transformations            | `redactor.ts`, `field-ops.ts`                             |
| Audit ledger                     | `audit/audit-sink.ts`                                     |
| FHIR I/O                         | `fhir-client.ts`, `fhir-utilities.ts`                     |
| MCP tools                        | `tools/*.ts`                                              |
| Schemas (single source of truth) | `schemas.ts`                                              |
| Admin UIs                        | `audit-viewer.ts`, `policies-editor.ts`, `admin-auth.ts`  |
| Structured logging               | `logger.ts`                                               |
