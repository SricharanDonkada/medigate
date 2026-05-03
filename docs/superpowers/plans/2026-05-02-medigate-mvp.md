# MediGate MCP MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the policy-aware broker layer on top of the existing TypeScript MCP boilerplate (`D:\MediGate`), with three demo-ready tools and four agent personas wired through Prompt Opinion.

**Architecture:** A `Broker` singleton wraps the existing `FhirClientInstance`. Tools take `role` + `purpose` from LLM-driven args (zod-enum constrained), build a `BrokerContext`, and call `Broker.getResource` / `Broker.searchResource`. The broker runs `PolicyEngine` evaluation (with consent overlay), fetches FHIR if allowed, applies `Redactor` transformations, writes an `AuditSink` row, and returns `{ outcome, data, explanation, auditId }`. Repositories (`PolicyRepository`, `ConsentRepository`, `AuditSink`) are TypeScript interfaces with v1 file-backed implementations that the post-MVP web portal will swap for DB-backed implementations.

**Tech stack:** TypeScript + tsx (existing), zod 4 (existing), `@modelcontextprotocol/sdk` (existing), express (existing), axios (existing), `@smile-cdr/fhirts` (existing). **No new runtime dependencies** — we'll write a small `field-ops.ts` utility for dot-path field access instead of pulling in lodash. **Test runner:** `node:test` (built-in) via `tsx --test` — zero new deps.

**Spec:** `D:\MediGate\docs\superpowers\specs\2026-05-02-medigate-mvp-design.md`

**Pre-flight notes:**
- The project root is `D:\MediGate`. All paths in this plan are relative to that.
- The project is **not currently a git repo**. If you want commits to work, run `git init` once before starting Task 1. Otherwise skip the commit steps; nothing else changes.
- All commands assume PowerShell on Windows. Bash equivalents are noted where they differ.
- Run `npm install` once before Task 1 if `node_modules` is empty.

---

## File structure

**New files (create):**
```
schemas.ts                          — zod schemas + TS types for all data shapes
field-ops.ts                        — small dot-path get/set/unset helpers (no lodash)
broker.ts                           — orchestrator class
redactor.ts                         — applies transformations to FHIR payloads
wiring.ts                           — constructs the BrokerInstance singleton
policy/policy-engine.ts             — pure rule + consent evaluator
policy/policy-repository.ts         — interface + JsonFilePolicyRepository
consent/consent-repository.ts       — interface + JsonFileConsentRepository
consent/categorizer.ts              — maps a FHIR resource to ConsentCategory set
audit/audit-sink.ts                 — interface + JsonlFileAuditSink
tools/FindPatientId.ts              — replaces tools/PatientIdTool.ts
tools/GetPatientSummary.ts
tools/GetPatientConditions.ts
config/policies.json
config/consent.json
config/category-mappings.json
```

**New test files** (alongside source as `*.test.ts`): one per source file, plus an `e2e.test.ts` smoke test at the project root.

**Modify:**
- `package.json` — add `"test"` script.
- `mcp-utilities.ts` — add `createMediGateResponse` helper.
- `tools/index.ts` — re-export the three new tools.

**Delete:**
- `tools/PatientAgeTool.ts`
- `tools/PatientIdTool.ts`

---

## Tasks

### Task 1: Test infrastructure + working dir layout

**Files:**
- Modify: `D:\MediGate\package.json`
- Create: `D:\MediGate\logs\.gitkeep`

- [ ] **Step 1: Add the test npm script.**

  Open `package.json` and replace the `"test"` line:

  ```json
  "test": "tsx --test --test-reporter=spec"
  ```

  Final `"scripts"` block:

  ```json
  "scripts": {
    "start": "npx tsx index.ts",
    "test": "tsx --test --test-reporter=spec"
  }
  ```

- [ ] **Step 2: Make sure node finds tests recursively.**

  No config needed — Node's built-in test runner (Node 22+, which `tsx` proxies through) auto-discovers `*.test.ts` files starting from the current directory. Verify `node` version is ≥ 20.10:

  Run: `node --version`
  Expected: `v20.10.x` or higher (≥ v22 preferred). If lower, upgrade before continuing.

- [ ] **Step 3: Create `logs/` for the audit sink.**

  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\logs -Force | Out-Null
  New-Item -ItemType File -Path D:\MediGate\logs\.gitkeep | Out-Null
  ```

  Bash equivalent: `mkdir -p logs && touch logs/.gitkeep`

- [ ] **Step 4: Verify the empty test command runs cleanly.**

  Run: `npm test`
  Expected: tests command runs, finds no test files, exits with success ("0 tests"). If you see a non-zero exit when no tests exist, re-run after Task 2 lands the first test.

- [ ] **Step 5: Commit (skip if not in a git repo).**

  ```bash
  git add package.json logs/.gitkeep
  git commit -m "chore: add node:test runner via tsx + logs dir"
  ```

---

### Task 2: Schemas — zod schemas and TS types for all data shapes

**Files:**
- Create: `D:\MediGate\schemas.ts`
- Test: `D:\MediGate\schemas.test.ts`

- [ ] **Step 1: Write the failing test.**

  Create `schemas.test.ts`:

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import {
    PolicyRuleSchema,
    ConsentRecordSchema,
    CategoryMappingsSchema,
    RoleSchema,
    PurposeSchema,
  } from "./schemas";

  describe("RoleSchema", () => {
    it("accepts the four supported roles", () => {
      for (const role of ["physician", "billing", "research", "scheduling"]) {
        assert.equal(RoleSchema.parse(role), role);
      }
    });

    it("rejects an unknown role", () => {
      assert.throws(() => RoleSchema.parse("doctor"));
    });
  });

  describe("PurposeSchema", () => {
    it("accepts the five supported purposes", () => {
      for (const p of ["treatment", "billing", "prior-auth", "research", "patient-outreach"]) {
        assert.equal(PurposeSchema.parse(p), p);
      }
    });
  });

  describe("PolicyRuleSchema", () => {
    it("parses a valid rule with allowFields transformation", () => {
      const raw = {
        id: "billing-patient",
        description: "Billing demographics",
        enabled: true,
        match: { role: "billing", purpose: "billing", resourceType: "Patient" },
        decision: "filter",
        transformations: [{ kind: "allowFields", fields: ["id", "name"] }],
        reason: "Minimum-necessary",
      };
      const parsed = PolicyRuleSchema.parse(raw);
      assert.equal(parsed.id, "billing-patient");
      assert.equal(parsed.transformations[0].kind, "allowFields");
    });

    it("accepts wildcards in match block", () => {
      const raw = {
        id: "physician-all",
        description: "",
        enabled: true,
        match: { role: "physician", purpose: "treatment", resourceType: "*" },
        decision: "allow",
        transformations: [],
        reason: "",
      };
      assert.doesNotThrow(() => PolicyRuleSchema.parse(raw));
    });

    it("rejects an unknown transformation kind", () => {
      const raw = {
        id: "x",
        description: "",
        enabled: true,
        match: { role: "billing", purpose: "billing", resourceType: "Patient" },
        decision: "filter",
        transformations: [{ kind: "shrinkFields", fields: ["id"] }],
        reason: "",
      };
      assert.throws(() => PolicyRuleSchema.parse(raw));
    });
  });

  describe("ConsentRecordSchema", () => {
    it("parses a record with one redact restriction", () => {
      const raw = {
        patientId: "abc",
        restrictions: [{
          id: "r1",
          category: "mental-health",
          deniedRoles: ["research"],
          effect: "redact",
          reason: "Patient choice",
        }],
      };
      const parsed = ConsentRecordSchema.parse(raw);
      assert.equal(parsed.restrictions[0].deniedRoles?.[0], "research");
    });
  });

  describe("CategoryMappingsSchema", () => {
    it("parses a mapping for mental-health on Condition", () => {
      const raw = {
        "mental-health": {
          "Condition": [{ system: "http://snomed.info/sct", codes: ["35489007"] }],
        },
      };
      assert.doesNotThrow(() => CategoryMappingsSchema.parse(raw));
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure (module not found).**

  Run: `npx tsx --test --test-reporter=spec schemas.test.ts`
  Expected: error like `Cannot find module './schemas'`.

- [ ] **Step 3: Create `schemas.ts`.**

  ```ts
  import { z } from "zod";

  // ──────────────────────────────────────────────────────────────
  // Enums
  // ──────────────────────────────────────────────────────────────

  export const RoleSchema = z.enum([
    "physician",
    "billing",
    "research",
    "scheduling",
  ]);
  export type Role = z.infer<typeof RoleSchema>;

  export const PurposeSchema = z.enum([
    "treatment",
    "billing",
    "prior-auth",
    "research",
    "patient-outreach",
  ]);
  export type Purpose = z.infer<typeof PurposeSchema>;

  export const ResourceTypeSchema = z.enum([
    "Patient",
    "Condition",
    "Observation",
    "MedicationStatement",
    "Coverage",
  ]);
  export type ResourceType = z.infer<typeof ResourceTypeSchema>;

  export const ConsentCategorySchema = z.enum([
    "mental-health",
    "substance-use",
    "hiv-status",
    "genetic",
    "sensitive",
  ]);
  export type ConsentCategory = z.infer<typeof ConsentCategorySchema>;

  // ──────────────────────────────────────────────────────────────
  // Transformations
  // ──────────────────────────────────────────────────────────────

  export const TransformationSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("allowFields"), fields: z.array(z.string()) }),
    z.object({ kind: z.literal("redactFields"), fields: z.array(z.string()) }),
    z.object({
      kind: z.literal("maskFields"),
      fields: z.array(z.string()),
      mask: z.enum(["stars", "synthetic-id", "shift-date"]),
    }),
    z.object({
      kind: z.literal("denyIfCategory"),
      categories: z.array(ConsentCategorySchema),
    }),
  ]);
  export type Transformation = z.infer<typeof TransformationSchema>;

  // ──────────────────────────────────────────────────────────────
  // Policy rule (loaded from config/policies.json)
  // ──────────────────────────────────────────────────────────────

  const RoleOrWildcard = z.union([RoleSchema, z.literal("*")]);
  const PurposeOrWildcard = z.union([PurposeSchema, z.literal("*")]);
  const ResourceTypeOrWildcard = z.union([ResourceTypeSchema, z.literal("*")]);

  export const PolicyRuleSchema = z.object({
    id: z.string(),
    description: z.string(),
    enabled: z.boolean(),
    match: z.object({
      role: RoleOrWildcard,
      purpose: PurposeOrWildcard,
      resourceType: ResourceTypeOrWildcard,
    }),
    decision: z.enum(["allow", "deny", "filter"]),
    transformations: z.array(TransformationSchema),
    reason: z.string(),
  });
  export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

  export const PolicyRulesSchema = z.array(PolicyRuleSchema);
  export type PolicyRules = z.infer<typeof PolicyRulesSchema>;

  // ──────────────────────────────────────────────────────────────
  // Consent record (loaded from config/consent.json)
  // ──────────────────────────────────────────────────────────────

  export const ConsentRestrictionSchema = z.object({
    id: z.string(),
    category: ConsentCategorySchema,
    deniedRoles: z.array(RoleSchema).optional(),
    deniedPurposes: z.array(PurposeSchema).optional(),
    effect: z.enum(["deny", "redact"]),
    reason: z.string(),
  });
  export type ConsentRestriction = z.infer<typeof ConsentRestrictionSchema>;

  export const ConsentRecordSchema = z.object({
    patientId: z.string(),
    restrictions: z.array(ConsentRestrictionSchema),
  });
  export type ConsentRecord = z.infer<typeof ConsentRecordSchema>;

  export const ConsentRecordsSchema = z.array(ConsentRecordSchema);
  export type ConsentRecords = z.infer<typeof ConsentRecordsSchema>;

  // ──────────────────────────────────────────────────────────────
  // Category mappings (loaded from config/category-mappings.json)
  // ──────────────────────────────────────────────────────────────

  export const CodingMatchSchema = z.object({
    system: z.string(),
    codes: z.array(z.string()),
  });
  export type CodingMatch = z.infer<typeof CodingMatchSchema>;

  export const CategoryMappingsSchema = z.record(
    ConsentCategorySchema,
    z.record(ResourceTypeSchema, z.array(CodingMatchSchema)),
  );
  export type CategoryMappings = z.infer<typeof CategoryMappingsSchema>;

  // ──────────────────────────────────────────────────────────────
  // In-memory broker types (not loaded from disk)
  // ──────────────────────────────────────────────────────────────

  export type BrokerContext = {
    toolName: string;
    role: Role;
    purpose: Purpose;
    patientId: string;
    resourceType: ResourceType;
    fhirPath: string;
  };

  export type ExplanationPolicy = { ruleId: string; reason: string } | null;
  export type ExplanationConsent = { restrictionId: string; reason: string };
  export type ExplanationFieldTransform = {
    field: string;
    transformation: string;
  };

  export type Explanation = {
    summary: string;
    policy: ExplanationPolicy;
    consent: ExplanationConsent[];
    fieldsRemoved: string[];
    fieldsTransformed: ExplanationFieldTransform[];
  };

  export type Decision = {
    outcome: "allow" | "deny" | "filter";
    matchedRule: { id: string; reason: string } | null;
    appliedConsent: { id: string; category: ConsentCategory; reason: string }[];
    transformations: Transformation[];
    explanation: Explanation;
  };

  export type AuditRecord = {
    id: string;
    timestamp: string;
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
    fieldsTransformed: ExplanationFieldTransform[];
    error?: string;
  };

  export type BrokerResult<T> =
    | { outcome: "allow" | "filter"; data: T; explanation: Explanation; auditId: string }
    | { outcome: "deny"; explanation: Explanation; auditId: string }
    | { outcome: "not-found"; explanation: Explanation; auditId: string }
    | { outcome: "error"; explanation: Explanation; auditId: string };
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec schemas.test.ts`
  Expected: all describe blocks pass.

- [ ] **Step 5: Commit.**

  ```bash
  git add schemas.ts schemas.test.ts
  git commit -m "feat: zod schemas + TS types for all MediGate data shapes"
  ```

---

### Task 3: `field-ops.ts` — dot-path get/set/unset utilities

**Files:**
- Create: `D:\MediGate\field-ops.ts`
- Test: `D:\MediGate\field-ops.test.ts`

These small helpers replace lodash for our needs. Paths are dot-notation (`name.family`, `address.0.line`, or `address.line` for "all entries' line").

- [ ] **Step 1: Write the failing test.**

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import { unsetPath, setPath, hasPath } from "./field-ops";

  describe("unsetPath", () => {
    it("removes a top-level key", () => {
      const obj: Record<string, unknown> = { a: 1, b: 2 };
      unsetPath(obj, "a");
      assert.deepEqual(obj, { b: 2 });
    });

    it("removes a nested key", () => {
      const obj: Record<string, unknown> = { a: { b: { c: 3 } } };
      unsetPath(obj, "a.b.c");
      assert.deepEqual(obj, { a: { b: {} } });
    });

    it("descends into every array entry for path 'address.line'", () => {
      const obj = {
        address: [
          { line: ["1 Oak"], city: "Boston" },
          { line: ["2 Elm"], city: "Cambridge" },
        ],
      };
      unsetPath(obj, "address.line");
      assert.deepEqual(obj, {
        address: [{ city: "Boston" }, { city: "Cambridge" }],
      });
    });

    it("is a no-op on missing paths", () => {
      const obj = { a: 1 };
      assert.doesNotThrow(() => unsetPath(obj, "x.y.z"));
      assert.deepEqual(obj, { a: 1 });
    });
  });

  describe("setPath", () => {
    it("sets a top-level value", () => {
      const obj: Record<string, unknown> = { a: 1 };
      setPath(obj, "b", 2);
      assert.deepEqual(obj, { a: 1, b: 2 });
    });

    it("sets a nested value, creating intermediate objects", () => {
      const obj: Record<string, unknown> = {};
      setPath(obj, "a.b.c", 3);
      assert.deepEqual(obj, { a: { b: { c: 3 } } });
    });

    it("updates a value in every array entry for path 'address.line'", () => {
      const obj = {
        address: [{ line: ["1 Oak"] }, { line: ["2 Elm"] }],
      };
      setPath(obj, "address.line", ["MASKED"]);
      assert.deepEqual(obj, {
        address: [{ line: ["MASKED"] }, { line: ["MASKED"] }],
      });
    });
  });

  describe("hasPath", () => {
    it("returns true if the path resolves", () => {
      assert.equal(hasPath({ a: { b: 1 } }, "a.b"), true);
    });
    it("returns false if any segment is missing", () => {
      assert.equal(hasPath({ a: {} }, "a.b"), false);
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec field-ops.test.ts`
  Expected: `Cannot find module './field-ops'`.

