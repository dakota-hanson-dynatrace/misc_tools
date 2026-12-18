// Tiny, dependency-free self-check for scanner.js's RULES.
// Run: node rules.selfcheck.mjs
//
// ponytail: assert-based, no framework/fixtures. scanner.js imports two
// @dynatrace-sdk packages that only exist inside the Dynatrace JS runtime;
// local stubs under ./node_modules/@dynatrace-sdk/* (and the sibling
// package.json setting "type":"module") let plain Node resolve those
// imports so RULES can be checked standalone. scanner.js itself is untouched.
import assert from "node:assert/strict";
import { RULES, scanContent } from "./scanner.js";

// One realistic, known-deprecated snippet per rule that MUST match (true positive).
const truePositives = [
  ["entityName", "entityName(dt.entity.host)"],
  ["entityAttr", 'fields x = entityAttr(id, "tag")'],
  ["classicEntitySelector", 'classicEntitySelector("type(host)")'],
  ["dt.entity", "fetch dt.entity.service"],
  ["classicRelationshipField", "belongs_to[dt.entity.host]"],
  ["eventParallelArrays", "fields x = affected_entity_ids"],
  ["oldSmartscapeIdArrays", "smartscape.affected_entity.ids"],
  ["dtSourceEntityType", "dt.source_entity.type"],
  ["idClassicOutput", "fields x = id_classic"],
];

// Every rule must have exactly one case above — catches a rule added to
// scanner.js without a matching check here.
assert.equal(
  truePositives.length,
  RULES.length,
  `expected ${RULES.length} true-positive cases (one per rule), found ${truePositives.length} — update rules.selfcheck.mjs`
);

for (const [ruleId, snippet] of truePositives) {
  const rule = RULES.find((r) => r.id === ruleId);
  assert.ok(rule, `no rule with id "${ruleId}" in RULES — rule id renamed/removed?`);
  assert.ok(
    rule.regex.test(snippet),
    `rule "${ruleId}" (${rule.regex}) should match true-positive snippet: ${JSON.stringify(snippet)}`
  );
}

// Known-clean, already-migrated Smartscape-on-Grail snippets that must NOT
// trip any rule (false-positive guard). Includes the two cases scanner.js
// calls out explicitly as deliberate non-matches: bare `entity.name` /
// `entityId` output aliases.
const cleanSnippets = [
  "smartscapeNodes HOST",
  "getNodeName(id)",
  "dt.smartscape.service",
  "references[belongs_to.host]",
  "smartscape.affected_entities",
  "dt.smartscape_source.type",
  "fields entity.name = name",
  "fields entityId = id",
  // Left-boundary guards: property/identifier access must not look like a classic construct.
  "result.runs[0]", // JS-style access, not the classic runs[...] relationship field
  "context.belongs_to[0]", // dotted access, not belongs_to[...]
  "runscan[0]", // substring "runs" inside a longer word
  "xdt.entity.host", // dt.entity. inside a longer identifier
];

for (const snippet of cleanSnippets) {
  for (const rule of RULES) {
    assert.ok(
      !rule.regex.test(snippet),
      `rule "${rule.id}" (${rule.regex}) incorrectly matched clean snippet: ${JSON.stringify(snippet)}`
    );
  }
}

// Custom-app path: executed queries grouped per app go through scanContent as {queries: [...]}.
const appFindings = scanContent(
  { queries: ["fetch logs | limit 1", "fetch dt.entity.host | fields entityName(id)"] },
  { type: "custom-app", id: "my.app", name: "My app" }
);
assert.ok(appFindings.length >= 2 && appFindings.every((f) => f.artifactType === "custom-app" && f.location === "queries[1]"));

console.log(`rules.selfcheck: ${RULES.length} rules checked, all passed`);
