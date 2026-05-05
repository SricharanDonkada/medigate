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
    writeFileSync(
      path,
      JSON.stringify([
        {
          id: "r1",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]),
    );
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
    writeFileSync(
      path,
      JSON.stringify([
        {
          id: "r-a",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]),
    );
    const repo = new JsonFilePolicyRepository(path);
    const first = await repo.getRules();
    assert.equal(first[0]!.id, "r-a");

    writeFileSync(
      path,
      JSON.stringify([
        {
          id: "r-b",
          description: "",
          enabled: true,
          match: { role: "physician", purpose: "treatment", resourceType: "*" },
          decision: "allow",
          transformations: [],
          reason: "",
        },
      ]),
    );
    const second = await repo.getRules();
    assert.equal(second[0]!.id, "r-b");
  });
});
