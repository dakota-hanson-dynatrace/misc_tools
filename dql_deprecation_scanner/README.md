# DQL Deprecation Scanner

## What this does

`scanner.js` is a Dynatrace server-side JS runtime function that scans a tenant's
dashboards, notebooks, workflows, SLOs, Davis anomaly detectors, and custom apps (via their executed queries) for deprecated
classic-topology DQL constructs embedded in their stored JSON/config — things like
`entityName()`, `entityAttr()`, `classicEntitySelector()`, `dt.entity.*`, classic
relationship bracket fields (`belongs_to[...]`, `runs[...]`, etc.), the old event
parallel arrays (`affected_entity_ids`/`types`, `related_entity_ids`/`types`), the old
Smartscape id arrays (`smartscape.affected_entity.ids`/`.types`), `dt.source_entity.type`,
and `id_classic` (flagged as *informational* — presence only; a regex can't tell a valid
`in(id_classic, {...})` lookup predicate from an output/join misuse, so verify by hand).
Each hit is deprecated in favor of
Smartscape on Grail (`smartscapeNodes`, `getNodeName()`, `dt.smartscape.*`). Every
finding is reported as a Grail bizevent, plus one run-summary bizevent per scan, so a
companion dashboard (built separately) can show the customer exactly where deprecated
DQL still lives before they upgrade.

## Interactive app

`app/` is a custom Dynatrace app built on the same engine and is the recommended way to use the
scanner: a "Run scan" button, live results in a filterable table, charts, scan history from the same
business events, and CSV export. It also scans custom apps via their executed queries. Keep this
workflow + dashboard only if you want a scheduled cadence. See [app/README.md](app/README.md).

## Required OAuth scopes

Based on what `scanner.js` actually calls:

| Scope | Why |
|---|---|
| `document:documents:read` | List/read dashboards and notebooks via `@dynatrace-sdk/client-document` |
| `document:documents:admin` | `listDocuments`/`downloadDocumentContent` are called with `"admin-access": true` so the scan covers *every* user's dashboards/notebooks, not just the deploying user's |
| `automation:workflows:read` | `workflowsClient.getWorkflows()` to read workflow task definitions |
| `settings:objects:read` | `fetch` against `/platform/classic/environment-api/v2/settings/objects` for Davis anomaly detectors (`builtin:davis.anomaly-detectors`) |
| `slo:slos:read` | `fetch` against `/platform/slo/v1/slos` to read Grail SLO definitions (`customSli.indicator` holds the DQL) |
| `storage:system:read` | Query `dt.system.query_executions` to find custom apps (non-`dynatrace.*`) whose executed queries use deprecated DQL. Sees only queries that ran in the last 35 days, not app source. |
| `iam:users:read` | Resolve dashboard/notebook/workflow owner UUIDs to names via `@dynatrace-sdk/client-iam`. Optional: without it the Owner column falls back to labels like `Inactive user (xxxxxxxx)` and `scan.collector_errors` is incremented. |
| `storage:events:write` | Covers the bizevent ingest call to `/platform/classic/environment-api/v2/bizevents/ingest`. There is no separate `bizevents:write` scope — confirm this against the token you deploy with. |

Before deploying to a customer tenant, verify with:

```bash
dtctl exec function -f scanner.js --payload '{"dryRun":true}' --check-scopes
```

A missing scope on a customer tenant usually means the deploying token/app needs an
interactive re-grant (`dtctl auth login`), not a token re-store — OAuth scopes can't be
silently escalated.

Note on the deployed workflow's identity: when the workflow runs on its schedule, its
permissions come from the workflow owner/actor, not from the `dtctl` token you dry-ran
with. A dry-run under your token can succeed while the scheduled run reads fewer artifacts
if the owner lacks `document:documents:admin`. The run-summary bizevent records
`scan.collector_errors` to make that gap visible.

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
4. Apply the workflow (`scanner.workflow.yaml` embeds `scanner.js` verbatim in its
   Run-JavaScript task). `--write-id` stamps the created id back into the file so re-applies
   update in place rather than creating duplicates:
   ```bash
   dtctl apply -f scanner.workflow.yaml --write-id --plain
   ```
   If you edit `scanner.js`, re-embed it before applying (the script is duplicated by hand):
   ```bash
   # keep the YAML header through "script: |", re-indent scanner.js 8 spaces beneath it
   ```
5. Apply the findings dashboard (authored separately from the scanner; both live here):
   ```bash
   dtctl apply -f findings.dashboard.yaml --write-id --plain
   ```
6. Trigger one run and confirm it reaches SUCCESS and that bizevents land:
   ```bash
   dtctl exec workflow <workflow-id> --timeout 4m --plain   # waits by default
   dtctl query 'fetch bizevents, from:now()-30m | filter event.provider == "dql.deprecation.scanner" | summarize count(), by:{event.type}' --plain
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

## Data retention

Findings and run summaries are bizevents, which land in `default_bizevents` (35 days by default),
so the dashboard looks back 35 days and the per-run trend tile shows at most that many runs
(about five on the weekly schedule). To keep a longer burn-down, extend that bucket's retention
or route `event.provider == "dql.deprecation.scanner"` to a custom bucket, then widen the
`from:now()-35d` windows in `findings.dashboard.yaml`.

## Known scope boundaries

Be aware of what this scanner does **not** catch:

- **Legacy (Gen2) SLOs** in the `builtin:monitoring.slo` settings schema are not read. They
  use metric expressions and an entity-selector mini-language (e.g.
  `type("SERVICE"),tag("foo")`), not DQL, so there is nothing for this scanner to match.
  Only SLOs served by the SLO service (`/platform/slo/v1/slos`) with a `customSli` are scanned.
- **Owner names** are resolved for dashboards, notebooks and workflows only. SLOs and Davis
  anomaly detectors expose no owner. Owners the IAM lookup can't resolve show as
  `Dynatrace (built-in app)` (content installed by a `dynatrace.*` app) or
  `Inactive user (xxxxxxxx)`.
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
