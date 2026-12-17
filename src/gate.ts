import type { CollectorResult, FarolConfig, Finding } from './types.js';

export interface GateResult { passed: boolean; reasons: string[]; newCodeOnly: boolean }

/** Conta só o que é novo quando há baseline ou diff (isNew definido). */
export const counts = (f: Finding) => f.isNew !== false;

export function evaluateGate(cfg: FarolConfig, findings: Finding[], results: CollectorResult[]): GateResult {
  const reasons: string[] = [];
  const newCodeOnly = findings.some((f) => f.isNew !== undefined);
  for (const sev of cfg.failOn) {
    const n = findings.filter((f) => f.severity === sev && counts(f)).length;
    if (n) reasons.push(`${n} achado(s) ${sev}${newCodeOnly ? ' novo(s)' : ''}`);
  }
  const metric = (tool: string, key: string) => results.find((r) => r.tool === tool)?.metrics?.[key];
  const dup = metric('jscpd', 'duplicationPercent');
  if (cfg.maxDuplicationPercent != null && dup != null && dup > cfg.maxDuplicationPercent) {
    reasons.push(`duplicação ${dup.toFixed(1)}% > limite ${cfg.maxDuplicationPercent}%`);
  }
  const cov = metric('coverage', 'coveragePercent');
  if (cfg.coverage.minPercent != null && cov != null && cov < cfg.coverage.minPercent) {
    reasons.push(`cobertura ${cov.toFixed(1)}% < mínimo ${cfg.coverage.minPercent}%`);
  }
  const newCov = metric('coverage', 'newCodeCoveragePercent');
  if (cfg.coverage.minNewCodePercent != null && newCov != null && (metric('coverage', 'newLines') ?? 0) > 0 && newCov < cfg.coverage.minNewCodePercent) {
    reasons.push(`cobertura do código novo ${newCov.toFixed(1)}% < mínimo ${cfg.coverage.minNewCodePercent}%`);
  }
  for (const r of results) if (r.failed) reasons.push(`${r.tool} não rodou (análise incompleta)`);
  return { passed: reasons.length === 0, reasons, newCodeOnly };
}
