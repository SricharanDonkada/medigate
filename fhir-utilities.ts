import type { Request } from "express";
import type { FhirContext } from "./fhir-context";
import * as jose from "jose";
import { McpConstants } from "./mcp-constants";
import { log } from "./logger";

export const FhirUtilities = {
  getFhirContext: (req: Request): FhirContext | null => {
    const headers = req.headers;
    const url = headers[McpConstants.FhirServerUrlHeaderName]?.toString();

    if (!url) {
      return null;
    }

    const token = headers[McpConstants.FhirAccessTokenHeaderName]?.toString();
    return { url, token };
  },
  getPatientIdIfContextExists: (req: Request): string | null => {
    const fhirToken = req.headers[McpConstants.FhirAccessTokenHeaderName]?.toString();

    if (fhirToken) {
      try {
        const claims = jose.decodeJwt(fhirToken);
        if (claims["patient"]) {
          return claims["patient"]?.toString() ?? null;
        }
      } catch (err) {
        log.warn("fhir-utilities.jwt-decode-failed", {
          message: (err as Error).message,
        });
      }
    }

    return req.headers[McpConstants.PatientIdHeaderName]?.toString() || null;
  },
};
