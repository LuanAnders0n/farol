import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../config.js';
import { findFiles } from '../detect.js';
import { globToRegExp } from '../glob.js';
import type { Category, CollectorResult, Context, Severity } from '../types.js';
import { FAROL_ROOT, makeFinding, packageNodeEngine, parseJsonLoose, resolvePackageBin, runNodeBin, satisfiesNode, toRepoPath } from '../util.js';
import { tsconfigTargets } from './tsc.js';

// ---------------- JS/TS: dependency-cruiser ----------------

interface Violation { type: string; from: string; to: string; unresolvedTo?: string; rule: { name: string }; cycle?: Array<{ name: string }> }

const RULE_INFO: Record<string, { severity: Severity; category: Category; text: string }> = {
  'no-circular': { severity: 'major', category: 'code-smell', text: 'Import circular' },
  'not-to-dev-dep': { severity: 'major', category: 'bug', text: 'Código de produção importa uma devDependency (some no build de produção)' },
};

/** Primeira linha que importa `spec` (a violação do dependency-cruiser não traz linha). */
function importLine(root: string, file: string, spec?: string): number {
  if (!spec) return 1;
  try {
    const lines = readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
    const i = lines.findIndex((l) => l.includes(`'${spec}'`) || l.includes(`"${spec}"`) || l.includes(`\`${spec}\``));
    return i >= 0 ? i + 1 : 1;
  } catch { return 1; }
}

function hasOwnCruiserConfig(root: string): string | null {
  const f = readdirSync(root).find((n) => /^\.dependency-cruiser\.(c?js|mjs|json)$/.test(n));
  return f ? path.join(root, f) : null;
}