- [ ] **Step 3: Create `field-ops.ts`.**

  ```ts
  // Dot-path field utilities for FHIR-shaped objects.
  // For paths that traverse an array, the operation applies to every entry.

  type Obj = Record<string, unknown>;

  function isObj(v: unknown): v is Obj {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  export function unsetPath(target: unknown, path: string): void {
    if (!isObj(target) && !Array.isArray(target)) return;
    const segments = path.split(".");
    walkUnset(target, segments);
  }

  function walkUnset(node: unknown, segments: string[]): void {
    if (segments.length === 0) return;
    const [head, ...rest] = segments;
    if (Array.isArray(node)) {
      for (const entry of node) walkUnset(entry, segments);
      return;
    }
    if (!isObj(node)) return;
    if (rest.length === 0) {
      delete node[head as string];
      return;
    }
    walkUnset(node[head as string], rest);
  }

  export function setPath(target: unknown, path: string, value: unknown): void {
    if (!isObj(target) && !Array.isArray(target)) return;
    const segments = path.split(".");
    walkSet(target, segments, value);
  }

  function walkSet(node: unknown, segments: string[], value: unknown): void {
    if (segments.length === 0) return;
    const [head, ...rest] = segments;
    if (Array.isArray(node)) {
      for (const entry of node) walkSet(entry, segments, value);
      return;
    }
    if (!isObj(node)) return;
    if (rest.length === 0) {
      node[head as string] = value;
      return;
    }
    if (!(head! in node)) node[head as string] = {};
    walkSet(node[head as string], rest, value);
  }

  export function hasPath(target: unknown, path: string): boolean {
    const segments = path.split(".");
    let node: unknown = target;
    for (const seg of segments) {
      if (!isObj(node)) return false;
      if (!(seg in node)) return false;
      node = node[seg];
    }
    return node !== undefined;
  }
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec field-ops.test.ts`
  Expected: all tests pass.

- [ ] **Step 5: Commit.**

  ```bash
  git add field-ops.ts field-ops.test.ts
  git commit -m "feat: dot-path field utilities for redactor"
  ```

---

### Task 4: `Categorizer` — maps a FHIR resource to ConsentCategory set

**Files:**
- Create: `D:\MediGate\consent\categorizer.ts`
- Test: `D:\MediGate\consent\categorizer.test.ts`

- [ ] **Step 1: Create the `consent/` directory.**

  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\consent -Force | Out-Null
  ```

- [ ] **Step 2: Write the failing test.**

  Create `consent/categorizer.test.ts`:

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import { Categorizer } from "./categorizer";
  import type { CategoryMappings } from "../schemas";

  const mappings: CategoryMappings = {
    "mental-health": {
      "Condition": [
        { system: "http://snomed.info/sct", codes: ["35489007"] },
        { system: "http://hl7.org/fhir/sid/icd-10", codes: ["F32"] },
      ],
    },
  };

  describe("Categorizer", () => {
    const cat = new Categorizer(mappings);

    it("returns mental-health for a depression Condition (SNOMED match)", () => {
      const condition = {
        resourceType: "Condition",
        code: { coding: [{ system: "http://snomed.info/sct", code: "35489007" }] },
      };
      const result = cat.categorize(condition);
      assert.deepEqual([...result], ["mental-health"]);
    });

    it("returns empty for a non-matching Condition", () => {
      const condition = {
        resourceType: "Condition",
        code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
      };
      assert.equal(cat.categorize(condition).size, 0);
    });

    it("returns empty for a resource with no code", () => {
      assert.equal(cat.categorize({ resourceType: "Condition" }).size, 0);
    });

    it("returns empty for a resource type not in the mapping", () => {
      const obs = {
        resourceType: "Observation",
        code: { coding: [{ system: "x", code: "y" }] },
      };
      assert.equal(cat.categorize(obs).size, 0);
    });
  });
  ```

- [ ] **Step 3: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec consent/categorizer.test.ts`
  Expected: `Cannot find module './categorizer'`.

- [ ] **Step 4: Create `consent/categorizer.ts`.**

  ```ts
  import type {
    CategoryMappings,
    ConsentCategory,
    ResourceType,
  } from "../schemas";

  type Coding = { system?: string; code?: string };
  type CodeableConcept = { coding?: Coding[] };
  type Codeable = { resourceType?: string; code?: CodeableConcept };

  export class Categorizer {
    constructor(private mappings: CategoryMappings) {}

    categorize(resource: unknown): Set<ConsentCategory> {
      const out = new Set<ConsentCategory>();
      const r = resource as Codeable;
      if (!r || typeof r !== "object" || !r.resourceType) return out;
      const codings = r.code?.coding ?? [];
      if (codings.length === 0) return out;

      for (const [category, byResource] of Object.entries(this.mappings)) {
        const forType = byResource[r.resourceType as ResourceType];
        if (!forType) continue;
        for (const match of forType) {
          for (const c of codings) {
            if (c.system === match.system && c.code && match.codes.includes(c.code)) {
              out.add(category as ConsentCategory);
              break;
            }
          }
          if (out.has(category as ConsentCategory)) break;
        }
      }
      return out;
    }
  }
  ```

- [ ] **Step 5: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec consent/categorizer.test.ts`
  Expected: all tests pass.

- [ ] **Step 6: Commit.**

  ```bash
  git add consent/categorizer.ts consent/categorizer.test.ts
  git commit -m "feat: Categorizer maps FHIR resources to ConsentCategory set"
  ```

---

### Task 5: `Redactor` — applies transformations to FHIR payloads

**Files:**
- Create: `D:\MediGate\redactor.ts`
- Test: `D:\MediGate\redactor.test.ts`

