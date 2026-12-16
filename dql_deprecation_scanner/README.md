# DQL Deprecation Scanner

## What this does

`scanner.js` is a Dynatrace server-side JS runtime function that scans a tenant's
dashboards, notebooks, workflows, SLOs, and Davis anomaly detectors for deprecated
classic-topology DQL constructs embedded in their stored JSON/config — things like
`entityName()`, `entityAttr()`, `classicEntitySelector()`, `dt.entity.*`, classic
relationship bracket fields (`belongs_to[...]`, `runs[...]`, etc.), the old event
parallel arrays (`affected_entity_ids`/`types`, `related_entity_ids`/`types`), the old
Smartscape id arrays (`smartscape.affected_entity.ids`/`.types`), `dt.source_entity.type`,
and `id_classic` used outside a lookup predicate. Each hit is deprecated in favor of
Smartscape on Grail (`smartscapeNodes`, `getNodeName()`, `dt.smartscape.*`). Every
finding is reported as a Grail bizevent, plus one run-summary bizevent per scan, so a
companion dashboard (built separately) can show the customer exactly where deprecated
DQL still lives before they upgrade.

## Required OAuth scopes

Based on what `scanner.js` actually calls:

| Scope | Why |
|---|---|
| `document:documents:read` | List/read dashboards and notebooks via `@dynatrace-sdk/client-document` |
| `document:documents:admin` | `listDocuments`/`downloadDocumentContent` are called with `"admin-access": true` so the scan covers *every* user's dashboards/notebooks, not just the deploying user's |
| `automation:workflows:read` | `workflowsClient.getWorkflows()` to read workflow task definitions |
| `settings:objects:read` | `fetch` against `/platform/classic/environment-api/v2/settings/objects` for SLOs (`builtin:monitoring.slo`) and Davis anomaly detectors (`builtin:davis.anomaly-detectors`) |
| `storage:events:write` | Covers the bizevent ingest call to `/platform/classic/environment-api/v2/bizevents/ingest`. There is no separate `bizevents:write` scope — confirm this against the token you deploy with. |

Before deploying to a customer tenant, verify with:

```bash
dtctl exec function -f scanner.js --payload '{"dryRun":true}' --check-scopes
```

A missing scope on a customer tenant usually means the deploying token/app needs an
interactive re-grant (`dtctl auth login`), not a token re-store — OAuth scopes can't be
silently escalated.

## Deploy steps

1. Point `dtctl` at the target tenant:
   ```bash
   dtctl config use-context <target-context-name>
   ```
2. Verify scopes (see above).
3. Dry-run locally first to sanity-check findings before any bizevent ingest happens —
   `dryRun: true` skips the ingest step entirely and just returns the summary/findings:
   ```bash
   dtctl exec function -f scanner.js --payload '{"dryRun":true}'
   ```
4. Apply the workflow (a single `dynatrace.automations:run-javascript` task running
   `scanner.js`, weekly cron trigger + on-demand). `--write-id` stamps the new resource's
   id back into the file so the *next* apply updates in place instead of creating a
   duplicate:
   ```bash
   dtctl apply -f scanner.workflow.yaml --write-id --plain
   ```
5. Apply the findings dashboard, same `--write-id` pattern. Dashboards are private to the
   deploying user unless explicitly shared — `isPrivate: false` in the YAML is **not**
   enough on its own, so also pass `--share-environment read` (idempotent; safe to repeat
   on every re-apply):
   ```bash
   dtctl apply -f findings.dashboard.yaml --write-id --share-environment read --plain
   ```
   (On the reference tenant this dashboard was shared manually instead — `--share-environment
   read` is the documented reproducible equivalent used by this repo's other integrations,
   not independently re-confirmed against that tenant's share state.)
6. Trigger once to confirm the deployed workflow runs clean end-to-end (don't rely on the
   cron alone for first verification):
   ```bash
   dtctl exec workflow <id> --wait --show-results --timeout 3m --plain
   dtctl logs workflow-execution <execution-id> --plain
   ```

## Re-pointing at another tenant

Nothing in `scanner.js` is tenant-specific — re-pointing is just switching the `dtctl`
context (step 1 above). One caveat: `builtin:davis.anomaly-detectors` is the schema id
used here for DQL-based Davis detectors on the tenant this was built against. Schema
availability can vary by tenant/version, so verify it exists on the new tenant before
relying on that collector:

```bash
dtctl get settings --schema builtin:davis.anomaly-detectors -o json --plain
```

## Known scope boundaries

Be aware of what this scanner does **not** catch:

- **Legacy SLO entity-selector mini-language** — e.g. `filter: "type(\"SERVICE\"),tag(\"foo\")"`
  on `builtin:monitoring.slo` objects — is not flagged. It's a different, older selector
  syntax than the DQL constructs this scanner targets.
- **`builtin:anomaly-detection.metric-events`** (legacy static-threshold events) carries
  no DQL, so it isn't scanned at all.

## Running the self-check

```bash
node rules.selfcheck.mjs
```

This is a dependency-free, assert-based check of the `RULES` array (true-positive and
false-positive coverage per rule) — not a live tenant test.

## Cost note

This scanner costs a handful of API reads (documents, workflows, settings objects) plus
a small number of bizevent ingests per run — not Grail `fetch` scan bytes. Negligible.
