import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import type { Request } from "express";
import type { fhirR4 } from "@smile-cdr/fhirts";
import type { IMcpTool } from "../IMcpTool";
import { McpUtilities } from "../mcp-utilities";
import { broker } from "../wiring";
import { RoleSchema, PurposeSchema } from "../schemas";
import { z } from "zod";
import { log } from "../logger";

class GetPatientSummaryTool implements IMcpTool {
  registerTool(server: McpServer, req: Request) {
    server.registerTool(
      "GetPatientSummary",
      {
        description:
          "Returns a patient resource shaped per the caller's role and purpose. Filters/redacts/de-identifies via MediGate.",
        inputSchema: {
          patientId: z.string().describe("The id of the patient.").nonempty(),
          role: RoleSchema.describe(
            "The agent's role. Must be set per the agent's system prompt.",
          ),
          purpose: PurposeSchema.describe(
            "The purpose of this access. Must be set per the agent's system prompt.",
          ),
        },
      },
      async ({ patientId, role, purpose }) => {
        log.debug("tool.GetPatientSummary.invoke", { patientId, role, purpose });
        const result = await broker.getResource<fhirR4.Patient>(req, {
          toolName: "GetPatientSummary",
          role,
          purpose,
          patientId,
          resourceType: "Patient",
          fhirPath: `Patient/${patientId}`,
        });
        log.debug("tool.GetPatientSummary.result", {
          patientId,
          outcome: result.outcome,
          auditId: result.auditId,
        });
        return McpUtilities.createMediGateResponse(result);
      },
    );
  }
}

export const getPatientSummaryTool = new GetPatientSummaryTool();
