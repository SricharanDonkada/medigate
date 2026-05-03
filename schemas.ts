import { z } from "zod";

// ──────────────────────────────────────────────────────────────
// Enums
// ──────────────────────────────────────────────────────────────

export const RoleSchema = z.enum([
  "physician",
  "billing",
  "research",
  "scheduling",
]);
export type Role = z.infer<typeof RoleSchema>;

export const PurposeSchema = z.enum([
  "treatment",
  "billing",
  "prior-auth",
  "research",
  "patient-outreach",
]);
export type Purpose = z.infer<typeof PurposeSchema>;

export const ResourceTypeSchema = z.enum([
  "Patient",
  "Condition",
  "Observation",
  "MedicationStatement",
  "Coverage",
]);
export type ResourceType = z.infer<typeof ResourceTypeSchema>;

export const ConsentCategorySchema = z.enum([
  "mental-health",
  "substance-use",
  "hiv-status",
  "genetic",
  "sensitive",
]);
export type ConsentCategory = z.infer<typeof ConsentCategorySchema>;

// ──────────────────────────────────────────────────────────────
// Transformations
// ──────────────────────────────────────────────────────────────

export const TransformationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("allowFields"), fields: z.array(z.string()) }),
  z.object({ kind: z.literal("redactFields"), fields: z.array(z.string()) }),
  z.object({
    kind: z.literal("maskFields"),
    fields: z.array(z.string()),
    mask: z.enum(["stars", "synthetic-id", "shift-date"]),
  }),
  z.object({
    kind: z.literal("denyIfCategory"),
    categories: z.array(ConsentCategorySchema),
  }),
]);
export type Transformation = z.infer<typeof TransformationSchema>;

// ──────────────────────────────────────────────────────────────
// Policy rule (loaded from config/policies.json)
// ──────────────────────────────────────────────────────────────

const RoleOrWildcard = z.union([RoleSchema, z.literal("*")]);
const PurposeOrWildcard = z.union([PurposeSchema, z.literal("*")]);
const ResourceTypeOrWildcard = z.union([ResourceTypeSchema, z.literal("*")]);

export const PolicyRuleSchema = z.object({
  id: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  match: z.object({
    role: RoleOrWildcard,
    purpose: PurposeOrWildcard,
    resourceType: ResourceTypeOrWildcard,
  }),
  decision: z.enum(["allow", "deny", "filter"]),
  transformations: z.array(TransformationSchema),
  reason: z.string(),
});
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

export const PolicyRulesSchema = z.array(PolicyRuleSchema);
export type PolicyRules = z.infer<typeof PolicyRulesSchema>;

// ──────────────────────────────────────────────────────────────
// Consent record (loaded from config/consent.json)
// ──────────────────────────────────────────────────────────────

export const ConsentRestrictionSchema = z.object({
  id: z.string(),
  category: ConsentCategorySchema,
  deniedRoles: z.array(RoleSchema).optional(),
  deniedPurposes: z.array(PurposeSchema).optional(),
  effect: z.enum(["deny", "redact"]),
  reason: z.string(),
});
export type ConsentRestriction = z.infer<typeof ConsentRestrictionSchema>;

export const ConsentRecordSchema = z.object({
  patientId: z.string(),
  restrictions: z.array(ConsentRestrictionSchema),
});
export type ConsentRecord = z.infer<typeof ConsentRecordSchema>;

export const ConsentRecordsSchema = z.array(ConsentRecordSchema);
export type ConsentRecords = z.infer<typeof ConsentRecordsSchema>;

// ──────────────────────────────────────────────────────────────
// Category mappings (loaded from config/category-mappings.json)
// ──────────────────────────────────────────────────────────────

export const CodingMatchSchema = z.object({
  system: z.string(),
  codes: z.array(z.string()),
});
export type CodingMatch = z.infer<typeof CodingMatchSchema>;

export const CategoryMappingsSchema = z.partialRecord(
  ConsentCategorySchema,
  z.partialRecord(ResourceTypeSchema, z.array(CodingMatchSchema)),
);
export type CategoryMappings = z.infer<typeof CategoryMappingsSchema>;

// ──────────────────────────────────────────────────────────────
// In-memory broker types (not loaded from disk)
// ──────────────────────────────────────────────────────────────

export type BrokerContext = {
  toolName: string;
  role: Role;
  purpose: Purpose;
  patientId: string;
  resourceType: ResourceType;
  fhirPath: string;
};

export type ExplanationPolicy = { ruleId: string; reason: string } | null;
export type ExplanationConsent = { restrictionId: string; reason: string };
export type ExplanationFieldTransform = {
  field: string;
  transformation: string;
};

export type Explanation = {
  summary: string;
  policy: ExplanationPolicy;
  consent: ExplanationConsent[];
  fieldsRemoved: string[];
  fieldsTransformed: ExplanationFieldTransform[];
};

export type Decision = {
  outcome: "allow" | "deny" | "filter";
  matchedRule: { id: string; reason: string } | null;
  appliedConsent: { id: string; category: ConsentCategory; reason: string }[];
  transformations: Transformation[];
  explanation: Explanation;
};

export type AuditRecord = {
  id: string;
  timestamp: string;
  toolName: string;
  role: Role;
  purpose: Purpose;
  patientId: string;
  resourceType: ResourceType;
  fhirPath: string;
  outcome: "allow" | "deny" | "filter" | "not-found" | "error";
  matchedRuleIds: string[];
  appliedConsentIds: string[];
  fieldsRemoved: string[];
  fieldsTransformed: ExplanationFieldTransform[];
  error?: string;
};

export type BrokerResult<T> =
  | { outcome: "allow" | "filter"; data: T; explanation: Explanation; auditId: string }
  | { outcome: "deny"; explanation: Explanation; auditId: string }
  | { outcome: "not-found"; explanation: Explanation; auditId: string }
  | { outcome: "error"; explanation: Explanation; auditId: string };
