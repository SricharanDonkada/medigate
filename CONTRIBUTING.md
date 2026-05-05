# Contributing

Thanks for taking a look. This guide covers local setup, the PR checklist, and the two recipes you'll most likely need: adding a new MCP tool and adding a new policy rule.

## Setup

Requirements:

- Node 20+ (developed on 24)
- `npm`

```bash
git clone <your-fork>
cd MediGate
npm install
```

That's it — there's no compile step. `tsx` runs the TypeScript directly.

## The PR checklist

Before opening a PR:

```bash
npm run check
```

This runs the same gate CI runs: `typecheck` → `lint` → `format:check` → `test`. Everything must pass.

Useful individual commands:

| Command                           | What it does                                     |
| --------------------------------- | ------------------------------------------------ |
| `npm start`                       | Boots the MCP server on `:5000`                  |
| `npm test`                        | Runs the full test suite (`tsx --test`)          |
| `npm run test:watch`              | Watch mode                                       |
| `npm run typecheck`               | `tsc --noEmit`                                   |
| `npm run lint` / `lint:fix`       | ESLint                                           |
| `npm run format` / `format:check` | Prettier                                         |
| `npm run validate-config`         | Parses `config/*.json` through their zod schemas |

## Recipe: adding a new MCP tool

Tools live in `tools/` and follow a uniform shape so the broker pipeline is impossible to bypass.

1. Create `tools/MyNewTool.ts` exporting a class that implements `IMcpTool`.
2. Inside `registerTool`, declare a zod input schema that includes `role` and `purpose` (use `RoleSchema` and `PurposeSchema` from `schemas.ts`).
3. In the handler, build a `BrokerContext` and call `broker.getResource(...)` or `broker.searchResource(...)`. Never call `FhirClient` directly — that bypasses policy.
4. Map the `BrokerResult` to an MCP response via `createMediGateResponse` in `mcp-utilities.ts`.
5. Re-export the tool instance from `tools/index.ts`. The `Object.values(tools)` loop in `index.ts` picks it up automatically.

Use `tools/GetPatientSummary.ts` as the smallest working reference.

## Recipe: adding a new policy rule

Policies are data, not code. To add or change one:

1. Edit `config/policies.json` directly, **or** use the `/policies` admin UI at runtime (password from `ADMIN_PASSWORD`, defaults to `admin`).
2. Each rule needs:
   - `id`, `description`, `enabled`, `reason` — for the audit explanation
   - `match`: `{ role, purpose, resourceType }` — each accepts `"*"` as a wildcard
   - `decision`: `"allow" | "filter" | "deny"`
   - `transformations`: an array of one or more of `allowFields`, `redactFields`, `maskFields`, `denyIfCategory`
3. Rule order matters: **first match wins**. Put more-specific rules above more-general ones.
4. Validate locally: `npm run validate-config`.
5. No restart needed — `JsonFilePolicyRepository` re-reads on every request.

If you need a new consent category, add it to `ConsentCategorySchema` in `schemas.ts` and to `config/category-mappings.json` (with the FHIR codings that belong to that category).

## Tests

The test suite uses `node:test` via `tsx --test`. Each unit lives next to the file it tests (e.g. `redactor.test.ts` next to `redactor.ts`). `e2e.test.ts` boots a stub FHIR server (`test-fixtures/fhir-stub.ts`) and posts real MCP requests through the transport.

When you add a feature, add a test for it. When you fix a bug, add a test that fails without the fix.

## Style

- ESLint + Prettier are configured; `npm run lint:fix && npm run format` will resolve most violations.
- `no-console` is a warning. Use `log.*` from `logger.ts` for any operational output. `console.error` is allowed for genuinely fatal paths.
- TypeScript strict mode is on with `noUncheckedIndexedAccess`, `noUnusedLocals`, etc. Honor them.
- Prefer composition over inheritance. Keep modules narrow.

## Reporting issues

Open a GitHub issue. For security issues that touch PHI handling, please email the maintainer before filing publicly.
