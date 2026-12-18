/* eslint-disable noSecrets/no-secrets -- these are DQL query strings, not credentials */
const BASE = 'event.provider == "dql.deprecation.scanner"';
// Matches the default_bizevents retention; older runs no longer exist.
const WINDOW = 'from:now()-35d';

export function runsQuery(): string {
  return `fetch bizevents, ${WINDOW}
| filter ${BASE} and event.type == "dql_deprecation_scan_summary"
| sort timestamp asc
| fields timestamp, run = \`scan.run.id\`, total = \`scan.total_findings\`, artifacts = \`scan.artifacts_affected\`, collector_errors = \`scan.collector_errors\`, ingest_errors = \`scan.ingest_errors\``;
}

export function findingsQuery(runId?: string): string {
  const runFilter = runId
    ? `| filter \`scan.run.id\` == "${runId.replace(/"/g, '')}"`
    : `| filter \`scan.run.id\` in [
    fetch bizevents, ${WINDOW}
    | filter ${BASE} and event.type == "dql_deprecation_scan_summary"
    | sort timestamp desc
    | limit 1
    | fields \`scan.run.id\`
  ]`;
  return `fetch bizevents, ${WINDOW}
| filter ${BASE} and event.type == "dql_deprecation_finding"
${runFilter}
| fieldsAdd owner = coalesce(\`artifact.owner_name\`, \`artifact.owner\`, "(no owner)")
| fields artifactType = \`artifact.type\`, artifactId = \`artifact.id\`, artifactName = \`artifact.name\`, owner,
    deepLink = \`artifact.deep_link\`, location = \`finding.location\`, ruleId = \`finding.rule_id\`,
    ruleLabel = \`finding.rule_label\`, confidence = \`finding.confidence\`, snippet = \`finding.snippet\`,
    replacement = \`finding.replacement\`
| limit 10000`;
}

/** Distinct artifacts affected per artifact type for every run in the retention window. */
export function typeHistoryQuery(): string {
  return `fetch bizevents, ${WINDOW}
| filter ${BASE} and event.type == "dql_deprecation_finding" and isNotNull(\`artifact.type\`)
| summarize artifacts = countDistinctExact(\`artifact.id\`), by: {run = \`scan.run.id\`, type = \`artifact.type\`}
| sort run asc
| limit 10000`;
}
