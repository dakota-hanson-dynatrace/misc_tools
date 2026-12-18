# AI Coding Agent Instructions

## Project Overview

This is a Dynatrace **Workflow** (Automation Engine) + **Dashboard** pair, same shape as
this repo's `custom_integrations/` entries, but it isn't a third-party-API integration —
it's a tenant self-audit tool. `scanner.js` (a `dynatrace.automations:run-javascript`
task) walks a tenant's own dashboards, notebooks, workflows, SLOs, and Davis anomaly
detectors for deprecated classic-topology DQL (`entityName()`, `dt.entity.*`,
`classicEntitySelector()`, and six related constructs — see the `RULES` array), and
reports every hit as a Grail bizevent plus one run-summary bizevent, so the companion
`findings.dashboard.yaml` can show exactly where deprecated DQL still lives before an
upgrade. No build step, no npm install for deployment — the whole thing is `scanner.js`'s
text pasted into the workflow YAML's `tasks.*.input.script`.

Read [README.md](README.md) first for scopes, deploy steps, and known scope boundaries
(what this deliberately does *not* catch). This file is for anyone about to *change* the
code.

## Files

- `app/` — a dt-app custom app (React + Strato UI, one `scan` app function) wrapping the same
  engine. `app/api/scanner.js` is a **copy** of `scanner.js`; run `npm run sync-scanner` in `app/`
  after any engine change (and re-embed the workflow YAML as before). The app function runs
  `runScan` as the signed-in user, ingests bizevents, and returns the findings; the UI loads history
  with `useDql`. Never commit `app/.dt-app/.tokens.json` (git-ignored).
- `scanner.js` — the whole scanner: `RULES` (9 deprecated-construct regexes + Smartscape
  replacement text), `walkStrings` (generic recursive string-value walker — works
  unmodified across dashboard/notebook/workflow/settings-object shapes, no per-schema
  parsing), four collectors (documents, workflows, SLOs, anomaly detectors), and the
  bizevent ingest. Also embedded verbatim inside `scanner.workflow.yaml` — **the two must
  be kept in sync by hand**; there's no build step that generates one from the other.
- `scanner.workflow.yaml` — weekly cron (`0 6 * * 1`) + on-demand trigger, one task.
- `findings.dashboard.yaml` — 10 tiles: markdown banner, 4 single-values (total findings,
  artifacts affected, high-confidence, scan errors), 3 bar charts (construct, artifact type,
  owner), 1 detail table, 1 per-run trend line, plus a multi-select `Owner` variable that
  filters every tile reading finding events. "Latest run" tiles pick the run via a
  `scan.run.id in [<newest summary event>]` subquery, not a variable — the run is never meant
  to be user-selectable. The trend and scan-errors tiles read summary events, so the Owner
  variable does not filter them.
- `rules.selfcheck.mjs` + `node_modules/@dynatrace-sdk/*` + `package.json` — a
  dependency-free self-check of `RULES` (true-positive + false-positive coverage per
  rule), runnable with plain `node rules.selfcheck.mjs`. The `node_modules` stub exists
  only so `scanner.js`'s `import { documentsClient } from "@dynatrace-sdk/client-document"`
  resolves under plain Node — real clients only exist inside the Dynatrace JS runtime,
  and the stub's exports are never called by the self-check. **Committed deliberately**,
  unlike normal `node_modules` — it's two one-line files, and without it the self-check
  can't run with zero setup, which is the whole point of having one.
- `README.md` — scopes, deploy steps, re-pointing at another tenant, known scope
  boundaries, cost note.

## Working with this repo