- [ ] **Step 1: Write the failing test.**

  Create `redactor.test.ts`:

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import { Redactor } from "./redactor";
  import { Categorizer } from "./consent/categorizer";
  import type { CategoryMappings, Transformation } from "./schemas";

  const mappings: CategoryMappings = {
    "mental-health": {
      "Condition": [{ system: "http://snomed.info/sct", codes: ["35489007"] }],
    },
  };
  const redactor = new Redactor(new Categorizer(mappings));

  const samplePatient = () => ({
    resourceType: "Patient",
    id: "p-001",
    name: [{ family: "Hopkins", given: ["Mary"] }],
    birthDate: "1972-04-18",
    telecom: [{ system: "phone", value: "555-0142" }],
    address: [{ line: ["12 Oak"], city: "Boston", postalCode: "02118" }],
  });

  describe("Redactor.allowFields", () => {
    it("keeps only listed fields and drops the rest", () => {
      const t: Transformation[] = [
        { kind: "allowFields", fields: ["resourceType", "id", "birthDate"] },
      ];
      const { data, fieldsRemoved } = redactor.apply(samplePatient(), t);
      assert.deepEqual(Object.keys(data!).sort(), ["birthDate", "id", "resourceType"]);
      assert.ok(fieldsRemoved.includes("name"));
      assert.ok(fieldsRemoved.includes("telecom"));
    });
  });

  describe("Redactor.redactFields", () => {
    it("removes the listed fields", () => {
      const t: Transformation[] = [{ kind: "redactFields", fields: ["telecom", "address"] }];
      const { data, fieldsRemoved } = redactor.apply(samplePatient(), t);
      assert.equal((data as Record<string, unknown>).telecom, undefined);
      assert.equal((data as Record<string, unknown>).address, undefined);
      assert.deepEqual(fieldsRemoved.sort(), ["address", "telecom"]);
    });

    it("removes nested fields with dot paths", () => {
      const t: Transformation[] = [{ kind: "redactFields", fields: ["address.line"] }];
      const { data, fieldsTransformed } = redactor.apply(samplePatient(), t);
      const addr = (data as { address: unknown[] }).address[0] as Record<string, unknown>;
      assert.equal(addr.line, undefined);
      assert.equal(addr.city, "Boston");
      assert.equal(fieldsTransformed.length, 0);
    });
  });

  describe("Redactor.maskFields", () => {
    it("masks an id with a deterministic synthetic id", () => {
      const t: Transformation[] = [{ kind: "maskFields", fields: ["id"], mask: "synthetic-id" }];
      const a = redactor.apply(samplePatient(), t);
      const b = redactor.apply(samplePatient(), t);
      const idA = (a.data as { id: string }).id;
      const idB = (b.data as { id: string }).id;
      assert.equal(idA, idB);
      assert.match(idA, /^syn-[0-9a-f]{8}$/);
      assert.equal(a.fieldsTransformed[0]?.transformation, "synthetic-id");
    });

    it("shifts a date deterministically", () => {
      const t: Transformation[] = [{ kind: "maskFields", fields: ["birthDate"], mask: "shift-date" }];
      const a = redactor.apply(samplePatient(), t);
      const b = redactor.apply(samplePatient(), t);
      const da = (a.data as { birthDate: string }).birthDate;
      const db = (b.data as { birthDate: string }).birthDate;
      assert.equal(da, db);
      assert.match(da, /^\d{4}-01-01$/);
      assert.notEqual(da, "1972-04-18");
    });

    it("stars a field", () => {
      const t: Transformation[] = [{ kind: "maskFields", fields: ["birthDate"], mask: "stars" }];
      const { data } = redactor.apply(samplePatient(), t);
      assert.equal((data as { birthDate: string }).birthDate, "***");
    });
  });

  describe("Redactor.denyIfCategory on a Bundle", () => {
    it("drops Condition entries matching a denied category", () => {
      const bundle = {
        resourceType: "Bundle",
        entry: [
          {
            resource: {
              resourceType: "Condition",
              id: "c1",
              code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] }, // diabetes
            },
          },
          {
            resource: {
              resourceType: "Condition",
              id: "c2",
              code: { coding: [{ system: "http://snomed.info/sct", code: "35489007" }] }, // depression
            },
          },
        ],
      };
      const t: Transformation[] = [{ kind: "denyIfCategory", categories: ["mental-health"] }];
      const { data, fieldsRemoved } = redactor.apply(bundle, t);
      const entries = (data as { entry: unknown[] }).entry;
      assert.equal(entries.length, 1);
      assert.equal(((entries[0] as { resource: { id: string } }).resource).id, "c1");
      assert.ok(fieldsRemoved.some((f) => f.startsWith("entry[")));
    });
  });

  describe("Redactor.denyIfCategory on a non-Bundle resource", () => {
    it("returns null when the resource itself matches a denied category", () => {
      const condition = {
        resourceType: "Condition",
        id: "c2",
        code: { coding: [{ system: "http://snomed.info/sct", code: "35489007" }] },
      };
      const t: Transformation[] = [{ kind: "denyIfCategory", categories: ["mental-health"] }];
      const { data } = redactor.apply(condition, t);
      assert.equal(data, null);
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec redactor.test.ts`
  Expected: `Cannot find module './redactor'`.

- [ ] **Step 3: Create `redactor.ts`.**

  ```ts
  import { createHash } from "node:crypto";
  import { unsetPath, setPath, hasPath } from "./field-ops";
  import type {
    ConsentCategory,
    ExplanationFieldTransform,
    Transformation,
  } from "./schemas";
  import { Categorizer } from "./consent/categorizer";

  const DEFAULT_SALT = "medigate-demo-salt-replace-me";
  const SALT = process.env["MEDIGATE_SYNTHETIC_SALT"] ?? DEFAULT_SALT;
  if (SALT === DEFAULT_SALT) {
    console.warn(
      "[MediGate] MEDIGATE_SYNTHETIC_SALT not set; using demo default. Do not deploy this way.",
    );
  }

  export type RedactorResult<T> = {
    data: T | null;
    fieldsRemoved: string[];
    fieldsTransformed: ExplanationFieldTransform[];
  };

  export class Redactor {
    constructor(private categorizer: Categorizer) {}

    apply<T>(payload: T, transformations: Transformation[]): RedactorResult<T> {
      let data: unknown = clone(payload);
      const fieldsRemoved: string[] = [];
      const fieldsTransformed: ExplanationFieldTransform[] = [];

      for (const t of transformations) {
        if (t.kind === "allowFields") {
          const removed = applyAllowList(data, t.fields);
          fieldsRemoved.push(...removed);
        } else if (t.kind === "redactFields") {
          for (const field of t.fields) {
            if (existsAtPath(data, field)) {
              unsetPath(data, field);
              fieldsRemoved.push(field);
            }
          }
        } else if (t.kind === "maskFields") {
          for (const field of t.fields) {
            if (!existsAtPath(data, field)) continue;
            applyMask(data, field, t.mask);
            fieldsTransformed.push({ field, transformation: t.mask });
          }
        } else if (t.kind === "denyIfCategory") {
          const result = applyDenyIfCategory(data, t.categories, this.categorizer);
          data = result.data;
          fieldsRemoved.push(...result.fieldsRemoved);
          if (data === null) break;
        }
      }

      return { data: data as T | null, fieldsRemoved, fieldsTransformed };
    }
  }

  function clone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
  }

  function existsAtPath(target: unknown, path: string): boolean {
    return hasPath(target, path);
  }

  function applyAllowList(target: unknown, allow: string[]): string[] {
    if (!target || typeof target !== "object" || Array.isArray(target)) return [];
    const obj = target as Record<string, unknown>;
    const allowed = new Set(allow);
    const removed: string[] = [];
    for (const key of Object.keys(obj)) {
      if (!allowed.has(key)) {
        delete obj[key];
        removed.push(key);
      }
    }
    return removed;
  }

  function applyMask(
    target: unknown,
    path: string,
    mask: "stars" | "synthetic-id" | "shift-date",
  ): void {
    const current = readPath(target, path);
    if (current === undefined) return;
    if (mask === "stars") {
      setPath(target, path, "***");
      return;
    }
    if (mask === "synthetic-id") {
      setPath(target, path, syntheticId(String(current)));
      return;
    }
    if (mask === "shift-date") {
      setPath(target, path, shiftDate(String(current)));
      return;
    }
  }

  function readPath(target: unknown, path: string): unknown {
    const segments = path.split(".");
    let node: unknown = target;
    for (const seg of segments) {
      if (!node || typeof node !== "object") return undefined;
      node = (node as Record<string, unknown>)[seg];
    }
    return node;
  }

  function syntheticId(realId: string): string {
    const h = createHash("sha256").update(realId + SALT).digest("hex");
    return `syn-${h.slice(0, 8)}`;
  }

  function shiftDate(value: string): string {
    const h = createHash("sha256").update(value + SALT).digest("hex");
    const offsetDays = parseInt(h.slice(0, 6), 16) % 365;
    const original = new Date(value);
    if (Number.isNaN(original.getTime())) return value;
    const shifted = new Date(original.getTime() + offsetDays * 86_400_000);
    const year = shifted.getUTCFullYear();
    return `${year}-01-01`;
  }

  function applyDenyIfCategory(
    target: unknown,
    categories: ConsentCategory[],
    categorizer: Categorizer,
  ): { data: unknown; fieldsRemoved: string[] } {
    if (!target || typeof target !== "object") {
      return { data: target, fieldsRemoved: [] };
    }
    const obj = target as Record<string, unknown>;
    const fieldsRemoved: string[] = [];

    if (obj["resourceType"] === "Bundle" && Array.isArray(obj["entry"])) {
      const entries = obj["entry"] as Array<{ resource?: unknown }>;
      const kept: typeof entries = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        const cats = categorizer.categorize(entry.resource);
        if (categories.some((c) => cats.has(c))) {
          fieldsRemoved.push(`entry[${i}]`);
        } else {
          kept.push(entry);
        }
      }
      obj["entry"] = kept;
      return { data: obj, fieldsRemoved };
    }

    const cats = categorizer.categorize(target);
    if (categories.some((c) => cats.has(c))) {
      return { data: null, fieldsRemoved: ["<entire-resource>"] };
    }
    return { data: obj, fieldsRemoved: [] };
  }
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec redactor.test.ts`
  Expected: all tests pass. The console will warn about `MEDIGATE_SYNTHETIC_SALT` — that warning is intentional and expected during tests.

- [ ] **Step 5: Commit.**

  ```bash
  git add redactor.ts redactor.test.ts
  git commit -m "feat: Redactor applies allowFields/redactFields/maskFields/denyIfCategory"
  ```

---

### Task 6: `PolicyEngine` — pure rule + consent evaluator

**Files:**
- Create: `D:\MediGate\policy\policy-engine.ts`
- Test: `D:\MediGate\policy\policy-engine.test.ts`

- [ ] **Step 1: Create the `policy/` directory.**

  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\policy -Force | Out-Null
  ```

- [ ] **Step 2: Write the failing test.**

  Create `policy/policy-engine.test.ts`:

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import { PolicyEngine } from "./policy-engine";
  import type {
    BrokerContext,
    ConsentRecord,
    PolicyRule,
  } from "../schemas";

  const ctx = (overrides: Partial<BrokerContext> = {}): BrokerContext => ({
    toolName: "GetPatientSummary",
    role: "billing",
    purpose: "billing",
    patientId: "p-001",
    resourceType: "Patient",
    fhirPath: "Patient/p-001",
    ...overrides,
  });

  const ruleAllowAll: PolicyRule = {
    id: "physician-all",
    description: "",
    enabled: true,
    match: { role: "physician", purpose: "treatment", resourceType: "*" },
    decision: "allow",
    transformations: [],
    reason: "treatment",
  };

  const ruleBillingFilter: PolicyRule = {
    id: "billing-filter",
    description: "",
    enabled: true,
    match: { role: "billing", purpose: "billing", resourceType: "Patient" },
    decision: "filter",
    transformations: [{ kind: "allowFields", fields: ["id", "name"] }],
    reason: "billing minimum-necessary",
  };

  const engine = new PolicyEngine();

  describe("PolicyEngine — rule matching", () => {
    it("matches the first applicable rule, top-down", () => {
      const decision = engine.evaluate(ctx(), [ruleAllowAll, ruleBillingFilter], null);
      assert.equal(decision.outcome, "filter");
      assert.equal(decision.matchedRule?.id, "billing-filter");
    });

    it("returns deny when no rule matches", () => {
      const decision = engine.evaluate(ctx({ role: "scheduling" }), [ruleBillingFilter], null);
      assert.equal(decision.outcome, "deny");
      assert.equal(decision.matchedRule, null);
      assert.equal(decision.explanation.summary, "No policy authorizes this access");
    });

    it("supports wildcard match", () => {
      const decision = engine.evaluate(ctx({ role: "physician", purpose: "treatment" }), [ruleAllowAll], null);
      assert.equal(decision.outcome, "allow");
    });

    it("ignores disabled rules", () => {
      const disabled = { ...ruleBillingFilter, enabled: false };
      const decision = engine.evaluate(ctx(), [disabled], null);
      assert.equal(decision.outcome, "deny");
    });
  });

  describe("PolicyEngine — consent overlay", () => {
    const consent: ConsentRecord = {
      patientId: "p-001",
      restrictions: [
        {
          id: "r1",
          category: "mental-health",
          deniedRoles: ["billing"],
          effect: "redact",
          reason: "patient choice",
        },
      ],
    };

    it("appends a denyIfCategory transformation when a redact restriction applies", () => {
      const decision = engine.evaluate(ctx(), [ruleBillingFilter], consent);
      assert.equal(decision.outcome, "filter");
      const last = decision.transformations[decision.transformations.length - 1];
      assert.equal(last?.kind, "denyIfCategory");
      assert.deepEqual(decision.appliedConsent.map((c) => c.id), ["r1"]);
    });

    it("forces deny when a deny-effect restriction applies, even on an allow rule", () => {
      const denyConsent: ConsentRecord = {
        patientId: "p-001",
        restrictions: [
          {
            id: "r-deny",
            category: "mental-health",
            deniedRoles: ["physician"],
            effect: "deny",
            reason: "absolute restriction",
          },
        ],
      };
      const decision = engine.evaluate(
        ctx({ role: "physician", purpose: "treatment" }),
        [ruleAllowAll],
        denyConsent,
      );
      assert.equal(decision.outcome, "deny");
    });

    it("does not apply a restriction whose deniedRoles excludes the request role", () => {
      const decision = engine.evaluate(
        ctx({ role: "physician", purpose: "treatment" }),
        [ruleAllowAll],
        consent,
      );
      assert.equal(decision.outcome, "allow");
      assert.equal(decision.appliedConsent.length, 0);
    });
  });
  ```

- [ ] **Step 3: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec policy/policy-engine.test.ts`
  Expected: `Cannot find module './policy-engine'`.

- [ ] **Step 4: Create `policy/policy-engine.ts`.**

  ```ts
  import type {
    BrokerContext,
    ConsentRecord,
    ConsentRestriction,
    Decision,
    Explanation,
    PolicyRule,
    Transformation,
  } from "../schemas";

  export class PolicyEngine {
    evaluate(
      ctx: BrokerContext,
      rules: PolicyRule[],
      consent: ConsentRecord | null,
    ): Decision {
      const matched = this.findFirstMatch(ctx, rules);
      const applicableRestrictions = this.applicableRestrictions(ctx, consent);

      if (!matched) {
        return this.denyDecision(
          "No policy authorizes this access",
          null,
          applicableRestrictions,
        );
      }

      // Hard consent deny overrides everything
      const hardDeny = applicableRestrictions.find((r) => r.effect === "deny");
      if (hardDeny) {
        return this.denyDecision(
          `Consent restriction \"${hardDeny.id}\" denies this access`,
          { id: matched.id, reason: matched.reason },
          applicableRestrictions,
        );
      }

      // Map rule decision to outcome
      if (matched.decision === "deny") {
        return this.denyDecision(
          `Rule \"${matched.id}\" denies this access`,
          { id: matched.id, reason: matched.reason },
          applicableRestrictions,
        );
      }

      // allow / filter — append redact-effect consent restrictions as denyIfCategory transformations
      const redactRestrictions = applicableRestrictions.filter((r) => r.effect === "redact");
      const consentTransforms: Transformation[] = redactRestrictions.length
        ? [{
            kind: "denyIfCategory",
            categories: [...new Set(redactRestrictions.map((r) => r.category))],
          }]
        : [];
      const transformations: Transformation[] = [
        ...matched.transformations,
        ...consentTransforms,
      ];
      const outcome: "allow" | "filter" = transformations.length === 0 ? "allow" : "filter";

      const explanation: Explanation = {
        summary: this.summary(outcome, matched, redactRestrictions),
        policy: { ruleId: matched.id, reason: matched.reason },
        consent: applicableRestrictions.map((r) => ({
          restrictionId: r.id,
          reason: r.reason,
        })),
        fieldsRemoved: [],
        fieldsTransformed: [],
      };

      return {
        outcome,
        matchedRule: { id: matched.id, reason: matched.reason },
        appliedConsent: applicableRestrictions.map((r) => ({
          id: r.id,
          category: r.category,
          reason: r.reason,
        })),
        transformations,
        explanation,
      };
    }

    private findFirstMatch(ctx: BrokerContext, rules: PolicyRule[]): PolicyRule | null {
      for (const rule of rules) {
        if (!rule.enabled) continue;
        if (rule.match.role !== "*" && rule.match.role !== ctx.role) continue;
        if (rule.match.purpose !== "*" && rule.match.purpose !== ctx.purpose) continue;
        if (
          rule.match.resourceType !== "*" &&
          rule.match.resourceType !== ctx.resourceType
        ) continue;
        return rule;
      }
      return null;
    }

    private applicableRestrictions(
      ctx: BrokerContext,
      consent: ConsentRecord | null,
    ): ConsentRestriction[] {
      if (!consent) return [];
      return consent.restrictions.filter((r) => {
        if (r.deniedRoles && !r.deniedRoles.includes(ctx.role)) return false;
        if (r.deniedPurposes && !r.deniedPurposes.includes(ctx.purpose)) return false;
        return true;
      });
    }

    private denyDecision(
      summary: string,
      policy: { ruleId: string; reason: string } | null,
      restrictions: ConsentRestriction[],
    ): Decision {
      return {
        outcome: "deny",
        matchedRule: policy ? { id: policy.ruleId, reason: policy.reason } : null,
        appliedConsent: restrictions.map((r) => ({
          id: r.id,
          category: r.category,
          reason: r.reason,
        })),
        transformations: [],
        explanation: {
          summary,
          policy,
          consent: restrictions.map((r) => ({
            restrictionId: r.id,
            reason: r.reason,
          })),
          fieldsRemoved: [],
          fieldsTransformed: [],
        },
      };
    }

    private summary(
      outcome: "allow" | "filter",
      rule: PolicyRule,
      redactRestrictions: ConsentRestriction[],
    ): string {
      if (redactRestrictions.length > 0) {
        return `Filtered by rule \"${rule.id}\" with consent restriction(s): ${redactRestrictions.map((r) => r.id).join(", ")}`;
      }
      if (outcome === "allow") return `Allowed by rule \"${rule.id}\": ${rule.reason}`;
      return `Filtered by rule \"${rule.id}\": ${rule.reason}`;
    }
  }
  ```

- [ ] **Step 5: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec policy/policy-engine.test.ts`
  Expected: all tests pass.

