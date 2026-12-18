export interface Finding {
  artifactType: string;
  artifactId: string;
  artifactName: string;
  owner: string;
  deepLink: string | null;
  location: string;
  ruleId: string;
  ruleLabel: string;
  confidence: string;
  snippet: string;
  replacement: string;
}

export interface RunInfo {
  runId: string;
  timestamp: string;
  total: number;
  artifacts: number;
  errors: number;
}

export interface ScanSummary {
  runId: string;
  totalFindings: number;
  artifactsAffected: number;
  errors: string[];
  ingestErrors?: string[];
  findings: Array<{
    artifactType: string;
    artifactId: string;
    artifactName: string;
    owner: string | null;
    ownerName?: string | null;
    deepLink: string | null;
    location: string;
    ruleId: string;
    ruleLabel: string;
    confidence: string;
    snippet: string;
    replacement: string;
  }>;
}
