// Deprecated-DQL usage scanner.
// Walks dashboards, notebooks, workflows, SLOs and Davis anomaly detectors for
// classic-topology DQL constructs (entityName(), dt.entity.*, etc.) that are
// deprecated in favor of Smartscape on Grail, and reports findings.
//
// ponytail: single file, no framework. Run standalone via
//   dtctl exec function -f scanner.js --payload '{"dryRun":true}'
// before it is ever wrapped into a workflow task.

import { documentsClient } from "@dynatrace-sdk/client-document";
import { workflowsClient } from "@dynatrace-sdk/client-automation";
import { usersAndGroupsClient } from "@dynatrace-sdk/client-iam";
import { getEnvironmentId } from "@dynatrace-sdk/app-environment";
import { queryExecutionClient } from "@dynatrace-sdk/client-query";

// Sentinel that appears in the scanner's own workflow (its script) and its findings
// dashboard (the tile filters), and in no legitimate customer artifact. Used both as the
// bizevent provider and to skip the scanner's own artifacts so it never self-flags.
const SELF_MARKER = "dql.deprecation.scanner";

// ---------------------------------------------------------------------------
// Ruleset: deprecated construct -> Smartscape replacement.
// Order matters only for readability; each rule is tested independently.
// ---------------------------------------------------------------------------
export const RULES = [
  {
    id: "entityName",
    label: "entityName()",
    // function call form only — avoids matching the unrelated word "entityName" in prose
    regex: /\bentityName\s*\(/,
    confidence: "high",
    replacement: "Use `name` when querying Smartscape nodes directly, or getNodeName(id) in signal/edge queries.",
  },
  {
    id: "entityAttr",
    label: "entityAttr()",
    regex: /\bentityAttr\s*\(/,
    confidence: "high",
    replacement: "Use a direct Smartscape node field, or getNodeField(id, \"field\").",
  },
  {
    id: "classicEntitySelector",
    label: "classicEntitySelector()",
    regex: /\bclassicEntitySelector\s*\(/,
    confidence: "high",
    replacement: "Convert selector filters to Smartscape node filters; replace fromRelationship/toRelationship with traverse.",
  },
  {
    id: "dt.entity",
    label: "dt.entity.* (classic entity type)",
    // dt.entity.<word>, optionally backtick-quoted, as a dimension/fetch source.
    // Left-boundary guard so it won't fire inside a longer identifier (e.g. xdt.entity.host).
    regex: /(?<![\w.])`?dt\.entity\.[a-zA-Z_][a-zA-Z0-9_]*`?/,
    confidence: "high",
    replacement: "Use smartscapeNodes <TYPE> for pure entity lists, or dt.smartscape.* dimensions in signal queries.",
  },
  {
    id: "classicRelationshipField",
    label: "classic relationship field (belongs_to[...]/runs[...]/instance_of[...]/clustered_by[...])",
    // Left-boundary guard (not \b): \b is satisfied after a dot, so plain \b would
    // false-positive on JS/property access like foo.runs[0].
    regex: /(?<![.\w])(belongs_to|runs|instance_of|clustered_by)\s*\[/,
    confidence: "medium",
    replacement: "Use traverse, smartscapeEdges, or references[...] (static edges only).",
  },
  {
    id: "eventParallelArrays",
    label: "affected_entity_ids/types or related_entity_ids/types",
    regex: /\b(affected|related)_entity_(ids|types)\b/,
    confidence: "high",
    replacement: "Use smartscape.affected_entities / smartscape.related_entities (record[] with id, type, name).",
  },
  {
    id: "oldSmartscapeIdArrays",
    label: "smartscape.affected_entity.ids/.types or smartscape.related_entity.ids/.types",
    regex: /\bsmartscape\.(affected|related)_entity\.(ids|types)\b/,
    confidence: "high",
    replacement: "Use the newer smartscape.affected_entities / smartscape.related_entities record array.",
  },
  {
    id: "dtSourceEntityType",
    label: "dt.source_entity.type",
    regex: /\bdt\.source_entity\.type\b/,
    confidence: "high",
    replacement: "Use dt.smartscape_source.type.",
  },
  {
    id: "idClassicOutput",
    label: "id_classic present (verify it's only inside a smartscapeNodes lookup predicate)",
    // A plain \bid_classic\b can't tell a legit lookup predicate (in(id_classic, {...}))
    // from an output/join misuse, so this is informational: it flags presence for review.
    regex: /\bid_classic\b/,
    confidence: "informational",
    replacement: "id_classic is a temporary migration aid: valid only inside a smartscapeNodes lookup predicate, not as an output/join field.",
  },
];

// Fields deliberately NOT flagged (false-positive risk), documented for reviewers:
//   entity.name / entityId as plain output aliases — these are legitimate in
//   already-migrated queries, e.g. `fields entity.name = name`.

/**
 * Recursively walk every string value in an arbitrary JS object/array,
 * yielding {path, value} pairs. `path` is a human-readable breadcrumb
 * (e.g. "tiles.3.query") used to locate the finding later.
 */
export function* walkStrings(node, path = "") {
  if (node == null) return;
  if (typeof node === "string") {
    yield { path, value: node };
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      yield* walkStrings(node[i], path ? `${path}[${i}]` : `[${i}]`);
    }
    return;
  }
  if (typeof node === "object") {
    for (const key of Object.keys(node)) {
      yield* walkStrings(node[key], path ? `${path}.${key}` : key);
    }
  }
}

/** Walk the nearest-title helper: looks for a `title`/`name` sibling near a given path's root segment. */
function nearestLabel(rootObj, path) {
  // best-effort: look at top-level title/name/summary fields of the artifact itself
  return rootObj.title || rootObj.name || rootObj.summary || rootObj.displayName || null;
}

const SNIPPET_RADIUS = 150;

/** Trim a long string to a window centered on the regex's first match, not the string's start. */
function snippetAround(value, regex) {
  if (value.length <= SNIPPET_RADIUS * 2) return value;
  const m = regex.exec(value);
  const matchIdx = m ? m.index : 0;
  const start = Math.max(0, matchIdx - SNIPPET_RADIUS);
  const end = Math.min(value.length, matchIdx + SNIPPET_RADIUS);
  return (start > 0 ? "…" : "") + value.slice(start, end) + (end < value.length ? "…" : "");
}

/**
 * Scan one parsed artifact's content object against RULES.
 * Returns an array of findings (deduped by rule+path within this artifact).
 */
export function scanContent(content, artifact) {
  const findings = [];
  const seen = new Set();
  // Skip the scanner's own workflow/dashboard: their content necessarily contains the
  // provider sentinel and every RULE pattern (as string literals), so they would self-flag.
  if (JSON.stringify(content).includes(SELF_MARKER)) return findings;
  for (const { path, value } of walkStrings(content)) {
    for (const rule of RULES) {
      if (rule.regex.test(value)) {
        const key = `${rule.id}::${path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          artifactType: artifact.type,
          artifactId: artifact.id,
          artifactName: artifact.name || nearestLabel(content, path) || artifact.id,
          owner: artifact.owner || null,
          originApp: artifact.originApp || null,
          location: path,
          ruleId: rule.id,
          ruleLabel: rule.label,
          confidence: rule.confidence,
          snippet: snippetAround(value, rule.regex),
          replacement: rule.replacement,
          deepLink: artifact.deepLink || null,
        });
      }
    }
  }
  return findings;
}

function deepLinkFor(type, id) {
  switch (type) {
    case "dashboard":
      return `/ui/apps/dynatrace.dashboards/dashboard/${id}`;
    case "notebook":
      return `/ui/apps/dynatrace.notebooks/notebook/${id}`;
    case "workflow":
      return `/ui/apps/dynatrace.automations/workflows/${id}`;
    case "slo":
      return `/ui/apps/dynatrace.slo/slos`;
    case "custom-app":
      return `/ui/apps/${id}`;
    case "anomaly-detector":
      return `/ui/intent/dynatrace.davis.anomalydetection/open_anomaly_detector_schema#%7B%22dt.settings.object_id%22%3A%22${id}%22%2C%22dt.settings.schema_id%22%3A%22builtin%3Adavis.anomaly-detectors%22%7D`;
    default:
      return null;
  }
}

/** Collector: dashboards + notebooks via the Document service (admin access = all owners). */
async function collectDocumentFindings(type) {
  const findings = [];
  const errors = [];
  // listDocuments returns one naive page (20) plus nextPageKey — loop via `pageKey`
  // (camelCase; `page-key` is silently ignored) or large tenants are scanned in part.
  let pageKey;
  do {
    let page;
    try {
      const args = { filter: `type=='${type}'`, "admin-access": true };
      if (pageKey) args.pageKey = pageKey;
      page = await documentsClient.listDocuments(args);
    } catch (err) {
      errors.push(`listDocuments(${type}): ${err?.message || err}`);
      break;
    }

    for (const doc of page.documents || []) {
      let content;
      try {
        const raw = await documentsClient.downloadDocumentContent({
          id: doc.id,
          "admin-access": true,
        });
        // downloadDocumentContent resolves to a _Binary wrapper whose `.data` is a
        // ReadableStream, not a string/Buffer — Response(...).text() drains it.
        const text = await new Response(raw.data).text();
        content = JSON.parse(text);
      } catch (err) {
        // A per-document read failure is a scan gap, not a finding — keep it out of
        // the findings count and surface it via the summary's collector-error total.
        errors.push(`downloadDocumentContent(${type} ${doc.id} "${doc.name}"): ${err?.message || err}`);
        continue;
      }

      const artifactMeta = {
        type,
        id: doc.id,
        name: doc.name,
        owner: doc.owner,
        originApp: doc.originAppId,
        deepLink: deepLinkFor(type, doc.id),
      };
      findings.push(...scanContent(content, artifactMeta));
    }
    pageKey = page.nextPageKey;
  } while (pageKey);
  return { findings, errors };
}

/** Collector: workflows via the Automation API. getWorkflows returns all workflows
 *  ({count, results}, no pagination) and already inlines `tasks`. */
async function collectWorkflowFindings() {
  const findings = [];
  let list;
  try {
    list = await workflowsClient.getWorkflows({});
  } catch (err) {
    return { findings, errors: [`getWorkflows: ${err?.message || err}`] };
  }
  for (const w of list.results || []) {
    const artifactMeta = {
      type: "workflow",
      id: w.id,
      name: w.title,
      owner: w.owner || null,
      deepLink: deepLinkFor("workflow", w.id),
    };
    // Scan tasks and trigger (event/Davis triggers carry DQL too); skip the rest of the
    // workflow to avoid noise from metadata like modificationInfo timestamps.
    findings.push(...scanContent({ tasks: w.tasks, trigger: w.trigger }, artifactMeta));
  }
  return { findings, errors: [] };
}

/**
 * Collector: settings-schema-backed config (Davis anomaly detectors).
 * Generic over schema id; the objects are plain settings with DQL-ish strings
 * nested somewhere in `value`.
 */
async function collectSettingsFindings(schemaId, artifactType) {
  const findings = [];
  const errors = [];
  const base = `/platform/classic/environment-api/v2/settings/objects?schemaIds=${encodeURIComponent(schemaId)}&fields=objectId,value,summary`;
  // Settings v2 paginates: follow nextPageKey (which must be sent alone — all other query
  // params are ignored once it is set) until exhausted.
  let nextPageKey;
  do {
    let body;
    try {
      const url = nextPageKey
        ? `/platform/classic/environment-api/v2/settings/objects?nextPageKey=${encodeURIComponent(nextPageKey)}`
        : base;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (err) {
      errors.push(`settings(${schemaId}): ${err?.message || err}`);
      break;
    }
    for (const obj of body.items || []) {
      const artifactMeta = {
        type: artifactType,
        id: obj.objectId,
        name: obj.summary || obj.objectId,
        owner: null,
        deepLink: deepLinkFor(artifactType, obj.objectId),
      };
      findings.push(...scanContent(obj.value || {}, artifactMeta));
    }
    nextPageKey = body.nextPageKey;
  } while (nextPageKey);
  return { findings, errors };
}

/** Collector: Grail SLOs via the SLO service. The legacy builtin:monitoring.slo settings schema
 *  holds only metric-expression SLOs (no DQL), so DQL lives in `customSli.indicator` here. */
async function collectSloFindings() {
  const findings = [];
  const errors = [];
  // The SLO service paginates via kebab-case `page-key` (unlike Documents' camelCase `pageKey`;
  // the wrong one is silently ignored). The key carries page-size, so it is sent alone.
  let pageKey;
  do {
    let body;
    try {
      const url = pageKey
        ? `/platform/slo/v1/slos?page-key=${encodeURIComponent(pageKey)}`
        : "/platform/slo/v1/slos?page-size=500";
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (err) {
      errors.push(`slos: ${err?.message || err}`);
      break;
    }
    for (const slo of body.slos || []) {
      if (!slo.customSli) continue; // template-based SLOs carry no DQL of their own
      const artifactMeta = {
        type: "slo",
        id: slo.id,
        name: slo.name,
        owner: null, // the SLO API exposes no owner
        deepLink: deepLinkFor("slo", slo.id),
      };
      findings.push(...scanContent({ customSli: slo.customSli }, artifactMeta));
    }
    pageKey = body.nextPageKey;
  } while (pageKey);
  return { findings, errors };
}

// Custom-app DQL lives in bundled JS that no API exposes, so scan the queries apps actually ran.
// shortcut: sees only queries executed in the lookback window (a code path nobody ran is
// invisible) and caps at 5000 distinct app+query pairs; upgrade path is a source scan of the app.
const CUSTOM_APP_QUERY = `fetch dt.system.query_executions, from:now()-35d
| filter isNotNull(client.application_context) and not startsWith(client.application_context, "dynatrace.")
| filter contains(query_string, "entityName") or contains(query_string, "entityAttr")
    or contains(query_string, "classicEntitySelector") or contains(query_string, "dt.entity.")
    or contains(query_string, "_entity_") or contains(query_string, "_entity.")
    or contains(query_string, "[") or contains(query_string, "dt.source_entity")
    or contains(query_string, "id_classic")
| summarize runs = count(), by: {app = client.application_context, query_string}
| sort runs desc
| limit 5000`;

/** Collector: custom (non-dynatrace.*) apps, from executed-query history in Grail. The cheap
 *  contains() prefilter is a superset of RULES; scanContent stays the one matcher. */
async function collectCustomAppFindings() {
  const findings = [];
  const errors = [];
  let records;
  try {
    const start = await queryExecutionClient.queryExecute({
      body: { query: CUSTOM_APP_QUERY, requestTimeoutMilliseconds: 60000, maxResultRecords: 5000 },
    });
    let resp = start;
    // QueryPollResponse has no requestToken: keep the one from queryExecute.
    if (start.state === "RUNNING" && start.requestToken) {
      do {
        resp = await queryExecutionClient.queryPoll({ requestToken: start.requestToken });
      } while (resp.state === "RUNNING");
    }
    if (resp.state !== "SUCCEEDED") throw new Error(`query state ${resp.state}`);
    records = resp.result?.records || [];
  } catch (err) {
    return { findings, errors: [`customApps(query_executions): ${err?.message || err}`] };
  }

  const names = {};
  try {
    const res = await fetch("/platform/app-engine/registry/v1/apps");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const a of (await res.json()).apps || []) names[a.id] = a.name;
  } catch (err) {
    errors.push(`customApps(app names): ${err?.message || err}`); // ids are shown instead
  }

  const byApp = {};
  for (const r of records) {
    const q = r.query_string;
    // Skip the scanner's own queries (its provider sentinel appears in them).
    if (!r.app || typeof q !== "string" || q.includes(SELF_MARKER)) continue;
    (byApp[r.app] ||= []).push(q);
  }
  for (const [app, queries] of Object.entries(byApp)) {
    findings.push(
      ...scanContent(
        { queries },
        { type: "custom-app", id: app, name: names[app] || app, owner: null, deepLink: deepLinkFor("custom-app", app) },
      ),
    );
  }
  return { findings, errors };
}

/** Resolve owner UUIDs to "Name Surname" in place (f.ownerName). Owners the IAM lookup can't
 *  resolve are labelled rather than shown as a raw UUID: content installed by a Dynatrace app
 *  (originAppId dynatrace.*) is owned by a platform identity, anything else is a user that is
 *  no longer active. A lookup failure takes the same labels, so the column is never blank. */
async function resolveOwnerNames(findings) {
  const errors = [];
  const uuids = [...new Set(findings.map((f) => f.owner).filter(Boolean))];
  const names = {};
  try {
    const levelId = getEnvironmentId();
    for (let i = 0; i < uuids.length; i += 100) {
      // The POST body is a bare UUID array; {uuids}/{uuid} objects are rejected with 400.
      const r = await usersAndGroupsClient.getActiveUsersForOrganizationalLevelPost({
        levelType: "environment",
        levelId,
        body: uuids.slice(i, i + 100),
      });
      for (const u of r.results || []) names[u.uid] = `${u.name} ${u.surname}`.trim();
    }
  } catch (err) {
    errors.push(`resolveOwnerNames: ${err?.message || err}`);
  }
  for (const f of findings) {
    f.ownerName = !f.owner
      ? null
      : names[f.owner] ||
        (f.originApp?.startsWith("dynatrace.") ? "Dynatrace (built-in app)" : `Inactive user (${f.owner.slice(0, 8)})`);
  }
  return errors;
}
const ANOMALY_DETECTOR_SCHEMA = "builtin:davis.anomaly-detectors"; // DQL-based detectors only;
// builtin:anomaly-detection.metric-events (legacy static-threshold events) carries no DQL.

const BIZEVENT_PROVIDER = SELF_MARKER;
const INGEST_PATH = "/platform/classic/environment-api/v2/bizevents/ingest";
// The ingest endpoint accepts a JSON array as one batched request (confirmed: each array
// element lands as its own bizevent). Keep batches well under the 5 MB/request limit.
// ponytail: batches are sent one at a time, not concurrently — concurrent requests tripped
// the platform's HTTP/2 flood guard ("too_many_data_frames") during testing. If this ever
// needs to scan thousands of findings, raise BATCH_SIZE before adding concurrency back.
const INGEST_BATCH_SIZE = 50;

async function ingestBatch(events) {
  const res = await fetch(INGEST_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(events),
  });
  if (!res.ok) {
    throw new Error(`bizevent batch ingest failed: HTTP ${res.status} ${await res.text()}`);
  }
}

function findingToEvent(runId, f) {
  return {
    "event.provider": BIZEVENT_PROVIDER,
    "event.type": "dql_deprecation_finding",
    "scan.run.id": runId,
    "artifact.type": f.artifactType,
    "artifact.id": f.artifactId,
    "artifact.name": f.artifactName,
    "artifact.owner": f.owner,
    "artifact.owner_name": f.ownerName,
    "artifact.deep_link": f.deepLink,
    "finding.location": f.location,
    "finding.rule_id": f.ruleId,
    "finding.rule_label": f.ruleLabel,
    "finding.confidence": f.confidence,
    "finding.snippet": f.snippet,
    "finding.replacement": f.replacement,
  };
}

/** Ingest every finding plus one run-summary event. Errors are collected, not thrown — a
 *  partial ingest failure shouldn't hide the findings already computed. Batches are sent
 *  sequentially (see INGEST_BATCH_SIZE note). */
async function ingestFindings(runId, findings, summary) {
  const errors = [];
  const events = findings.map((f) => findingToEvent(runId, f));
  for (let i = 0; i < events.length; i += INGEST_BATCH_SIZE) {
    const batch = events.slice(i, i + INGEST_BATCH_SIZE);
    try {
      await ingestBatch(batch);
    } catch (err) {
      errors.push(String(err?.message || err));
    }
  }
  try {
    await ingestBatch([
      {
        "event.provider": BIZEVENT_PROVIDER,
        "event.type": "dql_deprecation_scan_summary",
        "scan.run.id": runId,
        "scan.total_findings": summary.totalFindings,
        "scan.artifacts_affected": summary.artifactsAffected,
        "scan.collector_errors": summary.errors.length,
        // Count of finding-batch ingest failures before this summary was sent. When > 0 the
        // finding-level tiles undercount vs scan.total_findings — the mismatch is expected.
        "scan.ingest_errors": errors.length,
      },
    ]);
  } catch (err) {
    errors.push(String(err?.message || err));
  }
  return errors;
}

export async function runScan({ dryRun = false } = {}) {
  const runId = new Date().toISOString();
  const allFindings = [];
  const errors = [];

  for (const type of ["dashboard", "notebook"]) {
    const { findings, errors: collErrors } = await collectDocumentFindings(type);
    allFindings.push(...findings);
    errors.push(...collErrors);
  }

  {
    const { findings, errors: collErrors } = await collectWorkflowFindings();
    allFindings.push(...findings);
    errors.push(...collErrors);
  }

  {
    const { findings, errors: collErrors } = await collectSloFindings();
    allFindings.push(...findings);
    errors.push(...collErrors);
  }

  {
    const { findings, errors: collErrors } = await collectSettingsFindings(ANOMALY_DETECTOR_SCHEMA, "anomaly-detector");
    allFindings.push(...findings);
    errors.push(...collErrors);
  }

  {
    const { findings, errors: collErrors } = await collectCustomAppFindings();
    allFindings.push(...findings);
    errors.push(...collErrors);
  }

  errors.push(...(await resolveOwnerNames(allFindings)));

  const summary = {
    runId,
    dryRun,
    totalFindings: allFindings.length,
    artifactsAffected: new Set(allFindings.map((f) => `${f.artifactType}:${f.artifactId}`)).size,
    findings: allFindings,
    errors,
  };

  if (!dryRun) {
    const ingestErrors = await ingestFindings(runId, allFindings, summary);
    summary.ingestErrors = ingestErrors;
  }

  return summary;
}

export default async function (payload) {
  const result = await runScan(payload || {});
  return result;
}
