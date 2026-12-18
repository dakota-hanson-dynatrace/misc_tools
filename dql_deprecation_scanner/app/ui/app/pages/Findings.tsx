import React, { useEffect, useMemo, useState } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import { Flex } from "@dynatrace/strato-components/layouts";
import { ExternalLink, Heading, Paragraph, Text } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { FormField, Label, Select } from "@dynatrace/strato-components/forms";
import { DataTable } from "@dynatrace/strato-components/tables";
import type { DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { CategoricalBarChart, TimeseriesChart } from "@dynatrace/strato-components/charts";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Kpi } from "../components/Kpi";
import { useScan } from "../hooks/useScan";
import { findingsQuery, runsQuery, typeHistoryQuery } from "../lib/queries";
import type { Finding, RunInfo } from "../types";

type Rec = Record<string, unknown> | null | undefined;
const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : v == null ? "" : JSON.stringify(v);
const num = (v: unknown) => Number(v ?? 0) || 0;

function countBy(rows: Finding[], pick: (f: Finding) => string) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(pick(r), (m.get(pick(r)) ?? 0) + 1);
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([category, value]) => ({ category, value }));
}

function toCsv(rows: Finding[]): string {
  const cols: Array<[string, (f: Finding) => string]> = [
    ["artifact", (f) => f.artifactName],
    ["type", (f) => f.artifactType],
    ["owner", (f) => f.owner],
    ["construct", (f) => f.ruleLabel],
    ["confidence", (f) => f.confidence],
    ["location", (f) => f.location],
    ["snippet", (f) => f.snippet],
    ["replacement", (f) => f.replacement],
    ["link", (f) => f.deepLink ?? ""],
  ];
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return [cols.map((c) => c[0]).join(","), ...rows.map((r) => cols.map((c) => esc(c[1](r))).join(","))].join("\n");
}

