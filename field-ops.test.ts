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
  it("descends into every array entry for path 'address.line'", () => {
    const obj = { address: [{ line: ["1 Oak"] }] };
    assert.equal(hasPath(obj, "address.line"), true);
  });
  it("returns false if no array entry has the field", () => {
    const obj = { address: [{ city: "Boston" }, { city: "Cambridge" }] };
    assert.equal(hasPath(obj, "address.line"), false);
  });
});
