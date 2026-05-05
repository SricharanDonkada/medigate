import { readFile } from "node:fs/promises";
import { ConsentRecordsSchema, type ConsentRecord } from "../schemas";

export interface ConsentRepository {
  getForPatient(patientId: string): Promise<ConsentRecord | null>;
}

export class JsonFileConsentRepository implements ConsentRepository {
  constructor(private path: string) {}

  async getForPatient(patientId: string): Promise<ConsentRecord | null> {
    const raw = await readFile(this.path, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Failed to parse JSON in ${this.path}: ${(err as Error).message}`);
    }
    const validated = ConsentRecordsSchema.safeParse(parsed);
    if (!validated.success) {
      throw new Error(
        `Schema validation failed for ${this.path}: ${validated.error.message}`,
      );
    }
    return validated.data.find((r) => r.patientId === patientId) ?? null;
  }
}
