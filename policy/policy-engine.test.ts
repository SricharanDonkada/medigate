import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { PolicyEngine } from "./policy-engine";
import type { BrokerContext, ConsentRecord, PolicyRule } from "../schemas";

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
    const decision = engine.evaluate(
      ctx({ role: "scheduling" }),
      [ruleBillingFilter],
      null,
    );
    assert.equal(decision.outcome, "deny");
    assert.equal(decision.matchedRule, null);
    assert.equal(decision.explanation.summary, "No policy authorizes this access");
  });

  it("supports wildcard match", () => {
    const decision = engine.evaluate(
      ctx({ role: "physician", purpose: "treatment" }),
      [ruleAllowAll],
      null,
    );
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
    assert.deepEqual(
      decision.appliedConsent.map((c) => c.id),
      ["r1"],
    );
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
