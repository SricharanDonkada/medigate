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
      explanation: {
        summary: "no",
        policy: null,
        consent: [],
        fieldsRemoved: [],
        fieldsTransformed: [],
      },
      auditId: "uuid-2",
    };
    const r = McpUtilities.createMediGateResponse(denyResult);
    assert.equal(r.isError, true);
    const parsed = JSON.parse((r.content[0] as { text: string }).text);
    assert.equal(parsed.data, null);
  });
});