- [ ] **Step 6: Commit.**

  ```bash
  git add policy/policy-engine.ts policy/policy-engine.test.ts
  git commit -m "feat: PolicyEngine with first-match rules + consent overlay"
  ```

---

### Task 7: `PolicyRepository` — interface + JSON-file impl

**Files:**
- Create: `D:\MediGate\policy\policy-repository.ts`
- Test: `D:\MediGate\policy\policy-repository.test.ts`

- [ ] **Step 1: Write the failing test.**

  Create `policy/policy-repository.test.ts`:

  ```ts
  import { describe, it, before, after } from "node:test";
  import { strict as assert } from "node:assert";
  import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
  import { tmpdir } from "node:os";
  import { join } from "node:path";
  import { JsonFilePolicyRepository } from "./policy-repository";

  describe("JsonFilePolicyRepository", () => {
    let dir: string;
    let path: string;

    before(() => {
      dir = mkdtempSync(join(tmpdir(), "medigate-pol-"));
      path = join(dir, "policies.json");
    });

    after(() => rmSync(dir, { recursive: true, force: true }));

    it("loads a valid file", async () => {
      writeFileSync(path, JSON.stringify([
        {
          id: "r1",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]));
      const repo = new JsonFilePolicyRepository(path);
      const rules = await repo.getRules();
      assert.equal(rules.length, 1);
      assert.equal(rules[0]!.id, "r1");
    });

    it("throws on a malformed file", async () => {
      writeFileSync(path, JSON.stringify([{ id: "broken" }]));
      const repo = new JsonFilePolicyRepository(path);
      await assert.rejects(() => repo.getRules(), /policies\.json/);
    });

    it("re-reads on each call (hot edit during demo)", async () => {
      writeFileSync(path, JSON.stringify([
        {
          id: "r-a",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]));
      const repo = new JsonFilePolicyRepository(path);
      const first = await repo.getRules();
      assert.equal(first[0]!.id, "r-a");

      writeFileSync(path, JSON.stringify([
        {
          id: "r-b",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]));
      const second = await repo.getRules();
      assert.equal(second[0]!.id, "r-b");
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec policy/policy-repository.test.ts`
  Expected: `Cannot find module './policy-repository'`.

- [ ] **Step 3: Create `policy/policy-repository.ts`.**

  ```ts
  import { readFile } from "node:fs/promises";
  import { PolicyRulesSchema, type PolicyRule } from "../schemas";

  export interface PolicyRepository {
    getRules(): Promise<PolicyRule[]>;
  }

  export class JsonFilePolicyRepository implements PolicyRepository {
    constructor(private path: string) {}

    async getRules(): Promise<PolicyRule[]> {
      const raw = await readFile(this.path, "utf-8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(
          `Failed to parse JSON in ${this.path}: ${(err as Error).message}`,
        );
      }
      const validated = PolicyRulesSchema.safeParse(parsed);
      if (!validated.success) {
        throw new Error(
          `Schema validation failed for ${this.path}: ${validated.error.message}`,
        );
      }
      return validated.data;
    }
  }
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec policy/policy-repository.test.ts`
  Expected: all tests pass.

- [ ] **Step 5: Commit.**

  ```bash
  git add policy/policy-repository.ts policy/policy-repository.test.ts
  git commit -m "feat: JsonFilePolicyRepository with zod validation + hot reload"
  ```

---

### Task 8: `ConsentRepository` — interface + JSON-file impl

**Files:**
- Create: `D:\MediGate\consent\consent-repository.ts`
- Test: `D:\MediGate\consent\consent-repository.test.ts`

