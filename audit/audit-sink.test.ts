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