export async function depcruiseCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'architecture', findings: [], warnings: [] };
  const bin = resolvePackageBin('dependency-cruiser', 'depcruise', FAROL_ROOT);
  if (!bin) { result.warnings.push('dependency-cruiser não encontrado.'); return result; }
  // o dependency-cruiser recusa versões de Node fora da lista dele (ex.: 21, 23 e 20 antes do 20.12)
  const engine = packageNodeEngine('dependency-cruiser', FAROL_ROOT);
  if (engine && !satisfiesNode(engine.range)) {
    result.warnings.push(`Regras de arquitetura puladas: o dependency-cruiser ${engine.version} só roda no Node ${engine.range.replace(/\s*\|\|\s*/g, ', ')}, e este é o Node ${process.versions.node}. `
      + 'Troque para uma versão LTS (22 ou 24; versões ímpares como 21 e 23 não são LTS) ou desligue com "collectors": { "architecture": false }.');
    return result;
  }
  const src = ['src', 'app', 'lib'].filter((d) => existsSync(path.join(ctx.root, d)));
  if (!src.length) return result;

  let config = hasOwnCruiserConfig(ctx.root);
  if (!config) {
    // regras padrão + as do farol.config.json (globs viram regex de caminho)
    // o dependency-cruiser recusa regex "lenta": aqui os globs viram regex simples (prefixo de caminho)
    const rx = (g: string) => {
      const lead = g.startsWith('**/');
      const body = g.replace(/^\*\*\//, '').replace(/\/\*\*$/, '/').replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\?/g, '.');
      return lead ? `(^|/)${body}` : `^${body}`;
    };
    // só os ignores do usuário: os padrões (dist/, build/...) também batem em node_modules/x/dist e
    // fariam o dependency-cruiser descartar a dependência inteira (ex.: não ver o import de "vitest")
    const userIgnores = ctx.config.ignore.filter((g) => !DEFAULT_CONFIG.ignore.includes(g));
    const forbidden = [
      { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
      { name: 'not-to-dev-dep', severity: 'error', from: { path: '^(src|app|lib)', pathNot: '(\\.(spec|test|stories)\\.[cm]?[jt]sx?$)|(/__tests__/)|(/test/)' }, to: { dependencyTypes: ['npm-dev'], pathNot: 'node_modules/@types/' } },
      ...ctx.config.architecture.rules.map((r, i) => ({ name: `farol-rule-${i}`, comment: r.reason, severity: 'error', from: { path: rx(r.from) }, to: { path: rx(r.to) } })),
    ];
    config = path.join(ctx.outDir, 'raw', 'depcruise.config.cjs');
    writeFileSync(config, `module.exports = ${JSON.stringify({
      forbidden,
      options: { tsPreCompilationDeps: true, doNotFollow: { path: 'node_modules' }, ...(userIgnores.length ? { exclude: { path: userIgnores.map(rx).join('|') } } : {}) },
    }, null, 1)};`);
  }
  const ts = tsconfigTargets(ctx.root)[0];
  const args = [...src, '--config', config, '--output-type', 'json', ...(ts ? ['--ts-config', path.relative(ctx.root, ts)] : [])];
  const res = await runNodeBin(bin, args, ctx.root, 10 * 60_000);
  const json = parseJsonLoose<{ summary?: { violations?: Violation[] } }>(res.stdout);
  if (!json?.summary) {
    const err = res.stderr.trim().split('\n').filter((l) => l.trim() && !/^\s+at /.test(l));
    const hint = /node version|engine|Unsupported/i.test(res.stderr) ? ' Parece incompatibilidade com a versão do Node: use uma LTS (22 ou 24).' : '';
    result.warnings.push(`dependency-cruiser falhou (código ${res.code}): ${err.slice(0, 3).join(' | ') || 'sem mensagem'}.${hint}`);
    return result;
  }

  for (const v of json.summary.violations ?? []) {
    const custom = /^farol-rule-(\d+)$/.exec(v.rule.name);
    const userRule = custom ? ctx.config.architecture.rules[Number(custom[1])] : undefined;
    const info = RULE_INFO[v.rule.name] ?? { severity: 'major' as Severity, category: 'code-smell' as Category, text: 'Dependência proibida pela arquitetura' };
    const message = v.type === 'cycle'
      ? `${info.text}: ${[v.from, ...(v.cycle ?? []).map((c) => c.name)].join(' → ')}`
      : `${userRule ? `${userRule.reason}` : info.text}: ${v.from} importa ${v.to}`;
    result.findings.push(makeFinding({
      tool: 'architecture', ruleId: `architecture/${userRule ? `layer-${custom![1]}` : v.rule.name}`, message,
      severity: info.severity, category: info.category, file: v.from, line: importLine(ctx.root, v.from, v.unresolvedTo),
      helpUri: 'https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md',
    }, ctx.config.severityOverrides));
  }
  return result;
}

// ---------------- .NET: camadas pelas ProjectReference ----------------

export const DEFAULT_DOTNET_LAYERS = [
  { from: '*.{Domain,Core}', to: '*.{Infrastructure,Infra,Data,Persistence,Api,WebApi,Web}', reason: 'O domínio não pode depender de infraestrutura nem da API' },
  { from: '*.Application', to: '*.{Api,WebApi,Web}', reason: 'A aplicação não pode depender da camada de API' },
];

interface ProjRef { from: string; to: string; file: string; line: number }

export function readProjectReferences(root: string): ProjRef[] {
  const refs: ProjRef[] = [];
  for (const proj of findFiles(root, (n) => /\.csproj$/i.test(n), 6)) {
    const text = readFileSync(proj, 'utf8');
    for (const m of text.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)) {
      const target = path.basename(m[1]!.replace(/\\/g, '/')).replace(/\.csproj$/i, '');
      refs.push({ from: path.basename(proj).replace(/\.csproj$/i, ''), to: target, file: proj, line: text.slice(0, m.index).split('\n').length });
    }
  }
  return refs;
}

export function dotnetLayerViolations(refs: ProjRef[], rules: Array<{ from: string; to: string; reason: string }>) {
  const out: Array<ProjRef & { reason: string; kind: string }> = [];
  for (const r of refs) {
    for (const rule of rules) {
      if (globToRegExp(rule.from).test(r.from) && globToRegExp(rule.to).test(r.to)) out.push({ ...r, reason: rule.reason, kind: 'layer' });
    }
    // projeto de produção referenciando projeto de teste
    if (/\.(Tests?|UnitTests|IntegrationTests|Specs)$/i.test(r.to) && !/\.(Tests?|UnitTests|IntegrationTests|Specs)$/i.test(r.from)) {
      out.push({ ...r, reason: 'Projeto de produção não pode referenciar projeto de teste', kind: 'test-ref' });
    }
  }
  return out;
}

export async function dotnetArchitectureCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'architecture', findings: [], warnings: [] };
  const refs = readProjectReferences(ctx.root);
  const rules = [...DEFAULT_DOTNET_LAYERS, ...ctx.config.architecture.dotnet];
  for (const v of dotnetLayerViolations(refs, rules)) {
    result.findings.push(makeFinding({
      tool: 'architecture', ruleId: `architecture/dotnet-${v.kind}`, severity: 'major', category: 'code-smell',
      message: `${v.reason}: ${v.from} referencia ${v.to}`, file: toRepoPath(ctx.root, v.file), line: v.line,
    }, ctx.config.severityOverrides));
  }
  return result;
}
