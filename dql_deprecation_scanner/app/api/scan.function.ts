import { runScan } from './scanner.js';

// Runs the same engine as the workflow (api/scanner.js is synced from ../scanner.js).
// Not a dry run: findings and the run summary are also ingested as bizevents so the UI can show history.
export default async function (payload: { dryRun?: boolean } = {}) {
  return runScan({ dryRun: payload?.dryRun ?? false });
}
