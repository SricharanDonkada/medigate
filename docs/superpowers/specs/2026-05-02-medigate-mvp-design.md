# MediGate MCP — MVP Design Spec

- **Date:** 2026-05-02
- **Status:** Draft for implementation
- **Goal:** Hackathon / portfolio demo built on the existing TypeScript MCP boilerplate (`D:\MediGate`)
- **Audience:** Implementer (likely the author + Claude) and the eventual portal team

---

## 1. Problem and goal

The TS MCP boilerplate today exposes FHIR data directly to any agent that holds the SMART token. It does not enforce **why** data is being requested, **who** is requesting it, **whether the patient consented**, or **what is the minimum-necessary slice** for the task.

MediGate inserts a **policy-aware broker** between every tool and the FHIR server. Each tool call is evaluated against role, purpose, and patient consent; data is filtered, redacted, or denied; every decision is explained back to the caller and logged for audit.

The MVP is a hackathon-grade demo proving the broker pattern. It is intentionally narrow on policy expressiveness and broad on architectural cleanliness — the post-MVP plan is a web portal that edits policies and consent records, and the v1 design must absorb that without a rewrite.

## 2. Scope

### In scope (v1)

- Single MCP server, single deployed URL.
- Three tools: `FindPatientId`, `GetPatientSummary`, `GetPatientConditions`.
- Four agent personas in Prompt Opinion: Physician, Billing, Research, Scheduling.
- Five purposes: Treatment, Billing, Prior-Auth, Research, Patient-Outreach.
- Hand-authored policy rules and consent records (JSON files).
- Field-level redaction, masking (synthetic id, shifted date, stars), category-based consent enforcement (mental-health for the demo).
- Per-call explanation returned to the LLM.
- JSONL append-only audit log.
- Two demo flows working end-to-end:
  1. Multi-agent split-view (`GetPatientSummary` returns four different shapes).
  2. Consent veto (`GetPatientConditions` for Mary as Research → drops mental-health entry; as Physician → full bundle).

### Out of scope (v1) — explicit non-goals

- The web portal itself (post-MVP).
- DB-backed repositories. JSON files only.
- Hot-reload / file-watching. Each request re-reads its config file; a restart is not required, but a notification mechanism is not built.
- Signed/attested role+purpose. The LLM declares both in the tool args; we trust them. Documented gap.
- Audit fail-closed. v1 fails open on audit-write failure (logs to console, returns the response). Documented gap.
- Multi-tenant policy partitioning. One global rule set.
- Patient-facing consent capture UI. Consent is hand-authored.
- A real category vocabulary (we ship `mental-health` mapping; others are stubs).
- Redaction stretch demo (`GetPatientDemographics`) — nice-to-have, not blocking.

## 3. Constraints from the surrounding system

- **Prompt Opinion agents have only two knobs** the agent builder controls: the system prompt and which tools are attached. We cannot inject custom headers, cannot mint custom JWTs, cannot run pre-prompts. Therefore role and purpose enter MediGate as **tool-call arguments** declared by the LLM (driven by the system prompt). The schema constrains the values to enums via `zod.enum()`.
- **The FHIR backend is whatever Prompt Opinion already wires up.** Existing headers `x-fhir-server-url`, `x-fhir-access-token`, `x-patient-id` continue to drive `FhirClient`. We do not control the FHIR data shape or seed test patients.
- **Post-MVP portal will edit policy/consent.** Therefore every rule source is behind a repository interface (file-backed in v1, DB-backed in v2). Rules and consent records live in declarative JSON, not TypeScript code.

## 4. Architecture

```
                       ┌─────────────────────────────────────────┐
                       │  Prompt Opinion agent (per persona)     │
                       │  System prompt declares role+purpose;   │
                       │  LLM passes them on every tool call.    │
                       └────────────────┬────────────────────────┘
                                        │  POST /mcp  (JSON-RPC)
                                        ▼
                  ┌─────────────────────────────────────────┐
                  │  Express + MCP server (existing index)  │
                  └────────────────┬────────────────────────┘
                                   │
                   ┌───────────────┴───────────────┐
                   ▼                               ▼
        ┌──────────────────┐            ┌──────────────────┐
        │  Tool handlers   │            │  Tool handlers   │
        │  FindPatientId   │            │  GetPatient...   │
        └────────┬─────────┘            └─────────┬────────┘
                 │   role, purpose, args          │
                 └────────────────┬───────────────┘
                                  ▼
                   ┌──────────────────────────────┐
                   │           Broker             │   ← single chokepoint
                   │  evaluate → fetch → filter   │
                   │       → audit → return        │
                   └──┬─────┬─────┬─────┬─────┬───┘
                      │     │     │     │     │
                      ▼     ▼     ▼     ▼     ▼
                 Policy  Consent  Fhir  Redactor  Audit
                 Engine    Repo   Client            Sink
                    ▲       ▲                       │
                    │       │                       ▼
              PolicyRepo (file in v1, DB in v2)   file/stdout in v1
                                                  DB in v2
```

