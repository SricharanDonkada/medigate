import { readFileSync } from "node:fs";
import {
  PolicyRulesSchema,
  ConsentRecordsSchema,
  CategoryMappingsSchema,
} from "../schemas";
import { log } from "../logger";

type ConfigTarget = {
  name: string;
  path: string;
  validate: (raw: unknown) => void;
};

const targets: ConfigTarget[] = [
  {
    name: "policies",
    path: "config/policies.json",
    validate: (raw) => {
      PolicyRulesSchema.parse(raw);
    },
  },
  {
    name: "consent",
    path: "config/consent.json",
    validate: (raw) => {
      ConsentRecordsSchema.parse(raw);
    },
  },
  {
    name: "category-mappings",
    path: "config/category-mappings.json",
    validate: (raw) => {
      CategoryMappingsSchema.parse(raw);
    },
  },
];

let failed = 0;
for (const target of targets) {
  try {
    const raw = JSON.parse(readFileSync(target.path, "utf-8"));
    target.validate(raw);
    log.info("validate-config.ok", { target: target.name, path: target.path });
  } catch (err) {
    failed += 1;
    log.error("validate-config.failed", {
      target: target.name,
      path: target.path,
      message: (err as Error).message,
    });
  }
}

if (failed > 0) {
  log.error("validate-config.summary", {
    failed,
    total: targets.length,
  });
  process.exit(1);
}

log.info("validate-config.summary", { ok: targets.length });