- [ ] **Step 1: Write the failing test.**

  Create `consent/consent-repository.test.ts`:

  ```ts
  import { describe, it, before, after } from "node:test";
  import { strict as assert } from "node:assert";
  import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
  import { tmpdir } from "node:os";
  import { join } from "node:path";
  import { JsonFileConsentRepository } from "./consent-repository";

  describe("JsonFileConsentRepository", () => {
    let dir: string;
    let path: string;

    before(() => {
      dir = mkdtempSync(join(tmpdir(), "medigate-con-"));
      path = join(dir, "consent.json");
    });

    after(() => rmSync(dir, { recursive: true, force: true }));

    it("returns the matching record", async () => {
      writeFileSync(path, JSON.stringify([
        {
          patientId: "p-1",
          restrictions: [{
            id: "r1",
            category: "mental-health",
            effect: "redact",
            reason: "x",
          }],
        },
      ]));
      const repo = new JsonFileConsentRepository(path);
      const record = await repo.getForPatient("p-1");
      assert.equal(record?.restrictions[0]?.id, "r1");
    });

    it("returns null when no record exists for the patient", async () => {
      writeFileSync(path, JSON.stringify([]));
      const repo = new JsonFileConsentRepository(path);
      const record = await repo.getForPatient("nope");
      assert.equal(record, null);
    });

    it("throws on a malformed file", async () => {
      writeFileSync(path, JSON.stringify([{ patientId: "x" }])); // missing restrictions
      const repo = new JsonFileConsentRepository(path);
      await assert.rejects(() => repo.getForPatient("x"), /consent\.json/);
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec consent/consent-repository.test.ts`
  Expected: `Cannot find module './consent-repository'`.

- [ ] **Step 3: Create `consent/consent-repository.ts`.**

  ```ts
  import { readFile } from "node:fs/promises";
  import { ConsentRecordsSchema, type ConsentRecord } from "../schemas";

  export interface ConsentRepository {
    getForPatient(patientId: string): Promise<ConsentRecord | null>;
  }

  export class JsonFileConsentRepository implements ConsentRepository {
    constructor(private path: string) {}

    async getForPatient(patientId: string): Promise<ConsentRecord | null> {
      const raw = await readFile(this.path, "utf-8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(
          `Failed to parse JSON in ${this.path}: ${(err as Error).message}`,
        );
      }
      const validated = ConsentRecordsSchema.safeParse(parsed);
      if (!validated.success) {
        throw new Error(
          `Schema validation failed for ${this.path}: ${validated.error.message}`,
        );
      }
      return validated.data.find((r) => r.patientId === patientId) ?? null;
    }
  }
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec consent/consent-repository.test.ts`
  Expected: all tests pass.

- [ ] **Step 5: Commit.**

  ```bash
  git add consent/consent-repository.ts consent/consent-repository.test.ts
  git commit -m "feat: JsonFileConsentRepository with zod validation"
  ```

---

### Task 9: `AuditSink` — interface + JSONL append-only impl

**Files:**
- Create: `D:\MediGate\audit\audit-sink.ts`
- Test: `D:\MediGate\audit\audit-sink.test.ts`

- [ ] **Step 1: Create `audit/` directory.**

  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\audit -Force | Out-Null
  ```

- [ ] **Step 2: Write the failing test.**

  Create `audit/audit-sink.test.ts`:

  ```ts
  import { describe, it, before, after } from "node:test";
  import { strict as assert } from "node:assert";
  import { mkdtempSync, readFileSync, rmSync } from "node:fs";
  import { tmpdir } from "node:os";
  import { join } from "node:path";
  import { JsonlFileAuditSink } from "./audit-sink";
  import type { AuditRecord } from "../schemas";

  const sampleEntry = (id: string): AuditRecord => ({
    id,
    timestamp: new Date().toISOString(),
    toolName: "GetPatientSummary",
    role: "billing",
    purpose: "billing",
    patientId: "p-001",
    resourceType: "Patient",
    fhirPath: "Patient/p-001",
    outcome: "filter",
    matchedRuleIds: ["billing-patient-fields"],
    appliedConsentIds: [],
    fieldsRemoved: ["telecom"],
    fieldsTransformed: [],
  });

  describe("JsonlFileAuditSink", () => {
    let dir: string;
    let path: string;

    before(() => {
      dir = mkdtempSync(join(tmpdir(), "medigate-audit-"));
      path = join(dir, "audit.jsonl");
    });

    after(() => rmSync(dir, { recursive: true, force: true }));

    it("appends records as one JSON object per line", async () => {
      const sink = new JsonlFileAuditSink(path);
      const id1 = await sink.record(sampleEntry("a"));
      const id2 = await sink.record(sampleEntry("b"));
      assert.equal(id1, "a");
      assert.equal(id2, "b");
      const lines = readFileSync(path, "utf-8").trim().split("\n");
      assert.equal(lines.length, 2);
      const obj1 = JSON.parse(lines[0]!);
      assert.equal(obj1.id, "a");
    });

    it("returns the entry id even when the file is unwritable (fail-open v1)", async () => {
      const sink = new JsonlFileAuditSink("/nonexistent/path/audit.jsonl");
      const returned = await sink.record(sampleEntry("c"));
      assert.equal(returned, "c");
    });
  });
  ```

- [ ] **Step 3: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec audit/audit-sink.test.ts`
  Expected: `Cannot find module './audit-sink'`.

- [ ] **Step 4: Create `audit/audit-sink.ts`.**

  ```ts
  import { appendFile } from "node:fs/promises";
  import type { AuditRecord } from "../schemas";

  export interface AuditSink {
    record(entry: AuditRecord): Promise<string>;
  }

  // V1-LIMITATION: This sink fails open. If the disk is full or the file is
  // unwritable, the response is still returned with the audit failure logged
  // to the console. Production behavior must fail-closed (audit-must-succeed
  // before any data leaves the broker).
  export class JsonlFileAuditSink implements AuditSink {
    constructor(private path: string) {}

    async record(entry: AuditRecord): Promise<string> {
      try {
        await appendFile(this.path, JSON.stringify(entry) + "\n", "utf-8");
      } catch (err) {
        console.error(
          `[MediGate] Failed to write audit record ${entry.id}: ${(err as Error).message}`,
        );
      }
      return entry.id;
    }
  }
  ```

- [ ] **Step 5: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec audit/audit-sink.test.ts`
  Expected: all tests pass. The "fail-open" test will print the console.error message — that's expected.

- [ ] **Step 6: Commit.**

  ```bash
  git add audit/audit-sink.ts audit/audit-sink.test.ts
  git commit -m "feat: JsonlFileAuditSink with documented v1 fail-open behavior"
  ```

---

### Task 10: `Broker` — orchestrator class

**Files:**
- Create: `D:\MediGate\broker.ts`
- Test: `D:\MediGate\broker.test.ts`

- [ ] **Step 1: Write the failing test.**

  Create `broker.test.ts`:

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import type { Request } from "express";
  import { Broker } from "./broker";
  import { PolicyEngine } from "./policy/policy-engine";
  import { Redactor } from "./redactor";
  import { Categorizer } from "./consent/categorizer";
  import type {
    AuditRecord,
    BrokerContext,
    CategoryMappings,
    ConsentRecord,
    PolicyRule,
  } from "./schemas";
  import type { PolicyRepository } from "./policy/policy-repository";
  import type { ConsentRepository } from "./consent/consent-repository";
  import type { AuditSink } from "./audit/audit-sink";

  // ── Fakes ──────────────────────────────────────────────────────────────

  class StubPolicyRepo implements PolicyRepository {
    constructor(private rules: PolicyRule[]) {}
    async getRules() { return this.rules; }
  }
  class StubConsentRepo implements ConsentRepository {
    constructor(private record: ConsentRecord | null) {}
    async getForPatient() { return this.record; }
  }
  class StubAuditSink implements AuditSink {
    public records: AuditRecord[] = [];
    async record(entry: AuditRecord) { this.records.push(entry); return entry.id; }
  }
  class StubFhirClient {
    public calls = 0;
    constructor(private payload: unknown) {}
    async read<T>(_req: Request, _path: string): Promise<T | null> {
      this.calls++;
      return this.payload as T;
    }
    async search<T>(_req: Request, _resourceType: string, _params: string[]): Promise<T | null> {
      this.calls++;
      return this.payload as T;
    }
  }

  const mappings: CategoryMappings = {
    "mental-health": {
      "Condition": [{ system: "http://snomed.info/sct", codes: ["35489007"] }],
    },
  };
  const dummyReq = {} as Request;

  const ctx: BrokerContext = {
    toolName: "GetPatientSummary",
    role: "billing",
    purpose: "billing",
    patientId: "p-001",
    resourceType: "Patient",
    fhirPath: "Patient/p-001",
  };

  const buildBroker = (overrides: {
    rules?: PolicyRule[];
    consent?: ConsentRecord | null;
    fhirPayload?: unknown;
  } = {}) => {
    const policyRepo = new StubPolicyRepo(overrides.rules ?? []);
    const consentRepo = new StubConsentRepo(overrides.consent ?? null);
    const fhir = new StubFhirClient(overrides.fhirPayload ?? null);
    const audit = new StubAuditSink();
    const broker = new Broker(
      fhir as never,
      policyRepo,
      consentRepo,
      new PolicyEngine(),
      new Redactor(new Categorizer(mappings)),
      audit,
    );
    return { broker, fhir, audit };
  };

  // ── Tests ──────────────────────────────────────────────────────────────

  describe("Broker.getResource", () => {
    it("default-denies when no rule matches; FHIR is NOT called", async () => {
      const { broker, fhir, audit } = buildBroker();
      const result = await broker.getResource(dummyReq, ctx);
      assert.equal(result.outcome, "deny");
      assert.equal(fhir.calls, 0);
      assert.equal(audit.records.length, 1);
      assert.equal(audit.records[0]!.outcome, "deny");
    });

    it("allow path: data flows through, audit written", async () => {
      const rule: PolicyRule = {
        id: "physician-all",
        description: "",
        enabled: true,
        match: { role: "physician", purpose: "treatment", resourceType: "*" },
        decision: "allow",
        transformations: [],
        reason: "",
      };
      const { broker, fhir, audit } = buildBroker({
        rules: [rule],
        fhirPayload: { resourceType: "Patient", id: "p-001", name: [{ family: "X" }] },
      });
      const result = await broker.getResource(dummyReq, {
        ...ctx,
        role: "physician",
        purpose: "treatment",
      });
      assert.equal(result.outcome, "allow");
      assert.equal(fhir.calls, 1);
      assert.equal(audit.records[0]!.outcome, "allow");
    });

    it("filter path: redactor removes fields, explanation reports them", async () => {
      const rule: PolicyRule = {
        id: "billing-min",
        description: "",
        enabled: true,
        match: { role: "billing", purpose: "billing", resourceType: "Patient" },
        decision: "filter",
        transformations: [{ kind: "allowFields", fields: ["resourceType", "id"] }],
        reason: "min necessary",
      };
      const { broker } = buildBroker({
        rules: [rule],
        fhirPayload: { resourceType: "Patient", id: "p-001", name: [{ family: "X" }] },
      });
      const result = await broker.getResource(dummyReq, ctx);
      assert.equal(result.outcome, "filter");
      if (result.outcome !== "filter") return;
      assert.equal((result.data as { name?: unknown }).name, undefined);
      assert.ok(result.explanation.fieldsRemoved.includes("name"));
    });

    it("returns not-found when FhirClient returns null", async () => {
      const rule: PolicyRule = {
        id: "physician-all",
        description: "",
        enabled: true,
        match: { role: "physician", purpose: "treatment", resourceType: "*" },
        decision: "allow",
        transformations: [],
        reason: "",
      };
      const { broker, audit } = buildBroker({ rules: [rule], fhirPayload: null });
      const result = await broker.getResource(dummyReq, {
        ...ctx,
        role: "physician",
        purpose: "treatment",
      });
      assert.equal(result.outcome, "not-found");
      assert.equal(audit.records[0]!.outcome, "not-found");
    });

    it("returns error and captures error string in audit only", async () => {
      class ThrowingFhir {
        async read() { throw new Error("FHIR went boom"); }
        async search() { throw new Error("FHIR went boom"); }
      }
      const audit = new StubAuditSink();
      const broker = new Broker(
        new ThrowingFhir() as never,
        new StubPolicyRepo([{
          id: "physician-all",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        }]),
        new StubConsentRepo(null),
        new PolicyEngine(),
        new Redactor(new Categorizer(mappings)),
        audit,
      );
      const result = await broker.getResource(dummyReq, {
        ...ctx,
        role: "physician",
        purpose: "treatment",
      });
      assert.equal(result.outcome, "error");
      assert.equal(result.explanation.summary, "Backend unavailable");
      assert.equal(audit.records[0]!.error, "FHIR went boom");
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec broker.test.ts`
  Expected: `Cannot find module './broker'`.

