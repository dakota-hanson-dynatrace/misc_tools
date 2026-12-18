# DQL Deprecation Scanner (custom app)

A Dynatrace app that finds dashboards, notebooks, workflows, SLOs, Davis anomaly detectors and custom apps (via their executed queries)
using deprecated classic DQL (`entityName()`, `entityAttr()`, `dt.entity.*`,
`classicEntitySelector()` and related constructs) and shows the Smartscape replacement for each.

This app is the primary way to use the scanner. The earlier workflow + dashboard version (scheduled
weekly scan) is kept in `workflow/` as an optional add-on and shares the same scan engine
(`api/scanner.js` is a copy of the engine; run `npm run sync-scanner` after changing it).

## What it does

- **Run scan** runs the engine as an app function as the signed-in user (about 30 s on a tenant
  with ~240 dashboards) and shows the findings immediately.
- Every scan also ingests its findings and a run summary as business events (provider
  `dql.deprecation.scanner`, the same schema the workflow uses), so the app can reload the last run
  without rescanning, plot findings per run, and switch between earlier runs.
- KPI tiles (findings, artifacts affected, high confidence, scan errors), bar charts of findings by
  construct and by owner, a stacked bar chart of artifacts affected by type for each scan run, and a
  line chart of total findings per run.
- Filter by owner, artifact type (dashboard, notebook, workflow, slo, anomaly-detector, custom-app),
  construct and confidence; export the filtered table as CSV.
- Custom apps are scanned from the DQL they actually executed in the last 35 days
  (`dt.system.query_executions`), so a code path nobody ran is not seen. They have no owner.
- Scan errors (artifacts that could not be read, failed ingest batches) are shown, not hidden.

History lives in `default_bizevents`, which keeps 35 days by default. There is no scheduler in an
app: history only grows when someone runs a scan. Deploy the optional [workflow](workflow/README.md) if a
regular cadence matters, since both write the same events.

## Required scopes

Declared in `app.config.json`:

| Scope | Why |
|---|---|
| `document:documents:read`, `document:documents:admin` | Read every user's dashboards and notebooks |
| `automation:workflows:read` | Workflow tasks and triggers |
| `settings:objects:read` | Davis anomaly detectors |
| `slo:slos:read` | Grail SLO definitions |
| `storage:system:read` | `dt.system.query_executions`: custom apps running deprecated DQL (executed queries from the last 35 days only; owner is not available) |
| `iam:users:read` | Owner names |
| `storage:events:write` | Ingest findings as business events |
| `storage:events:read`, `storage:bizevents:read`, `storage:buckets:read` | Scan history queries (without `storage:buckets:read` they return 0 rows silently) |

Because the function runs as the viewing user, a user without document admin rights only sees
what they can read; the scan reports errors instead of failing.

## Build and deploy

```bash
npm install
npm run lint
npm run deploy        # needs app-engine:apps:install; bump app.version in app.config.json each time
```

Set `environmentUrl` in `app.config.json` to the target tenant first.

## Notes

- Grail caps query results at 1000 records unless asked; the findings query passes
  `maxResultRecords: 10000`.
- The app manifest `description` is limited to 80 characters.
