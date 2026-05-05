import type {
  BrokerContext,
  ConsentRecord,
  ConsentRestriction,
  Decision,
  Explanation,
  PolicyRule,
  Transformation,
} from "../schemas";
import { log } from "../logger";

export class PolicyEngine {
  evaluate(
    ctx: BrokerContext,
    rules: PolicyRule[],
    consent: ConsentRecord | null,
  ): Decision {
    const matched = this.findFirstMatch(ctx, rules);
    const applicableRestrictions = this.applicableRestrictions(ctx, consent);

    log.debug("policy.evaluate", {
      patientId: ctx.patientId,
      role: ctx.role,
      purpose: ctx.purpose,
      resourceType: ctx.resourceType,
      matchedRuleId: matched?.id ?? null,
      applicableRestrictionIds: applicableRestrictions.map((r) => r.id),
    });

    if (!matched) {
      return this.denyDecision(
        "No policy authorizes this access",
        null,
        applicableRestrictions,
      );
    }

    // Hard consent deny overrides everything
    const hardDeny = applicableRestrictions.find((r) => r.effect === "deny");
    if (hardDeny) {
      return this.denyDecision(
        `Consent restriction "${hardDeny.id}" denies this access`,
        { id: matched.id, reason: matched.reason },
        applicableRestrictions,
      );
    }

    // Map rule decision to outcome
    if (matched.decision === "deny") {
      return this.denyDecision(
        `Rule "${matched.id}" denies this access`,
        { id: matched.id, reason: matched.reason },
        applicableRestrictions,
      );
    }

    // allow / filter — append redact-effect consent restrictions as denyIfCategory transformations
    const redactRestrictions = applicableRestrictions.filter(
      (r) => r.effect === "redact",
    );
    const consentTransforms: Transformation[] = redactRestrictions.length
      ? [
          {
            kind: "denyIfCategory",
            categories: [...new Set(redactRestrictions.map((r) => r.category))],
          },
        ]
      : [];
    const transformations: Transformation[] = [
      ...matched.transformations,
      ...consentTransforms,
    ];
    const outcome: "allow" | "filter" = transformations.length === 0 ? "allow" : "filter";

    const explanation: Explanation = {
      summary: this.summary(outcome, matched, redactRestrictions),
      policy: { ruleId: matched.id, reason: matched.reason },
      consent: applicableRestrictions.map((r) => ({
        restrictionId: r.id,
        reason: r.reason,
      })),
      fieldsRemoved: [],
      fieldsTransformed: [],
    };

    return {
      outcome,
      matchedRule: { id: matched.id, reason: matched.reason },
      appliedConsent: applicableRestrictions.map((r) => ({
        id: r.id,
        category: r.category,
        reason: r.reason,
      })),
      transformations,
      explanation,
    };
  }

  private findFirstMatch(ctx: BrokerContext, rules: PolicyRule[]): PolicyRule | null {
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (rule.match.role !== "*" && rule.match.role !== ctx.role) continue;
      if (rule.match.purpose !== "*" && rule.match.purpose !== ctx.purpose) continue;
      if (rule.match.resourceType !== "*" && rule.match.resourceType !== ctx.resourceType)
        continue;
      return rule;
    }
    return null;
  }

  private applicableRestrictions(
    ctx: BrokerContext,
    consent: ConsentRecord | null,
  ): ConsentRestriction[] {
    if (!consent) return [];
    return consent.restrictions.filter((r) => {
      if (r.deniedRoles && !r.deniedRoles.includes(ctx.role)) return false;
      if (r.deniedPurposes && !r.deniedPurposes.includes(ctx.purpose)) return false;
      return true;
    });
  }

  private denyDecision(
    summary: string,
    policy: { id: string; reason: string } | null,
    restrictions: ConsentRestriction[],
  ): Decision {
    return {
      outcome: "deny",
      matchedRule: policy ? { id: policy.id, reason: policy.reason } : null,
      appliedConsent: restrictions.map((r) => ({
        id: r.id,
        category: r.category,
        reason: r.reason,
      })),
      transformations: [],
      explanation: {
        summary,
        policy: policy ? { ruleId: policy.id, reason: policy.reason } : null,
        consent: restrictions.map((r) => ({
          restrictionId: r.id,
          reason: r.reason,
        })),
        fieldsRemoved: [],
        fieldsTransformed: [],
      },
    };
  }

  private summary(
    outcome: "allow" | "filter",
    rule: PolicyRule,
    redactRestrictions: ConsentRestriction[],
  ): string {
    if (redactRestrictions.length > 0) {
      return `Filtered by rule "${rule.id}" with consent restriction(s): ${redactRestrictions.map((r) => r.id).join(", ")}`;
    }
    if (outcome === "allow") return `Allowed by rule "${rule.id}": ${rule.reason}`;
    return `Filtered by rule "${rule.id}": ${rule.reason}`;
  }
}
