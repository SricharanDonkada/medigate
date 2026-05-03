import type {
  CategoryMappings,
  ConsentCategory,
  ResourceType,
} from "../schemas";

type Coding = { system?: string; code?: string };
type CodeableConcept = { coding?: Coding[] };
type Codeable = { resourceType?: string; code?: CodeableConcept };

export class Categorizer {
  constructor(private mappings: CategoryMappings) {}

  categorize(resource: unknown): Set<ConsentCategory> {
    const out = new Set<ConsentCategory>();
    const r = resource as Codeable;
    if (!r || typeof r !== "object" || !r.resourceType) return out;
    const codings = r.code?.coding ?? [];
    if (codings.length === 0) return out;

    for (const [category, byResource] of Object.entries(this.mappings)) {
      const forType = byResource[r.resourceType as ResourceType];
      if (!forType) continue;
      for (const match of forType) {
        for (const c of codings) {
          if (c.system === match.system && c.code && match.codes.includes(c.code)) {
            out.add(category as ConsentCategory);
            break;
          }
        }
        if (out.has(category as ConsentCategory)) break;
      }
    }
    return out;
  }
}
