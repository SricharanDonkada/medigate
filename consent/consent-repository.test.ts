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
    writeFileSync(
      path,
      JSON.stringify([
        {
          patientId: "p-1",
          restrictions: [
            {
              id: "r1",
              category: "mental-health",
              effect: "redact",
              reason: "x",
            },
          ],
        },
      ]),
    );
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
