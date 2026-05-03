// Dot-path field utilities for FHIR-shaped objects.
// For paths that traverse an array, the operation applies to every entry.

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function unsetPath(target: unknown, path: string): void {
  if (!isObj(target) && !Array.isArray(target)) return;
  const segments = path.split(".");
  walkUnset(target, segments);
}

function walkUnset(node: unknown, segments: string[]): void {
  if (segments.length === 0) return;
  const [head, ...rest] = segments;
  if (Array.isArray(node)) {
    for (const entry of node) walkUnset(entry, segments);
    return;
  }
  if (!isObj(node)) return;
  if (rest.length === 0) {
    delete node[head as string];
    return;
  }
  walkUnset(node[head as string], rest);
}

export function setPath(target: unknown, path: string, value: unknown): void {
  if (!isObj(target) && !Array.isArray(target)) return;
  const segments = path.split(".");
  walkSet(target, segments, value);
}

function walkSet(node: unknown, segments: string[], value: unknown): void {
  if (segments.length === 0) return;
  const [head, ...rest] = segments;
  if (Array.isArray(node)) {
    for (const entry of node) walkSet(entry, segments, value);
    return;
  }
  if (!isObj(node)) return;
  if (rest.length === 0) {
    node[head as string] = value;
    return;
  }
  if (!(head! in node)) node[head as string] = {};
  walkSet(node[head as string], rest, value);
}

export function hasPath(target: unknown, path: string): boolean {
  const segments = path.split(".");
  return walkHas(target, segments);
}

function walkHas(node: unknown, segments: string[]): boolean {
  if (segments.length === 0) return node !== undefined;
  const [head, ...rest] = segments;
  if (Array.isArray(node)) {
    return node.some((entry) => walkHas(entry, segments));
  }
  if (!isObj(node)) return false;
  if (!(head! in node)) return false;
  return walkHas(node[head as string], rest);
}
