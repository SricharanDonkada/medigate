import { createHash } from "node:crypto";
import { unsetPath, setPath, hasPath } from "./field-ops";
import type {
  ConsentCategory,
  ExplanationFieldTransform,
  Transformation,
} from "./schemas";
import type { Categorizer } from "./consent/categorizer";
import { log } from "./logger";

const DEFAULT_SALT = "medigate-demo-salt-replace-me";
const SALT = process.env["MEDIGATE_SYNTHETIC_SALT"] ?? DEFAULT_SALT;
if (SALT === DEFAULT_SALT) {
  log.warn("redactor.default-salt", {
    message:
      "MEDIGATE_SYNTHETIC_SALT not set; using demo default. Do not deploy this way.",
  });
}

export type RedactorResult<T> = {
  data: T | null;
  fieldsRemoved: string[];
  fieldsTransformed: ExplanationFieldTransform[];
};

export class Redactor {
  constructor(private categorizer: Categorizer) {}

  apply<T>(
    payload: T,
    transformations: Transformation[],
    logContext?: Record<string, unknown>,
  ): RedactorResult<T> {
    let data: unknown = clone(payload);
    const fieldsRemoved: string[] = [];
    const fieldsTransformed: ExplanationFieldTransform[] = [];

    log.debug("redactor.apply", {
      ...logContext,
      transformationCount: transformations.length,
      kinds: transformations.map((t) => t.kind),
    });

    for (const t of transformations) {
      if (t.kind === "allowFields") {
        forEachTargetResource(data, (target) => {
          const removed = applyAllowList(target, t.fields);
          fieldsRemoved.push(...removed);
        });
      } else if (t.kind === "redactFields") {
        forEachTargetResource(data, (target) => {
          for (const field of t.fields) {
            if (existsAtPath(target, field)) {
              unsetPath(target, field);
              fieldsRemoved.push(field);
            }
          }
        });
      } else if (t.kind === "maskFields") {
        forEachTargetResource(data, (target) => {
          for (const field of t.fields) {
            if (!existsAtPath(target, field)) continue;
            applyMask(target, field, t.mask);
            fieldsTransformed.push({ field, transformation: t.mask });
          }
        });
      } else if (t.kind === "denyIfCategory") {
        const result = applyDenyIfCategory(data, t.categories, this.categorizer);
        data = result.data;
        fieldsRemoved.push(...result.fieldsRemoved);
        if (data === null) break;
      }
    }

    return {
      data: data as T | null,
      fieldsRemoved: dedupe(fieldsRemoved),
      fieldsTransformed: dedupeTransforms(fieldsTransformed),
    };
  }
}

// allowFields/redactFields/maskFields target individual resources, not the
// FHIR Bundle wrapper that search responses are wrapped in. When the payload
// is a Bundle, descend into each entry.resource so the wrapper (entry, total,
// link, ...) is preserved. denyIfCategory has its own Bundle handling.
function forEachTargetResource(data: unknown, fn: (resource: unknown) => void): void {
  if (
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    (data as { resourceType?: string }).resourceType === "Bundle" &&
    Array.isArray((data as { entry?: unknown }).entry)
  ) {
    const entries = (data as { entry: Array<{ resource?: unknown }> }).entry;
    for (const entry of entries) {
      if (entry.resource) fn(entry.resource);
    }
    return;
  }
  fn(data);
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}

function dedupeTransforms(
  values: ExplanationFieldTransform[],
): ExplanationFieldTransform[] {
  const seen = new Set<string>();
  const out: ExplanationFieldTransform[] = [];
  for (const v of values) {
    const key = `${v.field}::${v.transformation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function existsAtPath(target: unknown, path: string): boolean {
  return hasPath(target, path);
}

function applyAllowList(target: unknown, allow: string[]): string[] {
  if (!target || typeof target !== "object" || Array.isArray(target)) return [];
  const obj = target as Record<string, unknown>;
  const allowed = new Set(allow);
  const removed: string[] = [];
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      delete obj[key];
      removed.push(key);
    }
  }
  return removed;
}

function applyMask(
  target: unknown,
  path: string,
  mask: "stars" | "synthetic-id" | "shift-date",
): void {
  const current = readPath(target, path);
  if (current === undefined) return;
  if (mask === "stars") {
    setPath(target, path, "***");
    return;
  }
  if (mask === "synthetic-id") {
    setPath(target, path, syntheticId(String(current)));
    return;
  }
  if (mask === "shift-date") {
    setPath(target, path, shiftDate(String(current)));
    return;
  }
}

function readPath(target: unknown, path: string): unknown {
  const segments = path.split(".");
  let node: unknown = target;
  for (const seg of segments) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[seg];
  }
  return node;
}

function syntheticId(realId: string): string {
  const h = createHash("sha256")
    .update(realId + SALT)
    .digest("hex");
  return `syn-${h.slice(0, 8)}`;
}

function shiftDate(value: string): string {
  const h = createHash("sha256")
    .update(value + SALT)
    .digest("hex");
  const offsetDays = parseInt(h.slice(0, 6), 16) % 365;
  const original = new Date(value);
  if (Number.isNaN(original.getTime())) return value;
  const shifted = new Date(original.getTime() + offsetDays * 86_400_000);
  const year = shifted.getUTCFullYear();
  return `${year}-01-01`;
}

function applyDenyIfCategory(
  target: unknown,
  categories: ConsentCategory[],
  categorizer: Categorizer,
): { data: unknown; fieldsRemoved: string[] } {
  if (!target || typeof target !== "object") {
    return { data: target, fieldsRemoved: [] };
  }
  const obj = target as Record<string, unknown>;
  const fieldsRemoved: string[] = [];

  if (obj["resourceType"] === "Bundle" && Array.isArray(obj["entry"])) {
    const entries = obj["entry"] as Array<{ resource?: unknown }>;
    const kept: typeof entries = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      const cats = categorizer.categorize(entry.resource);
      if (categories.some((c) => cats.has(c))) {
        fieldsRemoved.push(`entry[${i}]`);
      } else {
        kept.push(entry);
      }
    }
    obj["entry"] = kept;
    return { data: obj, fieldsRemoved };
  }

  const cats = categorizer.categorize(target);
  if (categories.some((c) => cats.has(c))) {
    return { data: null, fieldsRemoved: ["<entire-resource>"] };
  }
  return { data: obj, fieldsRemoved: [] };
}
