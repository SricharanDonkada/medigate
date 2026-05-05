# Deploying MediGate to Cloud Run

This walks through deploying MediGate as a scale-to-zero Cloud Run service. Assumes the `gcloud` CLI is installed and authenticated (`gcloud auth login`, `gcloud auth application-default login`).

## Prereqs

- A GCP project where you can enable APIs and deploy services.
- Billing enabled on that project.
- About 5 minutes.

## Configuration

The container respects these env vars:

| Var                       | Purpose                                                                                                                                                                                                                                                                 | Required?                       |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `PORT`                    | HTTP listen port. Cloud Run sets this automatically (8080).                                                                                                                                                                                                             | Auto                            |
| `ALLOWED_HOSTS`           | Comma-separated list of accepted `Host` header values. Use `*` to skip the check (acceptable for prototype).                                                                                                                                                            | Yes (use `*` for the easy path) |
| `PO_ENV`                  | `dev` / `prod` / unset. Only relevant for the original Prompt Opinion-hosted deployment; leave unset for self-hosted Cloud Run.                                                                                                                                         | No                              |
| `LOG_LEVEL`               | `debug` / `info` / `warn` / `error`. Defaults to `info`. Set to `debug` to trace each MCP request through the broker, FHIR client, policy engine, redactor, and audit sink. Logs are JSON; Cloud Logging picks up the `severity` field automatically.                   | No                              |
| `ADMIN_PASSWORD`          | Password for `/audit` and `/policies`. Defaults to `admin` and logs a warning at startup if unset.                                                                                                                                                                      | Strongly recommended            |
| `MEDIGATE_SYNTHETIC_SALT` | Salt for the research role's deterministic synthetic patient ids. Defaults to a hardcoded demo salt and logs a warning at startup. Ids remain deterministic within a deployment even on the default; the salt only matters if you need ids stable _across_ deployments. | No (for prototype)              |

The audit log writes to `./logs/audit.jsonl`. Cloud Run's filesystem is **ephemeral and in-memory** — when the instance scales to zero or recycles, the log is gone. This matches the documented v1 fail-OPEN limitation; for any non-prototype use, swap `JsonlFileAuditSink` for a Cloud Logging or BigQuery sink.

> **Note on the synthetic-id salt.** The Redactor reads `MEDIGATE_SYNTHETIC_SALT` to make synthetic ids deterministic across requests. This deploy intentionally does **not** wire that env var, so the Redactor falls back to a hardcoded demo salt and logs a warning at startup. Synthetic ids will still be deterministic _within_ a single deployment, just not portable across deployments — fine for the prototype. Wire a Secret Manager secret only if you need that.

---

## Step 1: Set your project

Replace `your-project-id` with your actual GCP project id throughout.

```bash
export PROJECT_ID=your-project-id
export REGION=us-central1
export SERVICE=medigate

gcloud config set project "$PROJECT_ID"
gcloud config set run/region "$REGION"
```

## Step 2: Enable required APIs

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
```

## Step 3: First deploy

This is the simplest path: `gcloud run deploy --source .` builds the image via Cloud Build, pushes it to Artifact Registry, and deploys it — all in one shot.

Run from the project root (`D:\MediGate`):

```bash
gcloud run deploy "medigate-api" `
  --source . `
  --region "asia-south1" `
  --platform managed `
  --allow-unauthenticated `
  --min-instances=0 `
  --max-instances=3 `
  --memory=512Mi `
  --cpu=1 `
  --timeout=60 `
  --set-env-vars="ALLOWED_HOSTS=*,LOG_LEVEL=debug,ADMIN_PASSWORD=<choose-something>"
```

Flag-by-flag:

- `--source .` — Cloud Build picks up the local `Dockerfile`. No registry pre-push needed.
- `--allow-unauthenticated` — public endpoint. The wide-open CORS in `index.ts` and the no-inbound-auth design only make sense on a public service. **Lock this down** for non-prototype use.
- `--min-instances=0` — scale to zero. **You pay nothing while idle.** First request after idle takes ~2-5s cold start.
- `--max-instances=3` — caps blast radius. Bump up if you expect traffic.
- `--memory=512Mi --cpu=1` — fine for this small Node app.
- `--timeout=60` — request timeout. The MCP transport doesn't long-poll, so 60s is safe.
- `--set-env-vars="ALLOWED_HOSTS=*,LOG_LEVEL=debug,ADMIN_PASSWORD=..."` — skip the host-header check, emit per-request debug traces (broker / FHIR client / policy / redactor / audit) into Cloud Logging, and override the demo admin password used by `/audit` and `/policies`. Drop `LOG_LEVEL=debug` once the system is stable.

## Step 4: Smoke-test

The deploy output prints a URL like `https://medigate-xxxxxxxxxx-uc.a.run.app`. Capture it:

