import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import type { Request } from "express";
import { z } from "zod";
import type { fhirR4 } from "@smile-cdr/fhirts";
import type { IMcpTool } from "../IMcpTool";
import { McpUtilities } from "../mcp-utilities";
import { broker } from "../wiring";
import { RoleSchema, PurposeSchema } from "../schemas";
import { log } from "../logger";

class FindPatientIdTool implements IMcpTool {
  registerTool(server: McpServer, req: Request) {
    server.registerTool(
      "FindPatientId",
      {
        description:
          "Finds a patient id given a first name and (optional) last name. Goes through MediGate policy enforcement.",
        inputSchema: {
          firstName: z.string().describe("The patient's first name").nonempty(),
          lastName: z.string().describe("The patient's last name. Optional.").optional(),
          role: RoleSchema.describe(
            "The agent's role. Must be set per the agent's system prompt.",
          ),
          purpose: PurposeSchema.describe(
            "The purpose of this access. Must be set per the agent's system prompt.",
          ),
        },
      },
      async ({ firstName, lastName, role, purpose }) => {
        log.debug("tool.FindPatientId.invoke", {
          firstName,
          lastName,
          role,
          purpose,
        });
        const params = [`given=${encodeURIComponent(firstName)}`];
        if (lastName) params.push(`family=${encodeURIComponent(lastName)}`);

        const result = await broker.searchResource<fhirR4.Bundle>(req, {
          toolName: "FindPatientId",
          role,
          purpose,
          patientId: "<search>",
          resourceType: "Patient",
          fhirPath: `Patient?${params.join("&")}`,
          searchParams: params,
        });

        if (result.outcome !== "allow" && result.outcome !== "filter") {
          log.debug("tool.FindPatientId.result", {
            patientId: null,
            outcome: result.outcome,
            auditId: result.auditId,
          });
          return McpUtilities.createMediGateResponse(result);
        }

        const bundle = result.data;
        const entries = bundle.entry?.filter((e) => !!e.resource) ?? [];
        log.debug("tool.FindPatientId.bundle", {
          entryCount: entries.length,
        });
        if (entries.length === 0) {
          return McpUtilities.createMediGateResponse({
            outcome: "not-found",
            explanation: {
              ...result.explanation,
              summary: "No patient could be found with that name",
            },
            auditId: result.auditId,
          });
        }
        if (entries.length > 1) {
          return McpUtilities.createMediGateResponse({
            outcome: "deny",
            explanation: {
              ...result.explanation,
              summary: "Multiple patients matched. Provide more details.",
            },
            auditId: result.auditId,
          });
        }
        const id = (entries[0]!.resource as fhirR4.Patient).id ?? null;
        log.debug("tool.FindPatientId.match", { patientId: id });
        return McpUtilities.createMediGateResponse({
          outcome: result.outcome,
          data: { id },
          explanation: result.explanation,
          auditId: result.auditId,
        });
      },
    );
  }
}

export const findPatientIdTool = new FindPatientIdTool();
