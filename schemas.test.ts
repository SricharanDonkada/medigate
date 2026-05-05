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
    for (const p of [
      "treatment",
      "billing",
      "prior-auth",
      "research",
      "patient-outreach",
    ]) {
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
    assert.equal(parsed.transformations[0]!.kind, "allowFields");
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
      restrictions: [
        {
          id: "r1",
          category: "mental-health",
          deniedRoles: ["research"],
          effect: "redact",
          reason: "Patient choice",
        },
      ],
    };
    const parsed = ConsentRecordSchema.parse(raw);
    assert.equal(parsed.restrictions[0]!.deniedRoles?.[0], "research");
  });
});

describe("CategoryMappingsSchema", () => {
  it("parses a mapping for mental-health on Condition", () => {
    const raw = {
      "mental-health": {
        Condition: [{ system: "http://snomed.info/sct", codes: ["35489007"] }],
      },
    };
    assert.doesNotThrow(() => CategoryMappingsSchema.parse(raw));
  });
});
