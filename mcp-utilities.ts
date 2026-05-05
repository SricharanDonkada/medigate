import type { CallToolResult } from "@modelcontextprotocol/sdk/types";
import type { BrokerResult } from "./schemas";

export const McpUtilities = {
  createTextResponse: (
    text: string,
    options: { isError: boolean } = { isError: false },
  ): CallToolResult => {
    return {
      content: [{ type: "text", text }],
      isError: options.isError,
    };
  },

  createMediGateResponse: <T>(result: BrokerResult<T>): CallToolResult => {
    const isError =
      result.outcome === "deny" ||
      result.outcome === "not-found" ||
      result.outcome === "error";

    const body =
      result.outcome === "allow" || result.outcome === "filter"
        ? {
            outcome: result.outcome,
            data: result.data,
            explanation: result.explanation,
            auditId: result.auditId,
          }
        : {
            outcome: result.outcome,
            data: null,
            explanation: result.explanation,
            auditId: result.auditId,
          };

    return {
      content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
      isError,
    };
  },
};