```bash
dtctl config use-context <target-context-name>
dtctl exec function -f scanner.js --payload '{"dryRun":true}' --check-scopes   # verify scopes first
dtctl exec function -f scanner.js --payload '{"dryRun":true}'                 # local dry-run, no ingest
dtctl apply -f scanner.workflow.yaml --write-id --plain                       # first apply: creates + stamps id into file
dtctl apply -f findings.dashboard.yaml --write-id --share-environment read --plain
dtctl exec workflow <id> --timeout 4m --plain                                  # waits by default (--wait was removed; use --no-wait to return immediately)
dtctl logs workflow-execution <execution-id> --plain
dtctl query 'fetch bizevents | filter event.provider == "dql.deprecation.scanner" | summarize count(), by:{event.type}' -o json --plain
```

If `dtctl` isn't installed/configured, load its Claude Code skill (`dtctl`) before
touching any of this — it documents the dashboard YAML schema and the `dt-js-runtime`
skill documents the JS sandbox (what's available, what isn't, the SDK catalog).

## Gotchas already discovered the hard way (don't rediscover these)

1. **`documentsClient.downloadDocumentContent` resolves to a `_Binary` wrapper whose
   `.data` is a `ReadableStream`, not a string or Buffer.** `await raw.text()` throws
   (`raw.text is not a function`). The fix is `await new Response(raw.data).text()`.
2. **`listDocuments`'s `filter` expression needs single quotes, not double.**
   `` filter: `type=="${type}"` `` fails with a token-recognition error; the DQL-ish
   filter DSL wants `` `type=='${type}'` ``.
3. **Concurrent bizevent ingest requests trip the platform's HTTP/2 flood guard.**
   `Promise.all`-ing 20 individual POSTs to `/platform/classic/environment-api/v2/bizevents/ingest`
   failed every one with `"too_many_data_frames" / detected excessive load generating
   behavior`. Two independent fixes compound: (a) the ingest endpoint accepts a **JSON
   array as one batched request** — confirmed each array element lands as its own
   bizevent — so send findings as `INGEST_BATCH_SIZE`-sized array batches, not one
   request per finding; (b) send those batches **sequentially**, not concurrently, even
   batched. If this ever needs to scan thousands of findings, raise `INGEST_BATCH_SIZE`
   before reintroducing any concurrency.
4. **Bizevents ingest needs `storage:events:write`, not a `bizevents:write` scope** —
   that scope doesn't exist. Don't go looking for one when a token is missing ingest
   permission.
5. **Two "anomaly detector" settings schemas exist on the same tenant; only one carries
   DQL.** `builtin:anomaly-detection.metric-events` is the legacy static-threshold form
   (no DQL, not scanned). `builtin:davis.anomaly-detectors` is the modern DQL-based form
   (`analyzer.input[].value` holds raw DQL) — that's the one `ANOMALY_DETECTOR_SCHEMA`
   points at. Verify the schema id still exists on a new tenant before trusting this
   collector (`dtctl get settings --schema builtin:davis.anomaly-detectors -o json --plain`);
   schema availability varies by tenant/version.
6. **The confidence-sort rank in `findings.dashboard.yaml`'s detail table is a hardcoded
   `if/else`, not a lookup table.** Fine as-is (only 4 fixed values: high / medium /
   informational / n/a) — if a new confidence level is ever added to `RULES`, add a case
   here too or it silently sorts to the bottom bucket.
7. **A dashboard's `isPrivate: false` is necessary but not sufficient for visibility.**
   Same gotcha documented in `../custom_integrations/oracle_fusion/AGENTS.md` — sharing
   is a separate action (`--share-environment read`, idempotent, safe to repeat on every
   re-apply). On the reference tenant this dashboard was shared manually instead of via
   that flag; the flag is the documented reproducible equivalent, not independently
   re-confirmed against that tenant's share state.
8. **Markdown link syntax in a table cell renders as literal text unless the column is
   declared `value: markdown`** via `visualizationSettings.table.columnTypeOverrides`.
   The detail table's `Artifact` column needs this to make `[name](url)` clickable —
   documented generally (not extension-specific) in this org's `dt-dashboard-design`
   Claude Code skill after being discovered here.
