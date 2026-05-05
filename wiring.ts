import { readFileSync } from "node:fs";
import { Broker } from "./broker";
import { fhirClient } from "./fhir-client";
import { JsonFilePolicyRepository } from "./policy/policy-repository";
import { JsonFileConsentRepository } from "./consent/consent-repository";
import { JsonlFileAuditSink } from "./audit/audit-sink";
import { PolicyEngine } from "./policy/policy-engine";
import { Redactor } from "./redactor";
import { Categorizer } from "./consent/categorizer";
import { CategoryMappingsSchema } from "./schemas";
import { log } from "./logger";

function loadCategoryMappings(path: string) {
  const raw = JSON.parse(readFileSync(path, "utf-8"));
  return CategoryMappingsSchema.parse(raw);
}

const policyRepo = new JsonFilePolicyRepository("./config/policies.json");
const consentRepo = new JsonFileConsentRepository("./config/consent.json");
const categoryMappings = loadCategoryMappings("./config/category-mappings.json");
const categorizer = new Categorizer(categoryMappings);
const redactor = new Redactor(categorizer);
const policyEngine = new PolicyEngine();
const auditSink = new JsonlFileAuditSink("./logs/audit.jsonl");

log.info("wiring.ready", {
  categoryMappingCount: Object.keys(categoryMappings).length,
  auditPath: "./logs/audit.jsonl",
});

export const broker = new Broker(
  fhirClient,
  policyRepo,
  consentRepo,
  policyEngine,
  redactor,
  auditSink,
);
