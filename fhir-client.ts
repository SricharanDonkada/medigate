import type { DomainResource } from "@smile-cdr/fhirts/dist/FHIR-R4/classes/domainResource";
import type { AxiosRequestConfig } from "axios";
import axios, { isAxiosError } from "axios";
import { FhirUtilities } from "./fhir-utilities";
import type { Request } from "express";
import type { FhirContext } from "./fhir-context";
import type { fhirR4 } from "@smile-cdr/fhirts";
import { log } from "./logger";

export type FhirLogContext = {
  patientId?: string;
  tool?: string;
};

export class FhirClient {
  async read<T extends DomainResource>(
    req: Request,
    path: string,
    logContext?: FhirLogContext,
  ) {
    const fhirContext = this.getFhirContextOrThrow(req, logContext);

    return await this.callAxios<T>(
      {
        method: "get",
        url: this.addPath(fhirContext, path),
      },
      req,
      logContext,
    );
  }

  async search(
    req: Request,
    resourceType: string,
    searchParameters: string[],
    logContext?: FhirLogContext,
  ) {
    const fhirContext = this.getFhirContextOrThrow(req, logContext);

    return await this.callAxios<fhirR4.Bundle>(
      {
        method: "get",
        url: this.addPath(fhirContext, `${resourceType}?${searchParameters.join("&")}`),
      },
      req,
      logContext,
    );
  }

  private async callAxios<T>(
    config: AxiosRequestConfig,
    req: Request,
    logContext?: FhirLogContext,
  ) {
    const fhirContext = this.getFhirContextOrThrow(req, logContext);
    if (fhirContext.token) {
      config.headers = {
        Authorization: `Bearer ${fhirContext.token}`,
      };
    }

    log.debug("fhir.request", {
      ...logContext,
      method: config.method,
      url: config.url,
      hasAuthToken: !!fhirContext.token,
    });

    try {
      const response = await axios(config);
      log.debug("fhir.response", {
        ...logContext,
        url: config.url,
        status: response.status,
        contentType: response.headers?.["content-type"],
        hasData: response.data !== undefined && response.data !== null,
        resourceType:
          response.data && typeof response.data === "object"
            ? (response.data as { resourceType?: string }).resourceType
            : undefined,
        bundleEntryCount:
          response.data &&
          typeof response.data === "object" &&
          (response.data as { resourceType?: string }).resourceType === "Bundle"
            ? ((response.data as { entry?: unknown[] }).entry?.length ?? 0)
            : undefined,
      });
      return response.data as T;
    } catch (error) {
      if (isAxiosError(error)) {
        log.warn("fhir.error", {
          ...logContext,
          url: config.url,
          status: error.response?.status,
          statusText: error.response?.statusText,
          message: error.message,
          responseBody:
            typeof error.response?.data === "string"
              ? error.response.data.slice(0, 500)
              : error.response?.data,
        });
        if (error.response?.status === 404) {
          return null;
        }
      } else {
        log.error("fhir.unknown-error", {
          ...logContext,
          url: config.url,
          message: (error as Error).message,
        });
      }
      throw error;
    }
  }

  private getFhirContextOrThrow(req: Request, logContext?: FhirLogContext) {
    const fhirContext = FhirUtilities.getFhirContext(req);
    if (!fhirContext) {
      log.error("fhir.context-missing", {
        ...logContext,
        message: "x-fhir-server-url header missing on request",
      });
      throw new Error("The fhir context could not be retrieved");
    }
    return fhirContext;
  }

  private addPath(fhirContext: FhirContext, path: string) {
    if (path.startsWith("/")) {
      path = path.substring(1);
    }

    return `${fhirContext.url}/${path}`;
  }
}

export const fhirClient = new FhirClient();
