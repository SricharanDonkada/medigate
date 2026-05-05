import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { AuditRecord } from "../schemas";
import { log } from "../logger";

export interface AuditSink {
  record(entry: AuditRecord): Promise<string>;
}

// V1-LIMITATION: This sink fails open. If the disk is full or the file is
// unwritable, the response is still returned with the audit failure logged
// to the console. Production behavior must fail-closed (audit-must-succeed
// before any data leaves the broker).
export class JsonlFileAuditSink implements AuditSink {
  private dirEnsured = false;

  constructor(private path: string) {}

  async record(entry: AuditRecord): Promise<string> {
    try {
      if (!this.dirEnsured) {
        await mkdir(dirname(this.path), { recursive: true });
        this.dirEnsured = true;
      }
      await appendFile(this.path, JSON.stringify(entry) + "\n", "utf-8");
      log.debug("audit.write", {
        id: entry.id,
        outcome: entry.outcome,
        tool: entry.toolName,
        patientId: entry.patientId,
        path: this.path,
      });
    } catch (err) {
      log.error("audit.write-failed", {
        id: entry.id,
        patientId: entry.patientId,
        path: this.path,
        message: (err as Error).message,
      });
      console.error(
        `[MediGate] Failed to write audit record ${entry.id}: ${(err as Error).message}`,
      );
    }
    return entry.id;
  }
}
