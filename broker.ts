import { randomUUID } from "node:crypto";
import type { Request } from "express";
import type { FhirClient } from "./fhir-client";
import type { PolicyRepository } from "./policy/policy-repository";
import type { ConsentRepository } from "./consent/consent-repository";
import type { AuditSink } from "./audit/audit-sink";
import type { PolicyEngine } from "./policy/policy-engine";
import type { Redactor } from "./redactor";
import type { AuditRecord, BrokerContext, BrokerResult, Explanation } from "./schemas";
import { log } from "./logger";

export class Broker {
  constructor(
    private fhirClient: FhirClient,
    private policyRepo: PolicyRepository,
    private consentRepo: ConsentRepository,
    private policyEngine: PolicyEngine,
    private redactor: Redactor,
    private auditSink: AuditSink,
  ) {}

  async getResource<T>(req: Request, ctx: BrokerContext): Promise<BrokerResult<T>> {
    return this.run<T>(
      ctx,
      () =>
        this.fhirClient.read(req, ctx.fhirPath, {
          patientId: ctx.patientId,
          tool: ctx.toolName,
        }) as Promise<T | null>,
    );
  }

  async searchResource<T>(
    req: Request,
    ctx: BrokerContext & { searchParams: string[] },
  ): Promise<BrokerResult<T>> {
    const { searchParams, ...rest } = ctx;
    return this.run<T>(
      rest,
      () =>
        this.fhirClient.search(req, ctx.resourceType, searchParams, {
          patientId: ctx.patientId,
          tool: ctx.toolName,
        }) as Promise<T | null>,
    );
  }

  private async run<T>(
    ctx: BrokerContext,
    fetch: () => Promise<T | null>,
  ): Promise<BrokerResult<T>> {
    log.debug("broker.run.start", {
      tool: ctx.toolName,
      role: ctx.role,
      purpose: ctx.purpose,
      resourceType: ctx.resourceType,
      patientId: ctx.patientId,
      fhirPath: ctx.fhirPath,
    });

    let configError: string | null = null;
    let rules: Awaited<ReturnType<PolicyRepository["getRules"]>> = [];
    let consent: Awaited<ReturnType<ConsentRepository["getForPatient"]>> = null;

    try {
      rules = await this.policyRepo.getRules();
      log.debug("broker.policy.loaded", {
        patientId: ctx.patientId,
        ruleCount: rules.length,
      });
    } catch (err) {
      configError = `Policy configuration error: ${(err as Error).message}`;
      log.error("broker.policy.load-failed", {
        patientId: ctx.patientId,
        message: (err as Error).message,
      });
    }
    if (!configError && ctx.patientId) {
      try {
        consent = await this.consentRepo.getForPatient(ctx.patientId);
        log.debug("broker.consent.loaded", {
          patientId: ctx.patientId,
          hasConsent: !!consent,
          restrictionCount: consent?.restrictions.length ?? 0,
        });
      } catch (err) {
        configError = `Consent configuration error: ${(err as Error).message}`;
        log.error("broker.consent.load-failed", {
          patientId: ctx.patientId,
          message: (err as Error).message,
        });
      }
    }

    if (configError) {
      return await this.finishDeny(ctx, "Policy configuration error", configError);
    }

    const decision = this.policyEngine.evaluate(ctx, rules, consent);
    log.debug("broker.decision", {
      patientId: ctx.patientId,
      outcome: decision.outcome,
      matchedRuleId: decision.matchedRule?.id ?? null,
      transformationKinds: decision.transformations.map((t) => t.kind),
      appliedConsentIds: decision.appliedConsent.map((c) => c.id),
    });

    if (decision.outcome === "deny") {
      log.info("broker.deny", {
        tool: ctx.toolName,
        patientId: ctx.patientId,
        role: ctx.role,
        purpose: ctx.purpose,
        summary: decision.explanation.summary,
      });
      return await this.finish<T>({
        ctx,
        outcome: "deny",
        data: null,
        decision,
      });
    }

    let raw: T | null;
    try {
      log.debug("broker.fetch.start", {
        patientId: ctx.patientId,
        fhirPath: ctx.fhirPath,
      });
      raw = await fetch();
      log.debug("broker.fetch.done", {
        patientId: ctx.patientId,
        fhirPath: ctx.fhirPath,
        gotData: raw !== null && raw !== undefined,
      });
    } catch (err) {
      log.warn("broker.fetch.error", {
        patientId: ctx.patientId,
        fhirPath: ctx.fhirPath,
        message: (err as Error).message,
      });
      return await this.finishError<T>(ctx, decision.explanation, err as Error);
    }

    if (raw === null || raw === undefined) {
      log.info("broker.not-found", {
        tool: ctx.toolName,
        fhirPath: ctx.fhirPath,
        patientId: ctx.patientId,
      });
      return await this.finishNotFound<T>(ctx, decision.explanation);
    }

    let redacted;
    try {
      redacted = this.redactor.apply<T>(raw, decision.transformations, {
        patientId: ctx.patientId,
        tool: ctx.toolName,
      });
      log.debug("broker.redact.done", {
        patientId: ctx.patientId,
        fieldsRemoved: redacted.fieldsRemoved,
        fieldsTransformed: redacted.fieldsTransformed.map((f) => f.field),
        dataNulled: redacted.data === null,
      });
    } catch (err) {
      log.error("broker.redact.failed", {
        patientId: ctx.patientId,
        message: (err as Error).message,
      });
      return await this.finishDeny(ctx, "Redaction failed; data withheld");
    }

    if (redacted.data === null) {
      return await this.finish<T>({
        ctx,
        outcome: "deny",
        data: null,
        decision: {
          ...decision,
          outcome: "deny",
          explanation: {
            ...decision.explanation,
            summary: "Denied by consent (entire resource matches restricted category)",
            fieldsRemoved: redacted.fieldsRemoved,
            fieldsTransformed: redacted.fieldsTransformed,
          },
        },
      });
    }

    return await this.finish<T>({
      ctx,
      outcome: decision.outcome,
      data: redacted.data,
      decision: {
        ...decision,
        explanation: {
          ...decision.explanation,
          fieldsRemoved: redacted.fieldsRemoved,
          fieldsTransformed: redacted.fieldsTransformed,
        },
      },
    });
  }

