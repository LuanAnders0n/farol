import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Finding, Severity } from './types.js';

export const HISTORY_FILE = 'history.jsonl';

export interface HistoryEntry {
  date: string; commit?: string; branch?: string;
  total: number; newCount: number; bySeverity: Record<Severity, number>;
  coverage?: number; duplication?: number; passed: boolean;
}

export function appendHistory(outDir: string, entry: HistoryEntry) {
  appendFileSync(path.join(outDir, HISTORY_FILE), JSON.stringify(entry) + '\n');
}

export function readHistory(outDir: string, limit = 60): HistoryEntry[] {
  const file = path.join(outDir, HISTORY_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit).flatMap((l) => {
    try { return [JSON.parse(l) as HistoryEntry]; } catch { return []; }
  });
}

export function severityCounts(findings: Finding[]): Record<Severity, number> {
  const c: Record<Severity, number> = { blocker: 0, critical: 0, major: 0, minor: 0, info: 0 };
  for (const f of findings) c[f.severity]++;
  return c;
}
