import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import type { Request } from "express";
import type { fhirR4 } from "@smile-cdr/fhirts";
import type { IMcpTool } from "../IMcpTool";
import { McpUtilities } from "../mcp-utilities";
import { broker } from "../wiring";
import { RoleSchema, PurposeSchema } from "../schemas";
import { z } from "zod";
import { log } from "../logger";

class GetPatientConditionsTool implements IMcpTool {
  registerTool(server: McpServer, req: Request) {
    server.registerTool(
      "GetPatientConditions",
      {
        description:
          "Returns the patient's Condition bundle, filtered/redacted via MediGate. Patient consent restrictions (e.g., mental-health redaction) are applied here.",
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
        log.debug("tool.GetPatientConditions.invoke", {
          patientId,
          role,
          purpose,
        });
        const params = [`patient=${encodeURIComponent(patientId)}`];
        const result = await broker.searchResource<fhirR4.Bundle>(req, {
          toolName: "GetPatientConditions",
          role,
          purpose,
          patientId,
          resourceType: "Condition",
          fhirPath: `Condition?${params.join("&")}`,
          searchParams: params,
        });
        log.debug("tool.GetPatientConditions.result", {
          patientId,
          outcome: result.outcome,
          auditId: result.auditId,
        });
        return McpUtilities.createMediGateResponse(result);
      },
    );
  }
}

export const getPatientConditionsTool = new GetPatientConditionsTool();
