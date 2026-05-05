import { readFile } from "node:fs/promises";
import { PolicyRulesSchema, type PolicyRule } from "../schemas";

export interface PolicyRepository {
  getRules(): Promise<PolicyRule[]>;
}

export class JsonFilePolicyRepository implements PolicyRepository {
  constructor(private path: string) {}

  async getRules(): Promise<PolicyRule[]> {
    const raw = await readFile(this.path, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Failed to parse JSON in ${this.path}: ${(err as Error).message}`);
    }
    const validated = PolicyRulesSchema.safeParse(parsed);
    if (!validated.success) {
      throw new Error(
        `Schema validation failed for ${this.path}: ${validated.error.message}`,
      );
    }
    return validated.data;
  }
}