- [ ] **Step 3: Create `broker.ts`.**

  ```ts
  import { randomUUID } from "node:crypto";
  import type { Request } from "express";
  import type { FhirClient } from "./fhir-client";
  import type { PolicyRepository } from "./policy/policy-repository";
  import type { ConsentRepository } from "./consent/consent-repository";
  import type { AuditSink } from "./audit/audit-sink";
  import type { PolicyEngine } from "./policy/policy-engine";
  import type { Redactor } from "./redactor";
  import type {
    AuditRecord,
    BrokerContext,
    BrokerResult,
    Explanation,
  } from "./schemas";

  export class Broker {
    constructor(
      private fhirClient: FhirClient,
      private policyRepo: PolicyRepository,
      private consentRepo: ConsentRepository,
      private policyEngine: PolicyEngine,
      private redactor: Redactor,
      private auditSink: AuditSink,
    ) {}

    async getResource<T>(req: Request, ctx: BrokerContext): Promise<BrokerResult<T>> {
      return this.run<T>(ctx, () => this.fhirClient.read<T>(req, ctx.fhirPath));
    }

    async searchResource<T>(
      req: Request,
      ctx: BrokerContext & { searchParams: string[] },
    ): Promise<BrokerResult<T>> {
      const { searchParams, ...rest } = ctx;
      return this.run<T>(rest, () =>
        this.fhirClient.search(req, ctx.resourceType, searchParams) as Promise<T | null>,
      );
    }

    private async run<T>(
      ctx: BrokerContext,
      fetch: () => Promise<T | null>,
    ): Promise<BrokerResult<T>> {
      let configError: string | null = null;
      let rules: Awaited<ReturnType<PolicyRepository["getRules"]>> = [];
      let consent: Awaited<ReturnType<ConsentRepository["getForPatient"]>> = null;

      try {
        rules = await this.policyRepo.getRules();
      } catch (err) {
        configError = `Policy configuration error: ${(err as Error).message}`;
      }
      if (!configError && ctx.patientId) {
        try {
          consent = await this.consentRepo.getForPatient(ctx.patientId);
        } catch (err) {
          configError = `Consent configuration error: ${(err as Error).message}`;
        }
      }

      if (configError) {
        return await this.finishDeny(ctx, "Policy configuration error", configError);
      }

      const decision = this.policyEngine.evaluate(ctx, rules, consent);

      if (decision.outcome === "deny") {
        return await this.finish<T>({
          ctx,
          outcome: "deny",
          data: null,
          decision,
        });
      }

      let raw: T | null;
      try {
        raw = await fetch();
      } catch (err) {
        return await this.finishError<T>(ctx, decision.explanation, err as Error);
      }

      if (raw === null || raw === undefined) {
        return await this.finishNotFound<T>(ctx, decision.explanation);
      }

      let redacted;
      try {
        redacted = this.redactor.apply<T>(raw, decision.transformations);
      } catch (err) {
        console.error(`[MediGate] Redactor failed: ${(err as Error).message}`);
        return await this.finishDeny(ctx, "Redaction failed; data withheld");
      }

      if (redacted.data === null) {
        return await this.finish<T>({
          ctx,
          outcome: "deny",
          data: null,
          decision: {
            ...decision,
            outcome: "deny",
            explanation: {
              ...decision.explanation,
              summary: "Denied by consent (entire resource matches restricted category)",
              fieldsRemoved: redacted.fieldsRemoved,
              fieldsTransformed: redacted.fieldsTransformed,
            },
          },
        });
      }

      return await this.finish<T>({
        ctx,
        outcome: decision.outcome,
        data: redacted.data,
        decision: {
          ...decision,
          explanation: {
            ...decision.explanation,
            fieldsRemoved: redacted.fieldsRemoved,
            fieldsTransformed: redacted.fieldsTransformed,
          },
        },
      });
    }

    private async finish<T>(args: {
      ctx: BrokerContext;
      outcome: "allow" | "filter" | "deny";
      data: T | null;
      decision: ReturnType<PolicyEngine["evaluate"]>;
    }): Promise<BrokerResult<T>> {
      const auditId = randomUUID();
      const audit: AuditRecord = {
        id: auditId,
        timestamp: new Date().toISOString(),
        toolName: args.ctx.toolName,
        role: args.ctx.role,
        purpose: args.ctx.purpose,
        patientId: args.ctx.patientId,
        resourceType: args.ctx.resourceType,
        fhirPath: args.ctx.fhirPath,
        outcome: args.outcome,
        matchedRuleIds: args.decision.matchedRule ? [args.decision.matchedRule.id] : [],
        appliedConsentIds: args.decision.appliedConsent.map((c) => c.id),
        fieldsRemoved: args.decision.explanation.fieldsRemoved,
        fieldsTransformed: args.decision.explanation.fieldsTransformed,
      };
      await this.auditSink.record(audit);

      if (args.outcome === "deny") {
        return { outcome: "deny", explanation: args.decision.explanation, auditId };
      }
      return {
        outcome: args.outcome,
        data: args.data!,
        explanation: args.decision.explanation,
        auditId,
      };
    }

    private async finishDeny(
      ctx: BrokerContext,
      summary: string,
      detail?: string,
    ): Promise<BrokerResult<never>> {
      const auditId = randomUUID();
      const explanation: Explanation = {
        summary,
        policy: null,
        consent: [],
        fieldsRemoved: [],
        fieldsTransformed: [],
      };
      const audit: AuditRecord = {
        id: auditId,
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        role: ctx.role,
        purpose: ctx.purpose,
        patientId: ctx.patientId,
        resourceType: ctx.resourceType,
        fhirPath: ctx.fhirPath,
        outcome: "deny",
        matchedRuleIds: [],
        appliedConsentIds: [],
        fieldsRemoved: [],
        fieldsTransformed: [],
        ...(detail ? { error: detail } : {}),
      };
      await this.auditSink.record(audit);
      return { outcome: "deny", explanation, auditId };
    }

    private async finishNotFound<T>(
      ctx: BrokerContext,
      decisionExplanation: Explanation,
    ): Promise<BrokerResult<T>> {
      const auditId = randomUUID();
      const explanation: Explanation = {
        ...decisionExplanation,
        summary: "Patient not found",
      };
      const audit: AuditRecord = {
        id: auditId,
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        role: ctx.role,
        purpose: ctx.purpose,
        patientId: ctx.patientId,
        resourceType: ctx.resourceType,
        fhirPath: ctx.fhirPath,
        outcome: "not-found",
        matchedRuleIds: [],
        appliedConsentIds: [],
        fieldsRemoved: [],
        fieldsTransformed: [],
      };
      await this.auditSink.record(audit);
      return { outcome: "not-found", explanation, auditId };
    }

    private async finishError<T>(
      ctx: BrokerContext,
      decisionExplanation: Explanation,
      err: Error,
    ): Promise<BrokerResult<T>> {
      const auditId = randomUUID();
      console.error(`[MediGate] FHIR error for ${ctx.fhirPath}: ${err.message}`);
      const explanation: Explanation = {
        ...decisionExplanation,
        summary: "Backend unavailable",
      };
      const audit: AuditRecord = {
        id: auditId,
        timestamp: new Date().toISOString(),
        toolName: ctx.toolName,
        role: ctx.role,
        purpose: ctx.purpose,
        patientId: ctx.patientId,
        resourceType: ctx.resourceType,
        fhirPath: ctx.fhirPath,
        outcome: "error",
        matchedRuleIds: [],
        appliedConsentIds: [],
        fieldsRemoved: [],
        fieldsTransformed: [],
        error: err.message,
      };
      await this.auditSink.record(audit);
      return { outcome: "error", explanation, auditId };
    }
  }
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec broker.test.ts`
  Expected: all tests pass. The "FHIR went boom" test will print a console.error — that's expected.

- [ ] **Step 5: Commit.**

  ```bash
  git add broker.ts broker.test.ts
  git commit -m "feat: Broker orchestrator with audit + fail-secure error handling"
  ```

---

### Task 11: `createMediGateResponse` helper

**Files:**
- Modify: `D:\MediGate\mcp-utilities.ts`
- Test: `D:\MediGate\mcp-utilities.test.ts`

- [ ] **Step 1: Write the failing test.**

  Create `mcp-utilities.test.ts`:

  ```ts
  import { describe, it } from "node:test";
  import { strict as assert } from "node:assert";
  import { McpUtilities } from "./mcp-utilities";
  import type { BrokerResult } from "./schemas";

  describe("createMediGateResponse", () => {
    it("formats a filter result as a single text content block", () => {
      const result: BrokerResult<{ id: string }> = {
        outcome: "filter",
        data: { id: "p-001" },
        explanation: {
          summary: "ok",
          policy: null,
          consent: [],
          fieldsRemoved: ["x"],
          fieldsTransformed: [],
        },
        auditId: "uuid-1",
      };
      const r = McpUtilities.createMediGateResponse(result);
      assert.equal(r.content.length, 1);
      assert.equal(r.content[0]!.type, "text");
      const parsed = JSON.parse((r.content[0] as { text: string }).text);
      assert.equal(parsed.outcome, "filter");
      assert.equal(parsed.data.id, "p-001");
      assert.equal(parsed.auditId, "uuid-1");
      assert.equal(r.isError, false);
    });

    it("marks deny / not-found / error results as isError=true", () => {
      const denyResult: BrokerResult<unknown> = {
        outcome: "deny",
        explanation: { summary: "no", policy: null, consent: [], fieldsRemoved: [], fieldsTransformed: [] },
        auditId: "uuid-2",
      };
      const r = McpUtilities.createMediGateResponse(denyResult);
      assert.equal(r.isError, true);
      const parsed = JSON.parse((r.content[0] as { text: string }).text);
      assert.equal(parsed.data, null);
    });
  });
  ```

- [ ] **Step 2: Run test — expect failure.**

  Run: `npx tsx --test --test-reporter=spec mcp-utilities.test.ts`
  Expected: `createMediGateResponse is not a function`.

- [ ] **Step 3: Modify `mcp-utilities.ts`.**

  Replace its contents with:

  ```ts
  import { CallToolResult } from "@modelcontextprotocol/sdk/types";
  import type { BrokerResult } from "./schemas";

  export const McpUtilities = {
    createTextResponse: (
      text: string,
      options: { isError: boolean } = { isError: false },
    ): CallToolResult => {
      return {
        content: [{ type: "text", text }],
        isError: options.isError,
      };
    },

    createMediGateResponse: <T>(result: BrokerResult<T>): CallToolResult => {
      const isError =
        result.outcome === "deny" ||
        result.outcome === "not-found" ||
        result.outcome === "error";

      const body =
        result.outcome === "allow" || result.outcome === "filter"
          ? {
              outcome: result.outcome,
              data: result.data,
              explanation: result.explanation,
              auditId: result.auditId,
            }
          : {
              outcome: result.outcome,
              data: null,
              explanation: result.explanation,
              auditId: result.auditId,
            };

      return {
        content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
        isError,
      };
    },
  };
  ```

