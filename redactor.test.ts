import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { Redactor } from "./redactor";
import { Categorizer } from "./consent/categorizer";
import type { CategoryMappings, Transformation } from "./schemas";

const mappings: CategoryMappings = {
  "mental-health": {
    Condition: [{ system: "http://snomed.info/sct", codes: ["35489007"] }],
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
    const t: Transformation[] = [
      { kind: "redactFields", fields: ["telecom", "address"] },
    ];
    const { data, fieldsRemoved } = redactor.apply(samplePatient(), t);
    assert.equal((data as Record<string, unknown>)["telecom"], undefined);
    assert.equal((data as Record<string, unknown>)["address"], undefined);
    assert.deepEqual(fieldsRemoved.sort(), ["address", "telecom"]);
  });

  it("removes nested fields with dot paths", () => {
    const t: Transformation[] = [{ kind: "redactFields", fields: ["address.line"] }];
    const { data, fieldsTransformed } = redactor.apply(samplePatient(), t);
    const addr = (data as { address: unknown[] }).address[0] as Record<string, unknown>;
    assert.equal(addr["line"], undefined);
    assert.equal(addr["city"], "Boston");
    assert.equal(fieldsTransformed.length, 0);
  });
});

describe("Redactor.maskFields", () => {
  it("masks an id with a deterministic synthetic id", () => {
    const t: Transformation[] = [
      { kind: "maskFields", fields: ["id"], mask: "synthetic-id" },
    ];
    const a = redactor.apply(samplePatient(), t);
    const b = redactor.apply(samplePatient(), t);
    const idA = (a.data as { id: string }).id;
    const idB = (b.data as { id: string }).id;
    assert.equal(idA, idB);
    assert.match(idA, /^syn-[0-9a-f]{8}$/);
    assert.equal(a.fieldsTransformed[0]?.transformation, "synthetic-id");
  });

  it("shifts a date deterministically", () => {
    const t: Transformation[] = [
      { kind: "maskFields", fields: ["birthDate"], mask: "shift-date" },
    ];
    const a = redactor.apply(samplePatient(), t);
    const b = redactor.apply(samplePatient(), t);
    const da = (a.data as { birthDate: string }).birthDate;
    const db = (b.data as { birthDate: string }).birthDate;
    assert.equal(da, db);
    assert.match(da, /^\d{4}-01-01$/);
    assert.notEqual(da, "1972-04-18");
  });

  it("stars a field", () => {
    const t: Transformation[] = [
      { kind: "maskFields", fields: ["birthDate"], mask: "stars" },
    ];
    const { data } = redactor.apply(samplePatient(), t);
    assert.equal((data as { birthDate: string }).birthDate, "***");
  });
});

describe("Redactor on a search Bundle", () => {
  const samplePatientBundle = () => ({
    resourceType: "Bundle",
    type: "searchset",
    total: 1,
    link: [{ relation: "self", url: "https://example/Patient?given=Mary" }],
    entry: [
      {
        resource: {
          resourceType: "Patient",
          id: "p-001",
          name: [{ family: "Hopkins", given: ["Mary"] }],
          birthDate: "1972-04-18",
          telecom: [{ system: "phone", value: "555-0142" }],
          gender: "female",
        },
      },
    ],
  });

  it("allowFields preserves the Bundle wrapper and applies per-entry", () => {
    const t: Transformation[] = [
      {
        kind: "allowFields",
        fields: ["resourceType", "id", "name", "birthDate", "gender"],
      },
    ];
    const { data } = redactor.apply(samplePatientBundle(), t);
    const bundle = data as {
      resourceType: string;
      total: number;
      entry: Array<{ resource: Record<string, unknown> }>;
    };
    assert.equal(bundle.resourceType, "Bundle");
    assert.equal(bundle.entry.length, 1);
    const patient = bundle.entry[0]!.resource;
    assert.deepEqual(Object.keys(patient).sort(), [
      "birthDate",
      "gender",
      "id",
      "name",
      "resourceType",
    ]);
  });

  it("redactFields applies per-entry, not on the wrapper", () => {
    const t: Transformation[] = [{ kind: "redactFields", fields: ["telecom"] }];
    const { data, fieldsRemoved } = redactor.apply(samplePatientBundle(), t);
    const bundle = data as {
      entry: Array<{ resource: Record<string, unknown> }>;
    };
    assert.equal(bundle.entry[0]!.resource["telecom"], undefined);
    assert.equal(bundle.entry[0]!.resource["name"] !== undefined, true);
    assert.deepEqual(fieldsRemoved, ["telecom"]);
  });

  it("maskFields applies per-entry", () => {
    const t: Transformation[] = [
      { kind: "maskFields", fields: ["birthDate"], mask: "stars" },
    ];
    const { data, fieldsTransformed } = redactor.apply(samplePatientBundle(), t);
    const bundle = data as {
      entry: Array<{ resource: Record<string, unknown> }>;
    };
    assert.equal(bundle.entry[0]!.resource["birthDate"], "***");
    assert.equal(fieldsTransformed.length, 1);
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
            code: { coding: [{ system: "http://snomed.info/sct", code: "44054006" }] },
          },
        },
        {
          resource: {
            resourceType: "Condition",
            id: "c2",
            code: { coding: [{ system: "http://snomed.info/sct", code: "35489007" }] },
          },
        },
      ],
    };
    const t: Transformation[] = [
      { kind: "denyIfCategory", categories: ["mental-health"] },
    ];
    const { data, fieldsRemoved } = redactor.apply(bundle, t);
    const entries = (data as { entry: unknown[] }).entry;
    assert.equal(entries.length, 1);
    assert.equal((entries[0] as { resource: { id: string } }).resource.id, "c1");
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
    const t: Transformation[] = [
      { kind: "denyIfCategory", categories: ["mental-health"] },
    ];
    const { data } = redactor.apply(condition, t);
    assert.equal(data, null);
  });
});
