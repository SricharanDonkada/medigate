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
