import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readHistory } from '../history.js';
import { renderHtml, type ReportData } from '../report/html.js';

/** Regera o report.html a partir do findings.json (+ histórico e explicações de IA). */
export function rerenderReport(root: string, outDir: string): string | null {
  const findingsFile = path.join(outDir, 'findings.json');
  if (!existsSync(findingsFile)) return null;
  const doc = JSON.parse(readFileSync(findingsFile, 'utf8')) as Omit<ReportData, 'history' | 'explanations' | 'project'>;
  const explainFile = path.join(outDir, 'explain.json');
  const explanations = existsSync(explainFile) ? JSON.parse(readFileSync(explainFile, 'utf8')) as ReportData['explanations'] : {};
  const html = renderHtml({ ...doc, project: path.basename(root), history: readHistory(outDir), explanations });
  const file = path.join(outDir, 'report.html');
  writeFileSync(file, html);
  return file;
}
