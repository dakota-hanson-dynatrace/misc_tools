import { useCallback, useState } from 'react';
import { functions } from '@dynatrace-sdk/app-utils';
import type { Finding, ScanSummary } from '../types';

export interface LiveScan {
  runId: string;
  scannedAt: Date;
  errors: string[];
  ingestErrors: string[];
  findings: Finding[];
}

function toFinding(f: ScanSummary['findings'][number]): Finding {
  return {
    artifactType: f.artifactType,
    artifactId: f.artifactId,
    artifactName: f.artifactName,
    owner: f.ownerName ?? f.owner ?? '(no owner)',
    deepLink: f.deepLink,
    location: f.location,
    ruleId: f.ruleId,
    ruleLabel: f.ruleLabel,
    confidence: f.confidence,
    snippet: f.snippet,
    replacement: f.replacement,
  };
}

export function useScan() {
  const [live, setLive] = useState<LiveScan | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (): Promise<boolean> => {
    setIsScanning(true);
    setError(null);
    try {
      const res = await functions.call('scan', { data: {} });
      const summary = (await res.json()) as ScanSummary;
      setLive({
        runId: summary.runId,
        scannedAt: new Date(),
        errors: summary.errors ?? [],
        ingestErrors: summary.ingestErrors ?? [],
        findings: summary.findings.map(toFinding),
      });
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setIsScanning(false);
    }
  }, []);

  return { live, isScanning, error, run };
}