  private async finish<T>(args: {
    ctx: BrokerContext;
    outcome: "allow" | "filter" | "deny";
    data: T | null;
    decision: ReturnType<PolicyEngine["evaluate"]>;
  }): Promise<BrokerResult<T>> {
    const auditId = randomUUID();
    const audit: AuditRecord = {
      id: auditId,
      timestamp: new Date().toISOString(),
      toolName: args.ctx.toolName,
      role: args.ctx.role,
      purpose: args.ctx.purpose,
      patientId: args.ctx.patientId,
      resourceType: args.ctx.resourceType,
      fhirPath: args.ctx.fhirPath,
      outcome: args.outcome,
      matchedRuleIds: args.decision.matchedRule ? [args.decision.matchedRule.id] : [],
      appliedConsentIds: args.decision.appliedConsent.map((c) => c.id),
      fieldsRemoved: args.decision.explanation.fieldsRemoved,
      fieldsTransformed: args.decision.explanation.fieldsTransformed,
    };
    await this.auditSink.record(audit);

    if (args.outcome === "deny") {
      return { outcome: "deny", explanation: args.decision.explanation, auditId };
    }
    return {
      outcome: args.outcome,
      data: args.data!,
      explanation: args.decision.explanation,
      auditId,
    };
  }

  private async finishDeny(
    ctx: BrokerContext,
    summary: string,
    detail?: string,
  ): Promise<BrokerResult<never>> {
    const auditId = randomUUID();
    const explanation: Explanation = {
      summary,
      policy: null,
      consent: [],
      fieldsRemoved: [],
      fieldsTransformed: [],
    };
    const audit: AuditRecord = {
      id: auditId,
      timestamp: new Date().toISOString(),
      toolName: ctx.toolName,
      role: ctx.role,
      purpose: ctx.purpose,
      patientId: ctx.patientId,
      resourceType: ctx.resourceType,
      fhirPath: ctx.fhirPath,
      outcome: "deny",
      matchedRuleIds: [],
      appliedConsentIds: [],
      fieldsRemoved: [],
      fieldsTransformed: [],
      ...(detail ? { error: detail } : {}),
    };
    await this.auditSink.record(audit);
    return { outcome: "deny", explanation, auditId };
  }

  private async finishNotFound<T>(
    ctx: BrokerContext,
    decisionExplanation: Explanation,
  ): Promise<BrokerResult<T>> {
    const auditId = randomUUID();
    const explanation: Explanation = {
      ...decisionExplanation,
      summary: "Patient not found",
    };
    const audit: AuditRecord = {
      id: auditId,
      timestamp: new Date().toISOString(),
      toolName: ctx.toolName,
      role: ctx.role,
      purpose: ctx.purpose,
      patientId: ctx.patientId,
      resourceType: ctx.resourceType,
      fhirPath: ctx.fhirPath,
      outcome: "not-found",
      matchedRuleIds: [],
      appliedConsentIds: [],
      fieldsRemoved: [],
      fieldsTransformed: [],
    };
    await this.auditSink.record(audit);
    return { outcome: "not-found", explanation, auditId };
  }

  private async finishError<T>(
    ctx: BrokerContext,
    decisionExplanation: Explanation,
    err: Error,
  ): Promise<BrokerResult<T>> {
    const auditId = randomUUID();
    log.error("broker.fhir-error", {
      patientId: ctx.patientId,
      fhirPath: ctx.fhirPath,
      message: err.message,
    });
    const explanation: Explanation = {
      ...decisionExplanation,
      summary: "Backend unavailable",
    };
    const audit: AuditRecord = {
      id: auditId,
      timestamp: new Date().toISOString(),
      toolName: ctx.toolName,
      role: ctx.role,
      purpose: ctx.purpose,
      patientId: ctx.patientId,
      resourceType: ctx.resourceType,
      fhirPath: ctx.fhirPath,
      outcome: "error",
      matchedRuleIds: [],
      appliedConsentIds: [],
      fieldsRemoved: [],
      fieldsTransformed: [],
      error: err.message,
    };
    await this.auditSink.record(audit);
    return { outcome: "error", explanation, auditId };
  }
}