- [ ] **Step 4: Run test — expect pass.**

  Run: `npx tsx --test --test-reporter=spec mcp-utilities.test.ts`
  Expected: all tests pass.

- [ ] **Step 5: Commit.**

  ```bash
  git add mcp-utilities.ts mcp-utilities.test.ts
  git commit -m "feat: createMediGateResponse helper for tool handlers"
  ```

---

### Task 12: Config files — policies, consent, category mappings

**Files:**
- Create: `D:\MediGate\config\policies.json`
- Create: `D:\MediGate\config\consent.json`
- Create: `D:\MediGate\config\category-mappings.json`

- [ ] **Step 1: Create `config/` directory.**

  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\config -Force | Out-Null
  ```

- [ ] **Step 2: Create `config/policies.json` with the demo rule set.**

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
        {
          "kind": "allowFields",
          "fields": ["resourceType", "id", "name", "birthDate", "address", "identifier"]
        },
        {
          "kind": "redactFields",
          "fields": ["address.line", "address.city"]
        }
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
        { "kind": "redactFields", "fields": ["name", "telecom", "address.line", "address.city"] },
        { "kind": "maskFields", "fields": ["id"], "mask": "synthetic-id" },
        { "kind": "maskFields", "fields": ["birthDate"], "mask": "shift-date" }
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
        {
          "kind": "allowFields",
          "fields": ["resourceType", "id", "name", "telecom", "communication"]
        }
      ],
      "reason": "Minimum-necessary for appointment outreach"
    },
    {
      "id": "physician-condition-full",
      "description": "Physicians get full conditions for treatment",
      "enabled": true,
      "match": { "role": "physician", "purpose": "treatment", "resourceType": "Condition" },
      "decision": "allow",
      "transformations": [],
      "reason": "Full clinical access for treatment"
    },
    {
      "id": "research-condition-deidentify",
      "description": "Research agents see conditions but with identifying fields stripped",
      "enabled": true,
      "match": { "role": "research", "purpose": "research", "resourceType": "Condition" },
      "decision": "filter",
      "transformations": [
        { "kind": "redactFields", "fields": ["subject.display", "recorder", "asserter", "note"] }
      ],
      "reason": "Conditions allowed for research with de-identification"
    },
    {
      "id": "billing-condition-codes",
      "description": "Billing agents see condition codes only (for ICD lookup)",
      "enabled": true,
      "match": { "role": "billing", "purpose": "billing", "resourceType": "Condition" },
      "decision": "filter",
      "transformations": [
        { "kind": "allowFields", "fields": ["resourceType", "id", "code", "subject", "clinicalStatus"] }
      ],
      "reason": "Condition codes required for claims; identifying narrative is not"
    }
  ]
  ```

- [ ] **Step 3: Create `config/consent.json` with the demo consent record.**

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

- [ ] **Step 4: Create `config/category-mappings.json`.**

  ```json
  {
    "mental-health": {
      "Condition": [
        { "system": "http://snomed.info/sct", "codes": ["35489007", "13746004", "192080009"] },
        { "system": "http://hl7.org/fhir/sid/icd-10", "codes": ["F32", "F33", "F41"] }
      ]
    }
  }
  ```