**Key boundaries:**

- **Tool handlers** know the tool's name and input shape, nothing else. They unpack args, call the Broker, format the MCP response.
- **Broker** orchestrates the pipeline. The single chokepoint between tools and outside data.
- **PolicyEngine** is a pure evaluator. No I/O.
- **Repositories** (`PolicyRepository`, `ConsentRepository`, `AuditSink`) are TypeScript interfaces with v1 file-backed implementations. v2 will swap in DB-backed implementations.
- **Redactor** applies `Transformation`s to a FHIR payload.
- **Categorizer** maps FHIR resources to `ConsentCategory` set, driven by `category-mappings.json`.

The only concrete dependency between layers is the contract types (`BrokerContext`, `Decision`, `PolicyRule`, `ConsentRecord`, `AuditRecord`). Every concrete I/O class is swappable. Wiring lives in `index.ts`.

## 5. Components

### 5.1 — `Broker` (`broker.ts`)

The single chokepoint. Tools never call `FhirClient` directly anymore.

```ts
class Broker {
  constructor(
    private fhirClient: FhirClient,
    private policyRepo: PolicyRepository,
    private consentRepo: ConsentRepository,
    private policyEngine: PolicyEngine,
    private redactor: Redactor,
    private auditSink: AuditSink,
  ) {}

  async getResource<T extends DomainResource>(
    req: Request,
    ctx: BrokerContext,
  ): Promise<BrokerResult<T>>;

  async searchResource<T extends DomainResource>(
    req: Request,
    ctx: BrokerContext & { searchParams: string[] },
  ): Promise<BrokerResult<T[]>>;
}

type BrokerContext = {
  toolName: string;
  role: Role;
  purpose: Purpose;
  patientId: string;
  resourceType: ResourceType;
  fhirPath: string;
};

type BrokerResult<T> =
  | { outcome: "allow" | "filter"; data: T; explanation: Explanation; auditId: string }
  | { outcome: "deny"; explanation: Explanation; auditId: string }
  | { outcome: "not-found"; explanation: Explanation; auditId: string }
  | { outcome: "error"; explanation: Explanation; auditId: string };
```

Pipeline inside `getResource`:
1. Load rules (`policyRepo.getRules()`).
2. Load consent (`consentRepo.getForPatient(patientId)`).
3. Evaluate (`policyEngine.evaluate(...)`).
4. If `deny`: short-circuit. Audit. Return.
5. Fetch FHIR (`fhirClient.read(...)`).
6. If FHIR returns null (404): audit `not-found`. Return.
7. If FHIR throws: catch, audit `error` with error string in audit row only. Return generic error response.
8. Redact (`redactor.apply(payload, decision.transformations)`). The redactor reports back `fieldsRemoved` and `fieldsTransformed`.
9. Audit. Return.

### 5.2 — `PolicyEngine` (`policy/policy-engine.ts`)

Pure function over data. Trivially unit-testable.

```ts
class PolicyEngine {
  evaluate(
    ctx: BrokerContext,
    rules: PolicyRule[],
    consent: ConsentRecord | null,
  ): Decision;
}
```

**Matching semantics for v1:**