function downloadCsv(rows: Finding[]) {
  const url = URL.createObjectURL(new Blob([toCsv(rows)], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "deprecated-dql-findings.csv";
  a.click();
  URL.revokeObjectURL(url);
}

const MultiFilter = ({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string[];
  onChange: (v: string[]) => void;
}) => (
  <FormField>
    <Label>{label}</Label>
    <Select<string, true> multiple value={value} onChange={(v) => onChange(v ?? [])}>
      <Select.Trigger placeholder="All" />
      <Select.Content>
        {options.map((o) => (
          <Select.Option key={o} value={o}>
            {o}
          </Select.Option>
        ))}
      </Select.Content>
    </Select>
  </FormField>
);

export const Findings = () => {
  const scan = useScan();
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [owners, setOwners] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [constructs, setConstructs] = useState<string[]>([]);
  const [confidences, setConfidences] = useState<string[]>([]);

  const runsDql = useDql({ query: runsQuery() });
  // Grail returns at most 1000 records unless asked; a scan can produce several thousand findings.
  const findingsDql = useDql({ query: findingsQuery(selectedRun ?? undefined), maxResultRecords: 10000 });

  const typeDql = useDql({ query: typeHistoryQuery(), maxResultRecords: 10000 });

  const runs: RunInfo[] = useMemo(
    () =>
      ((runsDql.data?.records ?? []) as Rec[]).filter(Boolean).map((r) => ({
        runId: str(r!.run),
        timestamp: str(r!.timestamp),
        total: num(r!.total),
        artifacts: num(r!.artifacts),
        errors: num(r!.collector_errors) + num(r!.ingest_errors),
      })),
    [runsDql.data],
  );

  // Ingest is asynchronous, so a finished scan can be missing from Grail for a minute or two.
  useEffect(() => {
    if (!scan.live) return;
    const t = setTimeout(() => {
      void runsDql.refetch();
      void typeDql.refetch();
      void findingsDql.refetch();
    }, 90_000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan.live]);

  const showingLive = scan.live !== null && selectedRun === null;

  const historyRows: Finding[] = useMemo(
    () =>
      ((findingsDql.data?.records ?? []) as Rec[]).filter(Boolean).map((r) => ({
        artifactType: str(r!.artifactType),
        artifactId: str(r!.artifactId),
        artifactName: str(r!.artifactName),
        owner: str(r!.owner),
        deepLink: str(r!.deepLink) || null,
        location: str(r!.location),
        ruleId: str(r!.ruleId),
        ruleLabel: str(r!.ruleLabel),
        confidence: str(r!.confidence),
        snippet: str(r!.snippet),
        replacement: str(r!.replacement),
      })),
    [findingsDql.data],
  );

  const allRows = showingLive ? scan.live!.findings : historyRows;
  const rows = useMemo(
    () =>
      allRows.filter(
        (f) =>
          (!owners.length || owners.includes(f.owner)) &&
          (!types.length || types.includes(f.artifactType)) &&
          (!constructs.length || constructs.includes(f.ruleLabel)) &&
          (!confidences.length || confidences.includes(f.confidence)),
      ),
    [allRows, owners, types, constructs, confidences],
  );

  const uniq = (pick: (f: Finding) => string) => [...new Set(allRows.map(pick))].sort();
  const artifactsAffected = new Set(rows.map((f) => `${f.artifactType}:${f.artifactId}`)).size;
  const highConfidence = rows.filter((f) => f.confidence === "high").length;
  const shownRun = selectedRun ?? runs[runs.length - 1]?.runId;
  const runErrors = showingLive
    ? scan.live!.errors.length + scan.live!.ingestErrors.length
    : (runs.find((r) => r.runId === shownRun)?.errors ?? 0);

  const columns: DataTableColumnDef<Finding>[] = useMemo(
    () => [
      {
        id: "artifact",
        header: "Artifact",
        accessor: "artifactName",
        width: 300,
        cell: ({ rowData }: { rowData: Finding }) =>
          rowData.deepLink ? (
            <ExternalLink href={rowData.deepLink}>{rowData.artifactName}</ExternalLink>
          ) : (
            <Text>{rowData.artifactName}</Text>
          ),
      },
      { id: "type", header: "Type", accessor: "artifactType", width: 100 },
      { id: "owner", header: "Owner", accessor: "owner", width: 190 },
      { id: "construct", header: "Construct", accessor: "ruleLabel", width: 220 },
      { id: "confidence", header: "Confidence", accessor: "confidence", width: 110 },
      { id: "location", header: "Location", accessor: "location", width: 220 },
      { id: "snippet", header: "Snippet", accessor: "snippet", width: "2fr" },
      { id: "replacement", header: "Replacement", accessor: "replacement", width: "2fr" },
    ],
    [],
  );

  const runOptions = [...runs].reverse();
  const trend = [
    { name: "Findings", datapoints: runs.map((r) => ({ start: new Date(r.timestamp), value: r.total })) },
  ];
  // One stacked bar per scan run, one segment per artifact type (distinct artifacts affected).
  // Categories (not a time axis) keep bars readable when runs are minutes or days apart.
  const typeBars = useMemo(() => {
    const byRun = new Map<string, { category: string; value: Record<string, number> }>();
    for (const r of (typeDql.data?.records ?? []) as Rec[]) {
      const when = new Date(str(r?.run));
      if (!r || Number.isNaN(when.getTime())) continue; // stray non-scan events (e.g. a test probe) have no timestamp
      const key = str(r.run);
      if (!byRun.has(key)) byRun.set(key, { category: when.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }), value: {} });
      byRun.get(key)!.value[str(r.type)] = num(r.artifacts);
    }
    return [...byRun.values()];
  }, [typeDql.data]);
  const loading = findingsDql.isLoading && !showingLive;

  return (
    <Flex flexDirection="column" gap={24} padding={32}>
      <Flex justifyContent="space-between" alignItems="center">
        <Flex flexDirection="column" gap={4}>
          <Heading level={1}>Deprecated DQL usage</Heading>
          <Paragraph>
            Dashboards, notebooks, workflows, SLOs, anomaly detectors and custom apps that still use classic{" "}
            <code>entityName()</code> / <code>dt.entity.*</code> DQL, with the Smartscape replacement.
          </Paragraph>
        </Flex>
        <Flex gap={8}>
          <Button onClick={() => downloadCsv(rows)} disabled={!rows.length}>
            Export CSV
          </Button>
          <Button
            variant="accent"
            disabled={scan.isScanning}
            onClick={() => {
              setSelectedRun(null);
              void scan.run();
            }}
          >
            {scan.isScanning ? "Scanning..." : "Run scan"}
          </Button>
        </Flex>
      </Flex>

      {scan.error && (
        <Text style={{ color: Colors.Text.Critical.Default }}>Scan failed: {scan.error}</Text>
      )}
      {findingsDql.error && !showingLive && (
        <Text style={{ color: Colors.Text.Critical.Default }}>
          Could not load scan history: {findingsDql.error.message}
        </Text>
      )}

      <Flex gap={16} flexWrap="wrap" alignItems="flex-end">
        <FormField>
          <Label>Run</Label>
          <Select<string>
            value={showingLive ? "__live__" : (shownRun ?? null)}
            onChange={(v) => setSelectedRun(v === "__live__" ? null : v)}
          >
            <Select.Trigger placeholder="No runs yet" />
            <Select.Content>
              {scan.live && <Select.Option value="__live__">Live scan (just now)</Select.Option>}
              {runOptions.map((r) => (
                <Select.Option key={r.runId} value={r.runId}>
                  {r.timestamp.slice(0, 16).replace("T", " ")} ({r.total} findings)
                </Select.Option>
              ))}
            </Select.Content>
          </Select>
        </FormField>
        <MultiFilter label="Owner" options={uniq((f) => f.owner)} value={owners} onChange={setOwners} />
        <MultiFilter label="Type" options={uniq((f) => f.artifactType)} value={types} onChange={setTypes} />
        <MultiFilter label="Construct" options={uniq((f) => f.ruleLabel)} value={constructs} onChange={setConstructs} />
        <MultiFilter label="Confidence" options={uniq((f) => f.confidence)} value={confidences} onChange={setConfidences} />
      </Flex>

      <Flex gap={16} flexWrap="wrap">
        <Kpi label="Findings" value={rows.length} />
        <Kpi label="Artifacts affected" value={artifactsAffected} />
        <Kpi label="High confidence" value={highConfidence} critical={highConfidence > 0} />
        <Kpi label="Scan errors" value={runErrors} critical={runErrors > 0} />
      </Flex>

      {showingLive && (scan.live!.errors.length > 0 || scan.live!.ingestErrors.length > 0) && (
        <Flex flexDirection="column" gap={4}>
          <Heading level={3}>Scan errors</Heading>
          {[...scan.live!.errors, ...scan.live!.ingestErrors].map((e, i) => (
            <Text key={i} style={{ color: Colors.Text.Critical.Default }}>
              {e}
            </Text>
          ))}
        </Flex>
      )}

      <Flex gap={16} flexWrap="wrap">
        <Flex flexDirection="column" style={{ flex: 1, minWidth: 320 }}>
          <Heading level={3}>Findings by construct</Heading>
          <CategoricalBarChart data={countBy(rows, (f) => f.ruleLabel)} layout="horizontal" colorPaletteMode="multi-color">
            <CategoricalBarChart.Legend hidden />
          </CategoricalBarChart>
        </Flex>
        <Flex flexDirection="column" style={{ flex: 1, minWidth: 320 }}>
          <Heading level={3}>Findings by owner</Heading>
          <CategoricalBarChart data={countBy(rows, (f) => f.owner)} layout="horizontal" colorPaletteMode="multi-color">
            <CategoricalBarChart.Legend hidden />
          </CategoricalBarChart>
        </Flex>
      </Flex>

      <Flex gap={16} flexWrap="wrap">
        <Flex flexDirection="column" style={{ flex: 1, minWidth: 320 }}>
          <Heading level={3}>Artifacts affected by type per scan run</Heading>
          {typeBars.length ? (
            <CategoricalBarChart data={typeBars} layout="vertical" groupMode="stacked" colorPaletteMode="multi-color" />
          ) : (
            <Paragraph>No earlier runs recorded yet.</Paragraph>
          )}
        </Flex>
        <Flex flexDirection="column" style={{ flex: 1, minWidth: 320 }}>
          <Heading level={3}>Findings per scan run (last 35 days)</Heading>
          {runs.length ? (
            <TimeseriesChart data={trend} variant="line" gapPolicy="connect">
              <TimeseriesChart.Legend hidden />
            </TimeseriesChart>
          ) : (
            <Paragraph>No earlier runs recorded yet.</Paragraph>
          )}
        </Flex>
      </Flex>

      <DataTable data={rows} columns={columns} sortable fullWidth loading={loading} lineWrap={{ artifact: true, snippet: true, replacement: true, location: true }}>
        <DataTable.Pagination defaultPageSize={25} />
        <DataTable.EmptyState>
          {allRows.length ? "No findings match the filters." : 'No scan data yet. Click "Run scan".'}
        </DataTable.EmptyState>
      </DataTable>
    </Flex>
  );
};
