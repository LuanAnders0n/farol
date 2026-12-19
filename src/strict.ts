import type { Context, Finding } from './types.js';
import { makeFinding } from './util.js';

export interface StrictDiag { file: string; line: number; column?: number; code: string; message: string }

/**
 * Transforma os problemas que o modo estrito acusaria em achados:
 *  - com referência de código novo (MR, --since, pre-commit): um achado por linha ALTERADA, com a severidade do config (barra);
 *    as linhas antigas não entram, para o time adotar o modo estrito aos poucos.
 *  - sem referência: um resumo "info" por arquivo, só para mostrar o tamanho da migração.
 */
export function strictFindings(ctx: Context, tool: string, rulePrefix: string, label: string, diags: StrictDiag[], help?: (code: string) => string): { findings: Finding[]; total: number } {
  const findings: Finding[] = [];
  if (ctx.changed) {
    for (const d of diags) {
      if (!ctx.changed.get(d.file)?.has(d.line)) continue;
      findings.push(makeFinding({
        tool, ruleId: `${rulePrefix}/${d.code}`, category: 'bug', severity: ctx.config.strict.severity,
        message: `[${label}] ${d.message}`, file: d.file, line: d.line, column: d.column, helpUri: help?.(d.code),
      }, ctx.config.severityOverrides));
    }
  } else {
    const byFile = new Map<string, StrictDiag[]>();
    for (const d of diags) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
    for (const [file, list] of byFile) {
      findings.push(makeFinding({
        tool, ruleId: `${rulePrefix}/summary`, category: 'bug', severity: 'info',
        message: `${list.length} problema(s) que o ${label} acusaria neste arquivo (só barram em código novo)`,
        details: list.slice(0, 50).map((d) => `linha ${d.line}: ${d.code} ${d.message}`),
        file, line: list[0]!.line,
      }, ctx.config.severityOverrides));
    }
  }
  return { findings, total: diags.length };
}