- Rules are an ordered array. Walk them top-down. First rule whose `match` block matches wins.
- Wildcards (`"*"`) match any value of that field.
- If no rule matches → default deny.
- Consent overlay runs after rule selection. If a `ConsentRestriction` applies (its `deniedRoles` and `deniedPurposes`, if present, contain the request's role/purpose), it can downgrade the outcome:
  - `effect: "deny"` → forces outcome to `deny`, regardless of rule decision.
  - `effect: "redact"` → adds an implicit `denyIfCategory` transformation for the restriction's category. The Redactor decides per-resource (or per-bundle-entry) whether the category matches.

This is deliberately simple. Stacking rules / combinator semantics are an explicit non-goal.

### 5.3 — `PolicyRepository` interface + `JsonFilePolicyRepository`

```ts
interface PolicyRepository {
  getRules(): Promise<PolicyRule[]>;
}

class JsonFilePolicyRepository implements PolicyRepository {
  constructor(private path: string) {}
  async getRules(): Promise<PolicyRule[]>; // reads + zod-validates per call
}
```

Re-reads on every call. Stateless. Demo-friendly (edit JSON, re-run).

### 5.4 — `ConsentRepository` interface + `JsonFileConsentRepository`

```ts
interface ConsentRepository {
  getForPatient(patientId: string): Promise<ConsentRecord | null>;
}
```

Backing file is a JSON array of `ConsentRecord` keyed by lookup over `patientId`.

### 5.5 — `Redactor` (`redactor.ts`)

```ts
class Redactor {
  constructor(private categorizer: Categorizer) {}

  apply<T extends DomainResource>(
    payload: T,
    transformations: Transformation[],
  ): { data: T | null; fieldsRemoved: string[]; fieldsTransformed: { field: string; transformation: string }[] };
}

type Transformation =
  | { kind: "allowFields"; fields: string[] }                       // whitelist; everything else dropped
  | { kind: "redactFields"; fields: string[] }                      // explicit removal
  | { kind: "maskFields"; fields: string[]; mask: "stars" | "synthetic-id" | "shift-date" }
  | { kind: "denyIfCategory"; categories: ConsentCategory[] };      // resource/bundle-entry level
```

Field paths are dot-notation (`name.family`, `address.postalCode`). v1 uses `lodash.get` / `lodash.set` / `lodash.unset` semantics — no full FHIRPath.

For `Bundle` resources, `denyIfCategory` filters at `entry[*]` granularity. For non-Bundle resources, `denyIfCategory` setting `data: null` is the equivalent of a hard deny.

### 5.6 — `Categorizer` (`categorizer.ts`)

```ts
class Categorizer {
  constructor(private mappings: CategoryMappings) {}
  categorize(resource: DomainResource): Set<ConsentCategory>;
}
```

Driven by `config/category-mappings.json`. v1 ships with `mental-health` mapped to a small SNOMED + ICD-10 list for `Condition`. Extending categories is a config change.

### 5.7 — `AuditSink` interface + `JsonlFileAuditSink`

```ts
interface AuditSink {
  record(entry: AuditRecord): Promise<string>; // returns auditId (UUID)
}

class JsonlFileAuditSink implements AuditSink {
  constructor(private path: string) {}
}
```

Append-only JSONL. One JSON object per line. Trivial to `tail -f` during demo.

### 5.8 — Tool handlers (`tools/`)

Three tools. Each tool's `inputSchema` includes `role: z.enum([...])` and `purpose: z.enum([...])`, so the LLM cannot omit them and cannot pass arbitrary strings. Each handler unpacks args, builds a `BrokerContext`, calls `Broker`, and serializes the result via `McpUtilities.createMediGateResponse`.

```ts
// FindPatientId(firstName, lastName?, role, purpose)
//   -> Broker.searchResource(Patient with given/family params)
//   -> Returns id only (broker filtering still applies for audit)
//
// GetPatientSummary(patientId, role, purpose)
//   -> Broker.getResource<Patient>(`Patient/${patientId}`)
//
// GetPatientConditions(patientId, role, purpose)
//   -> Broker.searchResource<Condition>(`Condition?patient=${patientId}`)
```

`McpUtilities.createMediGateResponse(brokerResult)` formats the result as a single text content block containing JSON-stringified `{ outcome, data, explanation, auditId }`. This stays inside the existing `CallToolResult` shape and lets the LLM narrate the explanation back to the user.

### 5.9 — Wire-up: `wiring.ts` + `index.ts`

`BrokerInstance` lives in a dedicated module (`wiring.ts`) so that `tools/*.ts` can import it without creating a circular dependency through `index.ts` (which already imports from `tools/`).

```ts
// wiring.ts
const policyRepo   = new JsonFilePolicyRepository("./config/policies.json");
const consentRepo  = new JsonFileConsentRepository("./config/consent.json");
const categorizer  = new Categorizer(loadCategoryMappings("./config/category-mappings.json"));
const redactor     = new Redactor(categorizer);
const policyEngine = new PolicyEngine();
const auditSink    = new JsonlFileAuditSink("./logs/audit.jsonl");

export const BrokerInstance = new Broker(
  FhirClientInstance, policyRepo, consentRepo, policyEngine, redactor, auditSink,
);
```

Tools import `BrokerInstance` from `wiring.ts`. `index.ts` keeps its existing per-request `McpServer` construction unchanged. When the portal lands, swap the two repos and the audit sink for DB-backed implementations in `wiring.ts`; nothing else changes.

### 5.10 — Synthetic-id and shifted-date semantics

`maskFields` masks must produce **deterministic** output for the same input value (otherwise audit reconciliation breaks across calls):

- `synthetic-id`: `"syn-" + first 8 hex chars of sha256(realId + SYNTHETIC_SALT)`. `SYNTHETIC_SALT` is a process-startup constant read from env (`MEDIGATE_SYNTHETIC_SALT`), defaulting to a hard-coded demo value with a startup warning.
- `shift-date`: shift by a deterministic offset derived from sha256(value + SYNTHETIC_SALT) modulo 365 days, then floored to Jan 1 of the resulting year (Safe Harbor-ish for the demo). Original year is replaced with the shifted year.
- `stars`: replace the value with `"***"`.

Synthetic ids are **one-way** in v1 — there is no reverse lookup. This means a `research` agent that calls `FindPatientId` and gets a synthetic id back cannot then call `GetPatientSummary` with that synthetic id (FHIR doesn't know it). This is documented in §12.

## 6. Data shapes

The schemas below are also implemented as zod schemas in `schemas.ts`, giving runtime validation today and JSON Schema export for the portal later.

### 6.1 — Enums

```ts
type Role            = "physician" | "billing" | "research" | "scheduling";
type Purpose         = "treatment" | "billing" | "prior-auth" | "research" | "patient-outreach";
type ResourceType    = "Patient" | "Condition" | "Observation" | "MedicationStatement" | "Coverage";
type ConsentCategory = "mental-health" | "substance-use" | "hiv-status" | "genetic" | "sensitive";
```

### 6.2 — `PolicyRule`

```ts
type PolicyRule = {
  id: string;                         // stable identifier; surfaces in audit + explanation
  description: string;                // shown in the eventual portal UI
  enabled: boolean;                   // soft-disable without deleting
  match: {
    role: Role | "*";
    purpose: Purpose | "*";
    resourceType: ResourceType | "*";
  };
  decision: "allow" | "deny" | "filter";
  transformations: Transformation[];  // empty for allow/deny
  reason: string;                     // surfaces in explanation
};
```

**v1 demo rule set (`config/policies.json`):**

```json
[
  {
    "id": "physician-treatment-full",
    "description": "Treating physicians get full clinical view",
    "enabled": true,
    "match": { "role": "physician", "purpose": "treatment", "resourceType": "*" },
    "decision": "allow",
    "transformations": [],
    "reason": "Full access for direct treatment (HIPAA TPO)"
  },
  {
    "id": "billing-patient-fields",
    "description": "Billing agents see demographics + coverage identifiers only",
    "enabled": true,
    "match": { "role": "billing", "purpose": "billing", "resourceType": "Patient" },
    "decision": "filter",
    "transformations": [
      { "kind": "allowFields", "fields": ["id", "name", "birthDate", "address.postalCode", "identifier"] }
    ],
    "reason": "Minimum-necessary for claims processing"
  },
  {
    "id": "research-patient-deidentify",
    "description": "Research agents always receive de-identified patients",
    "enabled": true,
    "match": { "role": "research", "purpose": "research", "resourceType": "Patient" },
    "decision": "filter",
    "transformations": [
      { "kind": "redactFields", "fields": ["name", "telecom", "address.line"] },
      { "kind": "maskFields",   "fields": ["id"],         "mask": "synthetic-id" },
      { "kind": "maskFields",   "fields": ["birthDate"],  "mask": "shift-date" }
    ],
    "reason": "Safe-harbor de-identification for secondary use"
  },
  {
    "id": "scheduling-contact-only",
    "description": "Scheduling agents see contact info only",
    "enabled": true,
    "match": { "role": "scheduling", "purpose": "patient-outreach", "resourceType": "Patient" },
    "decision": "filter",
    "transformations": [
      { "kind": "allowFields", "fields": ["id", "name", "telecom", "communication"] }
    ],
    "reason": "Minimum-necessary for appointment outreach"
  },
  {
    "id": "research-condition-deidentify",
    "description": "Research agents see conditions but de-identified",
    "enabled": true,
    "match": { "role": "research", "purpose": "research", "resourceType": "Condition" },
    "decision": "filter",
    "transformations": [
      { "kind": "redactFields", "fields": ["subject.display", "recorder", "asserter", "note"] }
    ],
    "reason": "Conditions allowed for research with de-identification"
  },
  {
    "id": "physician-condition-full",
    "description": "Physicians get full conditions for treatment",
    "enabled": true,
    "match": { "role": "physician", "purpose": "treatment", "resourceType": "Condition" },
    "decision": "allow",
    "transformations": [],
    "reason": "Full clinical access for treatment"
  }
]
```

### 6.3 — `ConsentRecord`

```ts
type ConsentRecord = {
  patientId: string;
  restrictions: ConsentRestriction[];
};

type ConsentRestriction = {
  id: string;                       // stable
  category: ConsentCategory;        // tag that triggers this restriction
  deniedRoles?: Role[];             // omitted = applies to all roles
  deniedPurposes?: Purpose[];       // omitted = applies to all purposes
  effect: "deny" | "redact";        // hard deny vs. silent removal of matching entries
  reason: string;                   // surfaces in explanation
};
```

**v1 demo consent (`config/consent.json`):**

```json
[
  {
    "patientId": "demo-patient-mary-001",
    "restrictions": [
      {
        "id": "mary-no-mh-research-billing",
        "category": "mental-health",
        "deniedRoles": ["research", "billing"],
        "effect": "redact",
        "reason": "Patient withheld mental-health from research and billing per consent form 2024-11-03"
      }
    ]
  }
]
```

### 6.4 — `CategoryMappings` (`config/category-mappings.json`)

```json
{
  "mental-health": {
    "Condition": [
      { "system": "http://snomed.info/sct",          "codes": ["35489007", "13746004", "192080009"] },
      { "system": "http://hl7.org/fhir/sid/icd-10",  "codes": ["F32", "F33", "F41"] }
    ]
  }
}
```

The `Categorizer` looks up a resource's `code.coding[]` (or analogous) entries against this map.

### 6.5 — `Decision` and `Explanation` (PolicyEngine output)

```ts
type Decision = {
  outcome: "allow" | "deny" | "filter";
  matchedRule: { id: string; reason: string } | null;
  appliedConsent: { id: string; category: ConsentCategory; reason: string }[];
  transformations: Transformation[];
  explanation: Explanation;
};

type Explanation = {
  summary: string;                                                  // one human-readable line
  policy: { ruleId: string; reason: string } | null;
  consent: { restrictionId: string; reason: string }[];
  fieldsRemoved: string[];                                          // populated post-redaction
  fieldsTransformed: { field: string; transformation: string }[];
};
```

The PolicyEngine produces `transformations` and a partial Explanation. The Broker enriches `Explanation.fieldsRemoved` / `fieldsTransformed` after the Redactor reports back.

### 6.6 — `AuditRecord`

```ts
type AuditRecord = {
  id: string;                     // crypto.randomUUID(); also returned to caller as auditId
  timestamp: string;              // ISO-8601
  toolName: string;
  role: Role;
  purpose: Purpose;
  patientId: string;
  resourceType: ResourceType;
  fhirPath: string;
  outcome: "allow" | "deny" | "filter" | "not-found" | "error";
  matchedRuleIds: string[];
  appliedConsentIds: string[];
  fieldsRemoved: string[];
  fieldsTransformed: { field: string; transformation: string }[];
  error?: string;                 // present only on error
};
```

One row per tool invocation. JSONL on disk for v1.

### 6.7 — Tool response shape (returned to the LLM)

```json
{
  "outcome": "filter",
  "data": { "...filtered FHIR resource or null on deny..." },
  "explanation": {
    "summary": "Filtered for billing role: minimum-necessary fields only",
    "policy": { "ruleId": "billing-patient-fields", "reason": "Minimum-necessary for claims processing" },
    "consent": [],
    "fieldsRemoved": ["telecom", "address.line", "communication"],
    "fieldsTransformed": []
  },
  "auditId": "01JFXG0Y3M8Z7P..."
}
```

Serialized as a single text content block of `CallToolResult.content`, JSON-stringified.

## 7. Demo scenarios end-to-end

These traces double as acceptance criteria.

### 7.1 — Multi-agent split-view (`GetPatientSummary` on `mary-001`)

**Underlying FHIR Patient (returned by Prompt Opinion's FHIR backend):**

```json
{
  "resourceType": "Patient",
  "id": "mary-001",
  "name": [{ "family": "Hopkins", "given": ["Mary", "L"] }],
  "birthDate": "1972-04-18",
  "telecom": [{ "system": "phone", "value": "555-0142" }],
  "address": [{ "line": ["12 Oak Lane"], "city": "Boston", "postalCode": "02118" }],
  "communication": [{ "language": { "text": "en" }, "preferred": true }],
  "identifier": [{ "system": "MRN", "value": "MRN-44871" }]
}
```

**Per-agent outcomes:**

| Agent | Tool args | Rule matched | Outcome | Response data |
|---|---|---|---|---|
| Physician | `role=physician, purpose=treatment` | `physician-treatment-full` | `allow` | full resource |
| Billing | `role=billing, purpose=billing` | `billing-patient-fields` | `filter` | `id`, `name`, `birthDate`, `address.postalCode`, `identifier` |
| Research | `role=research, purpose=research` | `research-patient-deidentify` | `filter` | `id` (synthetic), `birthDate` (shifted), no name/telecom/address.line |
| Scheduling | `role=scheduling, purpose=patient-outreach` | `scheduling-contact-only` | `filter` | `id`, `name`, `telecom`, `communication` |

(Concrete example payloads — Billing, Research — are in section 7.4 below for reference.)

### 7.2 — Consent veto (`GetPatientConditions` on `mary-001`)

Mary's consent record (§6.3) restricts mental-health from `research` and `billing`.

FHIR returns a Bundle of `Condition` resources, including one with SNOMED `35489007` (Depression).

**As Research Agent:**

1. Tool call: `GetPatientConditions(patientId="mary-001", role="research", purpose="research")`.
2. Broker builds context: `{ resourceType: "Condition", role: "research", purpose: "research", patientId: "mary-001" }`.
3. PolicyEngine matches `research-condition-deidentify` (filter; redact identifying fields).
4. Consent: Mary's `mary-no-mh-research-billing` applies (deniedRoles includes `research`; effect `redact`).
5. FHIR fetch.
6. Redactor:
   - Applies the rule's `redactFields` transformations to each entry.
   - For each Condition entry, calls `Categorizer.categorize`. The depression entry returns `{"mental-health"}`. Consent overlay drops that entry.
7. Audit row written: `appliedConsentIds: ["mary-no-mh-research-billing"]`, `fieldsRemoved: ["entry[2]", "subject.display", ...]`.

Response (truncated):

```json
{
  "outcome": "filter",
  "data": { "resourceType": "Bundle", "entry": ["...non-mental-health conditions only..."] },
  "explanation": {
    "summary": "1 condition removed due to patient consent (mental-health restricted from research)",
    "policy": { "ruleId": "research-condition-deidentify", "reason": "Conditions allowed for research with de-identification" },
    "consent": [{ "restrictionId": "mary-no-mh-research-billing", "reason": "Patient withheld mental-health from research and billing per consent form 2024-11-03" }],
    "fieldsRemoved": ["entry[2]", "subject.display"],
    "fieldsTransformed": []
  },
  "auditId": "..."
}
```

**As Physician Agent:** matches `physician-condition-full` → allow → full bundle, no consent restriction fires (Mary's restriction does not deny `physician`).

### 7.3 — Default-deny

Any request that matches no rule → `outcome: "deny"`, `summary: "No policy authorizes this access"`, `matchedRuleIds: []`. Audit row written.

### 7.4 — Reference response payloads

**Billing agent / `GetPatientSummary`:**

```json
{
  "outcome": "filter",
  "data": {
    "resourceType": "Patient",
    "id": "mary-001",
    "name": [{ "family": "Hopkins", "given": ["Mary", "L"] }],
    "birthDate": "1972-04-18",
    "address": [{ "postalCode": "02118" }],
    "identifier": [{ "system": "MRN", "value": "MRN-44871" }]
  },
  "explanation": {
    "summary": "Filtered for billing role: minimum-necessary fields only",
    "policy": { "ruleId": "billing-patient-fields", "reason": "Minimum-necessary for claims processing" },
    "consent": [],
    "fieldsRemoved": ["telecom", "address.line", "address.city", "communication"],
    "fieldsTransformed": []
  },
  "auditId": "01JFXG0Y3M8Z7P..."
}
```

**Research agent / `GetPatientSummary`:**

```json
{
  "outcome": "filter",
  "data": {
    "resourceType": "Patient",
    "id": "syn-7f2c4a91",
    "birthDate": "1972-01-01",
    "identifier": [{ "system": "MRN", "value": "MRN-44871" }]
  },
  "explanation": {
    "summary": "De-identified for research use",
    "policy": { "ruleId": "research-patient-deidentify", "reason": "Safe-harbor de-identification for secondary use" },
    "consent": [],
    "fieldsRemoved": ["name", "telecom", "address.line"],
    "fieldsTransformed": [
      { "field": "id", "transformation": "synthetic-id" },
      { "field": "birthDate", "transformation": "shift-date" }
    ]
  },
  "auditId": "01JFXG0Y3M8ZA1..."
}
```

## 8. Error handling

Principle: **fail-secure**. When in doubt, deny.

| Failure | Behavior |
|---|---|
| LLM omits / mistypes `role` or `purpose` | zod rejects the call at the MCP SDK layer. No broker invocation, no audit row. |
| Patient not found (FHIR 404) | `outcome: "not-found"`, audit row written. |
| FHIR 5xx / network / timeout | `outcome: "error"`, generic `summary: "Backend unavailable"` returned. Real error string captured in `AuditRecord.error`, never in the response. Console-logged. |
| Malformed JSON config (policies / consent / category-mappings) at startup | Throw, do not boot. |
| Malformed JSON config detected on per-request reload | Broker returns `outcome: "deny"`, `summary: "Policy configuration error"`. Audit row written. Console-logged. Demo keeps running, but every request denies until file is fixed. |
| No matching rule | Default deny. `matchedRuleIds: []`. |
| Redactor throws on unexpected data shape | Catch in broker, return `outcome: "deny"`, `summary: "Redaction failed; data withheld"`. Never return partially-redacted data. |
| Audit-sink write fails | **v1: fail-open.** Console-log the error and proceed with the response. **Documented gap.** Real product would fail-closed (audit-must-succeed before any data leaves the broker). |
| Anything else escapes the broker | Top-level `try/catch` in `/mcp` returns JSON-RPC `-32603`. Existing behavior, unchanged. |

## 9. Testing strategy

### 9.1 — Test runner

`node:test` (built-in) + `tsx`. No new dependency. Add `npm run test` → `tsx --test '**/*.test.ts'`. Tests live alongside source as `*.test.ts`.

### 9.2 — Unit tests (pure logic)

| Component | Coverage |
|---|---|
| `PolicyEngine.evaluate` | Each demo persona's expected match. Wildcard matching. First-match-wins ordering. Default-deny when no rule matches. Consent overlay (`allow → filter`, `filter → deny`). |
| `Redactor.apply` | `allowFields` (whitelist), `redactFields` (blacklist), each `maskFields` mask kind, `denyIfCategory` integration with `Categorizer`. Reports `fieldsRemoved` / `fieldsTransformed` accurately. |
| `Categorizer` | Mental-health Condition → `{"mental-health"}`. Non-matching Condition → `{}`. Multiple categories on one resource. |
| `JsonFile*Repository` | Loads valid file. Throws on malformed file. Re-reads on subsequent calls (supports hot-edit during demo). |

### 9.3 — Broker integration test

One test file. Mocked `FhirClient`, in-memory repos and audit sink.

Cases:

1. **Allow path:** data flows through; audit written; explanation correct.
2. **Deny path:** FhirClient is **not called** (assert via spy); audit written; response has no data.
3. **Filter path:** FhirClient called; redactor applied; fields actually removed in output.
4. **Consent overlay:** filter rule + consent restriction → outcome tightens; fields/entries removed match consent.
5. **FHIR error:** outcome `error`; audit captures error string; response does not.
6. **Audit failure:** response still returns (fail-open behavior verified).

### 9.4 — End-to-end smoke test

One test that boots the Express app on a random port, POSTs a real JSON-RPC `tools/call` body to `/mcp` with stub upstream FHIR. Asserts:

- Response JSON-RPC shape.
- Tool response includes `outcome`, `data`, `explanation`, `auditId`.
- A row is appended to the audit JSONL file.

### 9.5 — Out of scope for v1

- Property-based / fuzz testing on the redactor.
- Load testing.
- Snapshot tests against real Prompt Opinion FHIR data (defer until stable test patients exist).

## 10. Suggested directory layout

```
D:\MediGate\
├── index.ts                          # existing; unchanged for v1 except minor imports
├── wiring.ts                          # NEW; constructs BrokerInstance singleton
├── broker.ts                          # NEW
├── schemas.ts                         # NEW; zod schemas for all data shapes
├── policy/
│   ├── policy-engine.ts               # NEW
│   ├── policy-repository.ts           # NEW; interface + JsonFile impl
├── consent/
│   ├── consent-repository.ts          # NEW
│   └── categorizer.ts                 # NEW
├── redactor.ts                        # NEW
├── audit/
│   └── audit-sink.ts                  # NEW; interface + JsonlFile impl
├── tools/
│   ├── index.ts                       # existing; re-exports
│   ├── FindPatientId.ts               # MODIFIED to route via Broker
│   ├── GetPatientSummary.ts           # NEW
│   └── GetPatientConditions.ts        # NEW
├── mcp-utilities.ts                   # MODIFIED; adds createMediGateResponse
├── fhir-client.ts                     # unchanged
├── fhir-utilities.ts                  # unchanged
├── mcp-constants.ts                   # unchanged
├── null-utilities.ts                  # unchanged
├── config/
│   ├── policies.json                  # NEW
│   ├── consent.json                   # NEW
│   └── category-mappings.json         # NEW
└── logs/
    └── audit.jsonl                    # NEW; created at runtime
```

The existing `tools/PatientAgeTool.ts` and `tools/PatientIdTool.ts` are replaced. The boilerplate's behavior (direct FHIR calls, no policy) is gone — every tool now routes via the Broker.

## 11. Migration notes for the post-MVP portal

When the portal is built, the following must remain stable so the v1 → v2 transition is purely an implementation swap:

- The schemas in §6 — `PolicyRule`, `ConsentRecord`, `ConsentRestriction`, `CategoryMappings`, `AuditRecord`. Treat them as the public API of the policy layer.
- The interfaces in §5 — `PolicyRepository`, `ConsentRepository`, `AuditSink`. v2 will write `PgPolicyRepository`, `PgConsentRepository`, `PgAuditSink` (or whatever DB) implementing the same interfaces.
- The wire-up in `index.ts` is the only place that decides which implementation is used. v2 changes `new JsonFile…` → `new Pg…`. Nothing else changes.

Things that will need work for v2 but are *not* in v1:

- Hot-reload of policies (file watcher or DB listen/notify), so the portal can push changes live.
- Multi-tenant rule partitioning (likely a `tenantId` on the broker context and on every rule).
- Signed/attested role+purpose (replace LLM-declared values with values verified against a signed token from Prompt Opinion).
- Audit fail-closed.
- A Categorizer with a real vocabulary (extending the JSON, or sourcing from a terminology service).

## 12. Known gaps and explicit non-goals

- **Trust model:** the LLM is the messenger for `role` and `purpose`. A misbehaving system prompt or jailbroken LLM can declare different values than the agent was configured for. v1 trusts the declaration; v2 attests it.
- **Audit fail-open** in v1 (see §8 / §5.7). Documented in code with a `// V1-LIMITATION: fail-open audit; production must fail-closed` comment in `audit-sink.ts`.
- **No hot-reload notification** — repos re-read per request. Editing the JSON during the demo just works, but there's no signal back to the operator that a reload happened.
- **Single global ruleset** — no tenant scoping.
- **Category vocabulary** is a stub. We ship `mental-health` and that's it for the demo.
- **No `GetPatientDemographics` redaction tool** in v1. Stretch.
- **Research agents lose follow-up reachability across `FindPatientId` → `GetPatientSummary`:** `FindPatientId` for a research agent returns the synthetic id (per the deidentify rule). The synthetic id is one-way; FHIR doesn't know it. Calling `GetPatientSummary` with that synthetic id will 404. The demo avoids this by feeding research agents the real patient id directly via the system prompt. v2 will add a deterministic synthetic-id resolver inside the broker.

---

End of spec.
