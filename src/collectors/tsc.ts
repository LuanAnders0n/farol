import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseJsonc } from '../jsonc.js';
import type { CollectorResult, Context } from '../types.js';
import { FAROL_ROOT, makeFinding, resolvePackageBin, runNodeBin, toRepoPath } from '../util.js';

interface TsConfig { files?: string[]; include?: string[]; references?: Array<{ path: string }> }

/** Projetos Vite/Angular usam um tsconfig.json "solução" que só aponta para outros (references). */
export function tsconfigTargets(root: string): string[] {
  const main = path.join(root, 'tsconfig.json');
  if (!existsSync(main)) return [];
  let cfg: TsConfig;
  try { cfg = parseJsonc<TsConfig>(readFileSync(main, 'utf8')); } catch { return [main]; }
  const isSolution = cfg.references?.length && Array.isArray(cfg.files) && cfg.files.length === 0 && !cfg.include?.length;
  if (!isSolution) return [main];
  return cfg.references!.map((r) => {
    const p = path.resolve(root, r.path);
    return existsSync(p) && statSync(p).isDirectory() ? path.join(p, 'tsconfig.json') : p;
  }).filter((p) => existsSync(p));
}

// src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
const LINE_RE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

export async function tscCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'tsc', findings: [], warnings: [] };
  const targets = tsconfigTargets(ctx.root);
  if (!targets.length) return result; // projeto JS puro
  const bin = resolvePackageBin('typescript', 'tsc', ctx.root) ?? resolvePackageBin('typescript', 'tsc', FAROL_ROOT);
  if (!bin) { result.warnings.push('TypeScript não encontrado.'); return result; }

  const seen = new Set<string>();
  for (const target of targets) {
    const res = await runNodeBin(bin, ['--noEmit', '--pretty', 'false', '-p', target], ctx.root, 10 * 60_000);
    for (const line of res.stdout.split(/\r?\n/)) {
      const m = LINE_RE.exec(line);
      if (!m) {
        if (/^error TS\d+/.test(line)) result.warnings.push(`tsc (${path.basename(target)}): ${line}`);
        continue;
      }
      const [, file, ln, col, code, msg] = m as unknown as [string, string, string, string, string, string];
      const key = `${file}|${ln}|${code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.findings.push(makeFinding({
        tool: 'tsc', ruleId: `tsc/${code}`, message: msg, severity: 'blocker', category: 'bug',
        file: toRepoPath(ctx.root, file),
        line: Number(ln), column: Number(col), helpUri: `https://typescript.tv/errors/#${code.toLowerCase()}`,
      }, ctx.config.severityOverrides));
    }
  }
  result.metrics = { projects: targets.length };
  return result;
}
