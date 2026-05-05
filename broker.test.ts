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
  async getRules() {
    return this.rules;
  }
}
class StubConsentRepo implements ConsentRepository {
  constructor(private record: ConsentRecord | null) {}
  async getForPatient() {
    return this.record;
  }
}
class StubAuditSink implements AuditSink {
  public records: AuditRecord[] = [];
  async record(entry: AuditRecord) {
    this.records.push(entry);
    return entry.id;
  }
}
class StubFhirClient {
  public calls = 0;
  constructor(private payload: unknown) {}
  async read<T>(_req: Request, _path: string): Promise<T | null> {
    this.calls++;
    return this.payload as T;
  }
  async search<T>(
    _req: Request,
    _resourceType: string,
    _params: string[],
  ): Promise<T | null> {
    this.calls++;
    return this.payload as T;
  }
}

const mappings: CategoryMappings = {
  "mental-health": {
    Condition: [{ system: "http://snomed.info/sct", codes: ["35489007"] }],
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

const buildBroker = (
  overrides: {
    rules?: PolicyRule[];
    consent?: ConsentRecord | null;
    fhirPayload?: unknown;
  } = {},
) => {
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
      async read() {
        throw new Error("FHIR went boom");
      }
      async search() {
        throw new Error("FHIR went boom");
      }
    }
    const audit = new StubAuditSink();
    const broker = new Broker(
      new ThrowingFhir() as never,
      new StubPolicyRepo([
        {
          id: "physician-all",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]),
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
