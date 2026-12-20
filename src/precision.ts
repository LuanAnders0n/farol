import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { globToRegExp } from './glob.js';
import type { ChangedLines, Finding, IgnoreRule } from './types.js';
import { SEVERITY_ORDER } from './types.js';

export const IGNORE_FILE = 'farol.ignore.json';
export const BASELINE_FILE = 'farol.baseline.json';

// ---------- supressões ----------

export function loadIgnoreRules(root: string, warn: (m: string) => void): IgnoreRule[] {
  const file = path.join(root, IGNORE_FILE);
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { ignore?: IgnoreRule[] };
    return (raw.ignore ?? []).filter((r, i) => {
      if (!r.reason?.trim()) { warn(`${IGNORE_FILE}: entrada ${i + 1} sem "reason" foi desconsiderada (todo ignore precisa de motivo).`); return false; }
      if (!r.rule && !r.path && !r.fingerprint) { warn(`${IGNORE_FILE}: entrada ${i + 1} sem rule/path/fingerprint foi desconsiderada.`); return false; }
      return true;
    });
  } catch (err) {
    warn(`${IGNORE_FILE} inválido: ${(err as Error).message}`);
    return [];
  }
}

function matchesRule(f: Finding, r: IgnoreRule): boolean {
  if (r.fingerprint && r.fingerprint !== f.fingerprint) return false;
  if (r.rule && r.rule !== f.ruleId && !(r.rule.endsWith('*') && f.ruleId.startsWith(r.rule.slice(0, -1)))) return false;
  if (r.path && !globToRegExp(r.path).test(f.file)) return false;
  return true;
}

// Comentário no código: "farol-ignore" na mesma linha ou "farol-ignore-next-line" na linha anterior.
// Opcionalmente com regras: "farol-ignore S2259,no-eval -- motivo"
const INLINE_RE = /farol-ignore(-next-line)?(?:\s+([\w@/.:,*-]+))?/;

function inlineIgnored(f: Finding, lines: string[] | null): boolean {
  if (!lines) return false;
  const check = (text: string | undefined, nextLine: boolean) => {
    if (!text) return false;
    const m = INLINE_RE.exec(text);
    if (!m || Boolean(m[1]) !== nextLine) return false;
    if (!m[2] || m[2] === '--') return true;
    return m[2].split(',').some((r) => r === f.ruleId || (r.endsWith('*') && f.ruleId.startsWith(r.slice(0, -1))));
  };
  return check(lines[f.line - 1], false) || check(lines[f.line - 2], true);
}

export function applyIgnores(root: string, findings: Finding[], rules: IgnoreRule[]): { kept: Finding[]; ignored: Finding[] } {
  const cache = new Map<string, string[] | null>();
  const linesOf = (file: string) => {
    if (!cache.has(file)) {
      const abs = path.join(root, file);
      let lines: string[] | null = null;
      try { if (statSync(abs).size < 2_000_000) lines = readFileSync(abs, 'utf8').split(/\r?\n/); } catch { /* arquivo não existe */ }
      cache.set(file, lines);
    }
    return cache.get(file)!;
  };
  const kept: Finding[] = [];
  const ignored: Finding[] = [];
  for (const f of findings) {
    if (rules.some((r) => matchesRule(f, r)) || inlineIgnored(f, linesOf(f.file))) ignored.push(f);
    else kept.push(f);
  }
  return { kept, ignored };
}

// ---------- duplicatas entre ferramentas ----------

// Só vulnerabilidades: é onde as ferramentas se sobrepõem (ESLint × Semgrep × secrets).
// Bugs na mesma linha costumam ser problemas diferentes (ex.: erro de tipo + key faltando no JSX).
const DEDUPE = new Set(['vulnerability']);

/** Mesmo arquivo + linha + categoria vindo de ferramentas diferentes = um achado só (fica o mais grave). */
export function dedupe(findings: Finding[]): Finding[] {
  const byKey = new Map<string, Finding>();
  const out: Finding[] = [];
  for (const f of findings) {
    if (!DEDUPE.has(f.category)) { out.push(f); continue; }
    const key = `${f.file}|${f.line}|${f.category}`;
    const prev = byKey.get(key);
    if (!prev || prev.tool === f.tool) { if (!prev) byKey.set(key, f); out.push(f); continue; }
    const winner = SEVERITY_ORDER.indexOf(f.severity) < SEVERITY_ORDER.indexOf(prev.severity) ? f : prev;
    const loser = winner === f ? prev : f;
    winner.alsoReportedBy = [...new Set([...(winner.alsoReportedBy ?? []), loser.tool])];
    if (winner === f) { out[out.indexOf(prev)] = f; byKey.set(key, f); }
  }
  return out;
}

// ---------- baseline e código novo ----------

interface Baseline { version: 1; createdAt: string; fingerprints: Record<string, number> }

export function writeBaseline(root: string, findings: Finding[]): number {
  const fingerprints: Record<string, number> = {};
  for (const f of findings) fingerprints[f.fingerprint] = (fingerprints[f.fingerprint] ?? 0) + 1;
  const data: Baseline = { version: 1, createdAt: new Date().toISOString(), fingerprints };
  writeFileSync(path.join(root, BASELINE_FILE), JSON.stringify(data, null, 1) + '\n');
  return findings.length;
}

export function loadBaseline(root: string): Baseline | null {
  try { return JSON.parse(readFileSync(path.join(root, BASELINE_FILE), 'utf8')) as Baseline; } catch { return null; }
}

/** Achados "do arquivo inteiro" (dependência, arquivo morto) contam como novos se o arquivo mudou. */
const FILE_LEVEL = (f: Finding) => f.category === 'dependency' || f.ruleId === 'knip/files' || f.category === 'coverage';

/**
 * Marca isNew. Um achado é novo se NÃO está no baseline E (havendo diff) está numa linha alterada.
 * Erros de compilação (blocker/bug) ignoram o filtro de linhas: uma mudança pode quebrar outra linha.
 */
export function markNew(findings: Finding[], baseline: Baseline | null, changed?: ChangedLines): void {
  if (!baseline && !changed) return;
  const budget = { ...(baseline?.fingerprints ?? {}) };
  for (const f of findings) {
    let isNew = true;
    if (baseline && (budget[f.fingerprint] ?? 0) > 0) { budget[f.fingerprint]!--; isNew = false; }
    // problema em tempo de execução (smoke) não tem "linha alterada": sempre conta
    // Erro de compilação pode nascer de mudança em outro arquivo, então com baseline ele conta mesmo fora do diff
    // (o baseline já tirou os antigos). Sem baseline não dá para separar o legado: vale o diff.
    if (isNew && changed && f.tool !== 'smoke' && !(baseline && f.severity === 'blocker' && f.category === 'bug')) {
      const lines = changed.get(f.file);
      if (!lines) isNew = false;
      else if (!FILE_LEVEL(f)) {
        const end = f.endLine ?? f.line;
        let touched = false;
        for (let l = f.line; l <= end && !touched; l++) touched = lines.has(l);
        isNew = touched;
      }
    }
    f.isNew = isNew;
  }
}