```bash
URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --format 'value(status.url)')
echo "$URL"
```

Hit the health-style endpoint baked into the boilerplate:

```bash
curl "$URL/hello-world"
# → Hello World
```

Then send an MCP `tools/call` (this exercises the broker — a deny outcome is the expected result without a real FHIR backend, which proves the policy engine ran):

```bash
curl -X POST "$URL/mcp" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -H "x-fhir-server-url: https://example.invalid" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "GetPatientSummary",
      "arguments": {
        "patientId": "demo-patient-mary-001",
        "role": "billing",
        "purpose": "billing"
      }
    }
  }'
```

You should get back a response with `"outcome": "error"` (FHIR backend unreachable) plus an `auditId` — confirming the broker pipeline ran end-to-end.

To exercise the happy path, point `x-fhir-server-url` at a real FHIR R4 server (e.g. a SMART-on-FHIR sandbox) with `x-fhir-access-token` set.

## Step 5 (optional): Custom domain

If you have a domain mapped via Cloud Run domain mappings:

```bash
gcloud run domain-mappings create \
  --service="$SERVICE" \
  --domain="medigate.yourdomain.com" \
  --region="$REGION"
```

Then add the domain to `ALLOWED_HOSTS` instead of using `*`:

```bash
gcloud run services update "$SERVICE" \
  --region "$REGION" \
  --update-env-vars="ALLOWED_HOSTS=medigate.yourdomain.com"
```

---

## Common operations

**Tail logs (request logs + console output):**

```bash
gcloud run services logs tail "$SERVICE" --region "$REGION"
```

**Re-deploy after code changes (same flags as first deploy reused via service config):**

```bash
gcloud run deploy "$SERVICE" --source . --region "$REGION"
```

**Update a single env var without redeploying the image:**

```bash
gcloud run services update "$SERVICE" \
  --region "$REGION" \
  --update-env-vars="ALLOWED_HOSTS=*"
```

**Roll back to a previous revision:**

```bash
gcloud run revisions list --service="$SERVICE" --region "$REGION"
gcloud run services update-traffic "$SERVICE" \
  --region "$REGION" \
  --to-revisions=<revision-name>=100
```

**Delete the service entirely:**

```bash
gcloud run services delete "$SERVICE" --region "$REGION"
```

---

## What this deploy is NOT

- **Not authenticated** at the network edge. The `/mcp` endpoint accepts any caller. Acceptable for a behind-the-scenes prototype, NOT for any environment that touches real PHI.
- **Not durable for audit.** Each Cloud Run instance has its own ephemeral filesystem. Audit rows written by one instance are gone when it recycles, and rows are not aggregated across instances. Replace `JsonlFileAuditSink` with a Cloud Logging-backed sink before relying on this for compliance.
- **Not multi-tenant.** Single project, single config tree. The `config/*.json` files are baked into the image — to change policies you redeploy.
- **Not fail-closed on audit.** v1 returns the response even if the audit write fails (documented in `audit/audit-sink.ts`).

These gaps are tracked in the design spec at `docs/superpowers/specs/2026-05-02-medigate-mvp-design.md` §12 and the README's "Security notes."

---

## Cost expectations (rough)

With `--min-instances=0`:

- **Idle:** $0/month. Cloud Run charges only for request time.
- **Per request:** ~2-5 cents per 1000 requests at 512Mi/1CPU and ~50ms broker pipeline (most time is the FHIR fetch).
- **Cold start:** ~2-5s for the first request after idle. Subsequent requests stay warm for a few minutes.
- **Cloud Build:** first build is included in free tier (120 build-minutes/day).

For a hackathon/portfolio demo this should stay well under $1/month even with daily testing.