- [ ] **Step 5: Sanity-check by parsing through the schemas.**

  Create a one-off scratch script `scripts/validate-config.ts`:

  ```ts
  import { readFileSync } from "node:fs";
  import {
    PolicyRulesSchema,
    ConsentRecordsSchema,
    CategoryMappingsSchema,
  } from "../schemas";

  const policies = JSON.parse(readFileSync("config/policies.json", "utf-8"));
  const consent = JSON.parse(readFileSync("config/consent.json", "utf-8"));
  const cats = JSON.parse(readFileSync("config/category-mappings.json", "utf-8"));

  PolicyRulesSchema.parse(policies);
  ConsentRecordsSchema.parse(consent);
  CategoryMappingsSchema.parse(cats);
  console.log("All config files validated.");
  ```

  Run:
  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\scripts -Force | Out-Null
  ```
  ...then save the script above to `scripts/validate-config.ts` and run:
  ```
  npx tsx scripts/validate-config.ts
  ```
  Expected: `All config files validated.`

- [ ] **Step 6: Commit.**

  ```bash
  git add config scripts/validate-config.ts
  git commit -m "feat: demo config (policies, consent, category mappings) + validator"
  ```

---

### Task 13: `wiring.ts` — BrokerInstance singleton

**Files:**
- Create: `D:\MediGate\wiring.ts`

This module is the single seam where v1 file-backed implementations are chosen. The post-MVP portal swap is a one-file change here.

- [ ] **Step 1: Create `wiring.ts`.**

  ```ts
  import { readFileSync } from "node:fs";
  import { Broker } from "./broker";
  import { FhirClientInstance } from "./fhir-client";
  import { JsonFilePolicyRepository } from "./policy/policy-repository";
  import { JsonFileConsentRepository } from "./consent/consent-repository";
  import { JsonlFileAuditSink } from "./audit/audit-sink";
  import { PolicyEngine } from "./policy/policy-engine";
  import { Redactor } from "./redactor";
  import { Categorizer } from "./consent/categorizer";
  import { CategoryMappingsSchema } from "./schemas";

  function loadCategoryMappings(path: string) {
    const raw = JSON.parse(readFileSync(path, "utf-8"));
    return CategoryMappingsSchema.parse(raw);
  }

  const policyRepo   = new JsonFilePolicyRepository("./config/policies.json");
  const consentRepo  = new JsonFileConsentRepository("./config/consent.json");
  const categorizer  = new Categorizer(loadCategoryMappings("./config/category-mappings.json"));
  const redactor     = new Redactor(categorizer);
  const policyEngine = new PolicyEngine();
  const auditSink    = new JsonlFileAuditSink("./logs/audit.jsonl");

  export const BrokerInstance = new Broker(
    FhirClientInstance,
    policyRepo,
    consentRepo,
    policyEngine,
    redactor,
    auditSink,
  );
  ```

- [ ] **Step 2: Verify the module loads cleanly.**

  Run: `npx tsx -e "import('./wiring').then(() => console.log('wiring OK'))"`
  Expected: prints `wiring OK` (with the `MEDIGATE_SYNTHETIC_SALT` warning above it). If `category-mappings.json` is missing or malformed, this will throw — which is the intended fail-fast behavior at startup.

- [ ] **Step 3: Commit.**

  ```bash
  git add wiring.ts
  git commit -m "feat: wiring module constructs BrokerInstance singleton"
  ```

---

### Task 14: `FindPatientId` tool (replaces `PatientIdTool.ts`)

**Files:**
- Create: `D:\MediGate\tools\FindPatientId.ts`

- [ ] **Step 1: Write the new tool.**

  ```ts
  import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
  import { Request } from "express";
  import { z } from "zod";
  import { fhirR4 } from "@smile-cdr/fhirts";
  import { IMcpTool } from "../IMcpTool";
  import { McpUtilities } from "../mcp-utilities";
  import { BrokerInstance } from "../wiring";
  import { RoleSchema, PurposeSchema } from "../schemas";

  class FindPatientIdTool implements IMcpTool {
    registerTool(server: McpServer, req: Request) {
      server.registerTool(
        "FindPatientId",
        {
          description:
            "Finds a patient id given a first name and (optional) last name. Goes through MediGate policy enforcement.",
          inputSchema: {
            firstName: z.string().describe("The patient's first name").nonempty(),
            lastName: z
              .string()
              .describe("The patient's last name. Optional.")
              .optional(),
            role: RoleSchema.describe(
              "The agent's role. Must be set per the agent's system prompt.",
            ),
            purpose: PurposeSchema.describe(
              "The purpose of this access. Must be set per the agent's system prompt.",
            ),
          },
        },
        async ({ firstName, lastName, role, purpose }) => {
          const params = [`given=${encodeURIComponent(firstName)}`];
          if (lastName) params.push(`family=${encodeURIComponent(lastName)}`);

          const result = await BrokerInstance.searchResource<fhirR4.Bundle>(req, {
            toolName: "FindPatientId",
            role,
            purpose,
            patientId: "<search>",
            resourceType: "Patient",
            fhirPath: `Patient?${params.join("&")}`,
            searchParams: params,
          });

          if (result.outcome !== "allow" && result.outcome !== "filter") {
            return McpUtilities.createMediGateResponse(result);
          }

          const bundle = result.data;
          const entries = bundle.entry?.filter((e) => !!e.resource) ?? [];
          if (entries.length === 0) {
            return McpUtilities.createMediGateResponse({
              outcome: "not-found",
              explanation: {
                ...result.explanation,
                summary: "No patient could be found with that name",
              },
              auditId: result.auditId,
            });
          }
          if (entries.length > 1) {
            return McpUtilities.createMediGateResponse({
              outcome: "deny",
              explanation: {
                ...result.explanation,
                summary: "Multiple patients matched. Provide more details.",
              },
              auditId: result.auditId,
            });
          }
          const id = (entries[0]!.resource as fhirR4.Patient).id ?? null;
          return McpUtilities.createMediGateResponse({
            outcome: result.outcome,
            data: { id },
            explanation: result.explanation,
            auditId: result.auditId,
          });
        },
      );
    }
  }

  export const FindPatientIdInstance = new FindPatientIdTool();
  ```

- [ ] **Step 2: Commit.**

  ```bash
  git add tools/FindPatientId.ts
  git commit -m "feat: FindPatientId tool routed through Broker"
  ```

---

### Task 15: `GetPatientSummary` tool

**Files:**
- Create: `D:\MediGate\tools\GetPatientSummary.ts`

- [ ] **Step 1: Write the tool.**

  ```ts
  import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
  import { Request } from "express";
  import { fhirR4 } from "@smile-cdr/fhirts";
  import { IMcpTool } from "../IMcpTool";
  import { McpUtilities } from "../mcp-utilities";
  import { BrokerInstance } from "../wiring";
  import { RoleSchema, PurposeSchema } from "../schemas";
  import { z } from "zod";

  class GetPatientSummaryTool implements IMcpTool {
    registerTool(server: McpServer, req: Request) {
      server.registerTool(
        "GetPatientSummary",
        {
          description:
            "Returns a patient resource shaped per the caller's role and purpose. Filters/redacts/de-identifies via MediGate.",
          inputSchema: {
            patientId: z.string().describe("The id of the patient.").nonempty(),
            role: RoleSchema.describe(
              "The agent's role. Must be set per the agent's system prompt.",
            ),
            purpose: PurposeSchema.describe(
              "The purpose of this access. Must be set per the agent's system prompt.",
            ),
          },
        },
        async ({ patientId, role, purpose }) => {
          const result = await BrokerInstance.getResource<fhirR4.Patient>(req, {
            toolName: "GetPatientSummary",
            role,
            purpose,
            patientId,
            resourceType: "Patient",
            fhirPath: `Patient/${patientId}`,
          });
          return McpUtilities.createMediGateResponse(result);
        },
      );
    }
  }

  export const GetPatientSummaryInstance = new GetPatientSummaryTool();
  ```

- [ ] **Step 2: Commit.**

  ```bash
  git add tools/GetPatientSummary.ts
  git commit -m "feat: GetPatientSummary tool routed through Broker"
  ```

---

### Task 16: `GetPatientConditions` tool

**Files:**
- Create: `D:\MediGate\tools\GetPatientConditions.ts`

- [ ] **Step 1: Write the tool.**

  ```ts
  import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
  import { Request } from "express";
  import { fhirR4 } from "@smile-cdr/fhirts";
  import { IMcpTool } from "../IMcpTool";
  import { McpUtilities } from "../mcp-utilities";
  import { BrokerInstance } from "../wiring";
  import { RoleSchema, PurposeSchema } from "../schemas";
  import { z } from "zod";

  class GetPatientConditionsTool implements IMcpTool {
    registerTool(server: McpServer, req: Request) {
      server.registerTool(
        "GetPatientConditions",
        {
          description:
            "Returns the patient's Condition bundle, filtered/redacted via MediGate. Patient consent restrictions (e.g., mental-health redaction) are applied here.",
          inputSchema: {
            patientId: z.string().describe("The id of the patient.").nonempty(),
            role: RoleSchema.describe(
              "The agent's role. Must be set per the agent's system prompt.",
            ),
            purpose: PurposeSchema.describe(
              "The purpose of this access. Must be set per the agent's system prompt.",
            ),
          },
        },
        async ({ patientId, role, purpose }) => {
          const params = [`patient=${encodeURIComponent(patientId)}`];
          const result = await BrokerInstance.searchResource<fhirR4.Bundle>(req, {
            toolName: "GetPatientConditions",
            role,
            purpose,
            patientId,
            resourceType: "Condition",
            fhirPath: `Condition?${params.join("&")}`,
            searchParams: params,
          });
          return McpUtilities.createMediGateResponse(result);
        },
      );
    }
  }

  export const GetPatientConditionsInstance = new GetPatientConditionsTool();
  ```

- [ ] **Step 2: Commit.**

  ```bash
  git add tools/GetPatientConditions.ts
  git commit -m "feat: GetPatientConditions tool routed through Broker"
  ```

---

### Task 17: Replace `tools/index.ts` and delete the old tools

**Files:**
- Modify: `D:\MediGate\tools\index.ts`
- Delete: `D:\MediGate\tools\PatientAgeTool.ts`
- Delete: `D:\MediGate\tools\PatientIdTool.ts`

- [ ] **Step 1: Replace `tools/index.ts`.**

  ```ts
  import { FindPatientIdInstance } from "./FindPatientId";
  import { GetPatientSummaryInstance } from "./GetPatientSummary";
  import { GetPatientConditionsInstance } from "./GetPatientConditions";

  export {
    FindPatientIdInstance,
    GetPatientSummaryInstance,
    GetPatientConditionsInstance,
  };
  ```

- [ ] **Step 2: Delete the old tools.**

  ```powershell
  Remove-Item D:\MediGate\tools\PatientAgeTool.ts -Force
  Remove-Item D:\MediGate\tools\PatientIdTool.ts -Force
  ```

- [ ] **Step 3: Verify the server still imports cleanly.**

  Run: `npx tsx -e "import('./index.ts').then(() => console.log('index OK'))"`
  Expected: prints `index OK` (with the salt warning above it). The Express app starts listening — kill it with Ctrl+C after the line prints.

  Note: This command keeps the server running because `app.listen` keeps the event loop alive. If you don't want the server to run as a side effect of import, use:
  ```powershell
  npx tsx -e "import('./tools/index.ts').then(() => console.log('tools index OK'))"
  ```
  Expected: prints `tools index OK` and exits.

- [ ] **Step 4: Run all tests to confirm nothing regressed.**

  Run: `npm test`
  Expected: every test from Tasks 2–11 passes. Output ends with the green `pass` count from the spec reporter.

- [ ] **Step 5: Commit.**

  ```bash
  git add tools/index.ts
  git rm tools/PatientAgeTool.ts tools/PatientIdTool.ts
  git commit -m "refactor: replace old tools with MediGate-routed equivalents"
  ```

  (If not in a git repo, just stage that the deletes and edits happened.)

---

### Task 18: End-to-end smoke test

**Files:**
- Create: `D:\MediGate\e2e.test.ts`
- Create: `D:\MediGate\test-fixtures\fhir-stub.ts`

This test boots a stub FHIR server on a random port, points the existing `FhirClient` at it via the `x-fhir-server-url` header, posts a JSON-RPC `tools/call` to `/mcp`, and asserts the broker pipeline ran end-to-end (response shape correct, audit log row written).

- [ ] **Step 1: Create the FHIR stub.**

  ```powershell
  New-Item -ItemType Directory -Path D:\MediGate\test-fixtures -Force | Out-Null
  ```

  Create `test-fixtures/fhir-stub.ts`:

  ```ts
  import { createServer, type Server } from "node:http";

  const PATIENT = {
    resourceType: "Patient",
    id: "demo-patient-mary-001",
    name: [{ family: "Hopkins", given: ["Mary", "L"] }],
    birthDate: "1972-04-18",
    telecom: [{ system: "phone", value: "555-0142" }],
    address: [{ line: ["12 Oak Lane"], city: "Boston", postalCode: "02118" }],
    communication: [{ language: { text: "en" }, preferred: true }],
    identifier: [{ system: "MRN", value: "MRN-44871" }],
  };

  export function startFhirStub(): Promise<{ url: string; close: () => Promise<void>; server: Server }> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.url?.startsWith("/Patient/demo-patient-mary-001")) {
          res.end(JSON.stringify(PATIENT));
          return;
        }
        if (req.url?.startsWith("/Patient?")) {
          res.end(JSON.stringify({ resourceType: "Bundle", entry: [{ resource: PATIENT }] }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ resourceType: "OperationOutcome" }));
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        resolve({
          url: `http://127.0.0.1:${port}`,
          close: () =>
            new Promise<void>((r) => {
              server.close(() => r());
            }),
          server,
        });
      });
    });
  }
  ```

- [ ] **Step 2: Write the smoke test.**

  Create `e2e.test.ts`:

  ```ts
  import { describe, it, before, after } from "node:test";
  import { strict as assert } from "node:assert";
  import { existsSync, readFileSync, mkdirSync } from "node:fs";
  import { startFhirStub } from "./test-fixtures/fhir-stub";

  // Boot the real Express app on a random port.
  // We can't import `index.ts` directly because it calls app.listen at module
  // top-level. Instead we replicate the wiring inline against a fresh Express
  // app so we can choose the port.

  describe("MediGate end-to-end smoke", () => {
    let fhir: Awaited<ReturnType<typeof startFhirStub>>;
    let mcpUrl: string;
    let httpServer: import("node:http").Server;

    before(async () => {
      mkdirSync("./logs", { recursive: true });
      fhir = await startFhirStub();

      // Lazy-import after env is set so wiring picks up the configured paths
      const { default: express } = await import("express");
      const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp");
      const { StreamableHTTPServerTransport } = await import(
        "@modelcontextprotocol/sdk/server/streamableHttp"
      );
      const tools = await import("./tools");
      const { default: cors } = await import("cors");

      const app = express();
      app.use(cors());
      app.use(express.json());
      app.post("/mcp", async (req, res) => {
        try {
          const server = new McpServer({ name: "Test", version: "0.0.0" }, { capabilities: {} });
          for (const t of Object.values(tools)) {
            (t as { registerTool: (s: unknown, r: unknown) => void }).registerTool(server, req);
          }
          const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
          res.on("close", () => {
            transport.close();
            server.close();
          });
          await server.connect(transport);
          await transport.handleRequest(req, res, req.body);
        } catch (e) {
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

    it("billing GetPatientSummary returns a filtered Patient", async () => {
      const body = {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "GetPatientSummary",
          arguments: {
            patientId: "demo-patient-mary-001",
            role: "billing",
            purpose: "billing",
          },
        },
      };
      const res = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "x-fhir-server-url": fhir.url,
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      // Streamable HTTP transport returns either JSON or SSE; parse permissively
      const json = parseEither(text);
      const inner = json.result.content[0].text;
      const parsed = JSON.parse(inner);
      assert.equal(parsed.outcome, "filter");
      assert.equal(parsed.data.resourceType, "Patient");
      assert.equal(parsed.data.telecom, undefined); // filtered out
      assert.ok(typeof parsed.auditId === "string");

      // Audit log was written
      assert.ok(existsSync("./logs/audit.jsonl"));
      const last = readFileSync("./logs/audit.jsonl", "utf-8")
        .trim()
        .split("\n")
        .pop()!;
      const auditRow = JSON.parse(last);
      assert.equal(auditRow.outcome, "filter");
      assert.equal(auditRow.toolName, "GetPatientSummary");
    });
  });

  function parseEither(text: string): { result: { content: { text: string }[] } } {
    if (text.startsWith("{")) return JSON.parse(text);
    // SSE: find the line starting with "data: "
    const dataLine = text.split("\n").find((l) => l.startsWith("data:"));
    if (!dataLine) throw new Error(`Unexpected response body: ${text}`);
    return JSON.parse(dataLine.slice("data:".length).trim());
  }
  ```

- [ ] **Step 3: Run the test.**

  Run: `npx tsx --test --test-reporter=spec e2e.test.ts`
  Expected: the test passes. The audit log gains one new line. Console will show the salt warning and any expected `[MediGate]` messages.

- [ ] **Step 4: Run the full test suite once more.**

  Run: `npm test`
  Expected: all tests across all files pass.

- [ ] **Step 5: Commit.**

  ```bash
  git add e2e.test.ts test-fixtures
  git commit -m "test: end-to-end smoke for MediGate broker pipeline"
  ```

---

## Self-review

I checked this plan against the spec section-by-section and found everything covered:

| Spec section | Implementation task |
|---|---|
| §4 Architecture, §5.1 Broker | Task 10 |
| §5.2 PolicyEngine | Task 6 |
| §5.3 PolicyRepository | Task 7 |
| §5.4 ConsentRepository | Task 8 |
| §5.5 Redactor | Task 5 |
| §5.6 Categorizer | Task 4 |
| §5.7 AuditSink | Task 9 |
| §5.8 Tools | Tasks 14–16 |
| §5.9 Wiring | Task 13 |
| §5.10 Synthetic-id / shifted-date semantics | Task 5 (Redactor) |
| §6 Data shapes (zod) | Task 2 |
| §6.2/6.3/6.4 Demo configs | Task 12 |
| §6.7 Tool response shape | Task 11 (`createMediGateResponse`) |
| §7 Demo scenarios | Verified by Task 18 (end-to-end) and Task 10 broker tests |
| §8 Error handling — zod | Task 14–16 (`zod.enum` in tool schemas) |
| §8 not-found / FHIR error / config error / redactor error | Task 10 broker tests |
| §8 Audit fail-open | Task 9 (with V1-LIMITATION comment + test) |
| §9 Testing strategy | Each TDD task + Task 18 |
| §10 Directory layout | Tasks 4, 6, 8, 9, 12 (subfolders), 14–17 (tools) |

The synthetic-id reachability gap (§12 of the spec — research `FindPatientId` returns a non-resolvable id) is not a code task; it's a known limitation, surfaced by Task 14 returning the masked id when policy matches `research-patient-deidentify`. Demo script feeds research agents the real id directly per the spec.

No placeholders found. Type names consistent across tasks (`BrokerContext`, `BrokerResult`, `PolicyRule`, `ConsentRecord`, `Decision`, `Explanation`, `AuditRecord`, `Transformation`).

---

## Execution choice

Plan complete and saved to `D:\MediGate\docs\superpowers\plans\2026-05-02-medigate-mvp.md`.

**Two execution options:**

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task and review between tasks. Best for keeping the main context window clean across an 18-task build.

**2. Inline Execution** — Tasks run in this session using `executing-plans`, in batches with checkpoints for review. Faster turnaround, larger context footprint.

**Which approach?**