9. **Snippets for long matched strings must be centered on the regex match, not the
   string's start.** The first version of `scanContent` always took `value.slice(0, 300)`
   — for a long embedded script, the match could be thousands of characters past the
   snippet's end, making the finding look unactionable/unverifiable. `snippetAround()`
   fixes this by `exec`-ing the rule's regex and windowing `SNIPPET_RADIUS` chars on
   either side of `match.index`.
10. **The scanner will flag ITSELF unless excluded.** Its own workflow contains `scanner.js`
    verbatim (every RULE pattern appears as a string literal) and its own dashboard banner
    contains `entityName()` etc. in prose — so without a guard every run reports both as
    findings and inflates the totals. `scanContent` skips any artifact whose JSON contains
    the `SELF_MARKER` sentinel (`"dql.deprecation.scanner"`), which appears in the scanner's
    own workflow (its script) and dashboard (the tile filters) and in no customer artifact.
    If you rename the provider, keep `SELF_MARKER` equal to it.
11. **All three list calls needed pagination except workflows.** `documentsClient.listDocuments`
    returns one naive page of ~20 and a `nextPageKey`; advance it with **`pageKey`
    (camelCase)** — `page-key` (kebab) is silently ignored and would infinite-loop. A real
    tenant had 237 dashboards; the un-paginated first cut scanned only 20. Settings v2
    paginates via `nextPageKey` (which must be sent **alone** — all other query params are
    ignored once it's set). `workflowsClient.getWorkflows({})` returns `{count, results}`
    with every workflow and **no** pagination, so it's left as a single call.
12. **A content-fetch failure is a scan gap, not a finding.** Earlier these were pushed into
    the findings array with `ruleId: "scanError"`, so they counted in `total_findings` /
    `artifacts_affected` and showed in the detail table. Collectors now return
    `{findings, errors}`; errors feed only `scan.collector_errors` on the summary event.
13. **`\b` is the wrong boundary for DQL identifiers.** `\b(runs)\s*\[` false-positives on
    JS/property access like `foo.runs[0]` because `\b` is satisfied after a dot; likewise
    a bare `dt\.entity\.` matches inside `xdt.entity.host`. Both rules use a negative
    lookbehind (`(?<![.\w])` / `(?<![\w.])`) instead. The self-check has clean snippets for
    each (`result.runs[0]`, `xdt.entity.host`) so a regression fails `node rules.selfcheck.mjs`.
14. **The deployed workflow runs under the owner's scopes, not your `dtctl` token.** A
    `dryRun` under your token can read more artifacts than the scheduled run if the owner
    lacks `document:documents:admin`. The gap surfaces as `scan.collector_errors > 0` on the
    summary bizevent, not as a hard failure.
15. **SLOs live in the SLO service, not the `builtin:monitoring.slo` schema.** That schema holds
    only legacy metric-expression SLOs (no DQL). Grail SLOs come from `/platform/slo/v1/slos`
    (`slo:slos:read`) with the DQL in `customSli.indicator`; template SLOs have no `customSli`
    and are skipped. Pagination uses kebab-case `page-key` (the opposite of Documents'
    camelCase `pageKey`; the wrong one is silently ignored). The key carries `page-size`, so
    send it alone. SLOs expose no owner.
16. **Owner names need `getActiveUsersForOrganizationalLevelPost` with a bare UUID array body**
    (`body: [uuid, ...]`; `{uuids}`/`{uuid}`/`{userUuids}` objects all 400). `levelId` comes from
    `getEnvironmentId()`. Only active users resolve. Unresolved owners are labelled, not shown as
    UUIDs: `Dynatrace (built-in app)` when `originAppId` starts with `dynatrace.` (platform
    identity, ~63% of ditmar findings), else `Inactive user (xxxxxxxx)`. Anomaly detectors expose
    no owner either. The dashboard Owner column is `coalesce(artifact.owner_name, artifact.owner)`.

17. **Bizevent retention is 35 days, not "all history".** The events land in `default_bizevents`
    (`retentionDays: 35` on ditmar), so every tile looks back `now()-35d` (a weekly scan always
    leaves its latest run in that window) and the trend tile shows about five runs. A 2-year
    lookback returned the same five points but scanned ~1.3 GB. A longer burn-down needs a
    longer-retention bucket first, then wider `from:` windows.

18. **App-specific gotchas (dt-app).** `useDql` and `dtctl query` cap results at 1000 records
    unless `maxResultRecords` / `--max-result-records` is set (the app silently showed 1000 of 1290
    findings until fixed). The app manifest `description` must be 80 characters or fewer. An app
    function called through `dtctl exec function my.dql.deprecation.scanner/scan` returns
    `{statusCode, body: "<json string>"}` and ignores `--payload` as the function argument, so it
    ran a non-dry scan (the UI's `functions.call(...).json()` gets the parsed body). The app
    function takes ~35 s on ditmar and returns ~1.1 MB for 1290 findings; if a larger tenant hits the
    function timeout, split the scan per collector.

19. **Custom apps are scanned from executed queries, not source.** App DQL lives in bundled JS
    with no API, so `collectCustomAppFindings` reads `dt.system.query_executions` (35 days,
    `client.application_context` not `dynatrace.*`, needs `storage:system:read`), prefilters with
    `contains()`, and feeds `{queries:[...]}` per app through `scanContent` (locations look like
    `queries[3]`). It only sees queries that ran; owner is unavailable. The first scan right after
    a `dt-app deploy` can still run the previous function version: rerun before trusting a
    missing collector.

## Verification approach

Unlike some sibling integrations in this repo, **this one has been fully exercised
end-to-end against a live tenant**, not just verified via `dtctl verify query` / schema
round-tripping:

- `node rules.selfcheck.mjs` — all 9 rules, true-positive + false-positive coverage,
  passes.
- `dtctl exec function -f scanner.js --payload '{"dryRun":true}'` run directly against a
  live tenant — found genuine, hand-verified findings (checked full match context for
  several, including one truncated-snippet case that led to gotcha #9) with zero false
  positives across all 9 rules.
- Real (non-dry) run — confirmed batched bizevent ingest lands correctly in Grail
  (`fetch bizevents | summarize count(), by:{event.type}` matched the in-process finding
  count exactly).
- `scanner.workflow.yaml` applied and triggered via `dtctl exec workflow <id> --timeout
  4m --plain` (waits by default), execution reached `SUCCESS`, and the resulting bizevents
  showed up as a distinct, later `scan.run.id` — confirming it works as an actual deployed
  workflow task, not just via `dtctl exec function`.
- `findings.dashboard.yaml` applied, and every tile's DQL re-run directly via `dtctl
  query` against live data before and after the workflow-triggered run, confirming the
  "latest run" tiles track the newest run automatically.

All of the above was re-run after the accuracy-review fixes (gotchas 10-14): the post-fix
deployed run reported 1281 findings across 128 artifacts with `scan.collector_errors: 0`
and `scan.ingest_errors: 0`, the finding-event count in Grail matched `scan.total_findings`
exactly (after a ~1-2 min ingest lag), and the scanner's own workflow and dashboard were
absent from the findings.

## Where to pick this up

- Legacy SLO entity-selector syntax (`type("SERVICE"),tag("foo")` on
  `builtin:monitoring.slo` objects) is not read at all now (gotcha 15). It is a different, older
  selector language than the DQL constructs `RULES` targets. If a customer needs that covered
  too, it needs its own collector and rule family.
- `scanner.js` is duplicated by hand into `scanner.workflow.yaml`'s `input.script`. If
  this project grows, consider a small build step that generates the workflow YAML from
  `scanner.js` rather than keeping both in sync manually — not done here because at one
  file's size it would be more code than the problem it solves.
