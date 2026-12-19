import path from 'node:path';
import { dockerfiles } from '../detect.js';
import type { Category, CollectorResult, Context, Severity } from '../types.js';
import { findTool, makeFinding, parseJsonLoose, run, toRepoPath } from '../util.js';

interface HadolintItem { code: string; column: number; file: string; level: string; line: number; message: string }

const SECURITY_DL = new Set(['DL3002', 'DL3004', 'DL3020', 'DL3047']);

/** hadolint: boas práticas e erros no Dockerfile (+ ShellCheck nos RUN). Opcional. */
export async function hadolintCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'hadolint', findings: [], warnings: [] };
  const files = dockerfiles(ctx.root);
  if (!files.length) return result;
  const tool = await findTool('hadolint', ctx.root);
  if (!tool) { result.warnings.push('hadolint não instalado (opcional): https://github.com/hadolint/hadolint#install'); return result; }
  const res = await run(tool, ['--no-fail', '--format', 'json', ...files.map((f) => path.relative(ctx.root, f))], { cwd: ctx.root });
  const items = (() => { try { return JSON.parse(res.stdout) as HadolintItem[]; } catch { return null; } })();
  if (!items) { result.warnings.push(`hadolint falhou (código ${res.code}): ${res.stderr.trim().split('\n')[0] ?? ''}`); return result; }
  for (const h of items) {
    const security = SECURITY_DL.has(h.code);
    const severity: Severity = h.level === 'error' ? 'major' : h.level === 'warning' ? (security ? 'major' : 'minor') : 'info';
    const category: Category = security ? 'vulnerability' : h.level === 'error' ? 'bug' : 'code-smell';
    result.findings.push(makeFinding({
      tool: 'hadolint', ruleId: `hadolint/${h.code}`, message: h.message, severity, category,
      file: toRepoPath(ctx.root, path.resolve(ctx.root, h.file)), line: h.line, column: h.column,
      helpUri: h.code.startsWith('SC') ? `https://www.shellcheck.net/wiki/${h.code}` : `https://github.com/hadolint/hadolint/wiki/${h.code}`,
    }, ctx.config.severityOverrides));
  }
  return result;
}

interface TrivyReport {
  Results?: Array<{
    Target: string;
    Misconfigurations?: Array<{ ID: string; Title: string; Message: string; Severity: string; Status: string; PrimaryURL?: string; CauseMetadata?: { StartLine?: number; EndLine?: number } }>;
    Vulnerabilities?: Array<{ VulnerabilityID: string; PkgName: string; InstalledVersion: string; FixedVersion?: string; Severity: string; Title?: string; PrimaryURL?: string }>;
  }>;
}

const MISCONF_SEV: Record<string, Severity> = { CRITICAL: 'critical', HIGH: 'major', MEDIUM: 'minor', LOW: 'info', UNKNOWN: 'info' };
const VULN_SEV: Record<string, Severity> = { CRITICAL: 'blocker', HIGH: 'critical', MEDIUM: 'major', LOW: 'minor', UNKNOWN: 'info' };

/**
 * Trivy (opcional): configurações inseguras em Dockerfile, Kubernetes, Helm e Terraform;
 * e, se "docker.image" estiver configurado, vulnerabilidades da imagem (só as que já têm correção).
 */
export async function trivyCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'trivy', findings: [], warnings: [] };
  const files = dockerfiles(ctx.root);
  const image = ctx.config.docker.image;
  if (!files.length && !image) return result;
  const tool = await findTool('trivy', ctx.root, ['version']);
  if (!tool) { result.warnings.push('Trivy não instalado (opcional): https://trivy.dev/latest/getting-started/installation/'); return result; }

  const scan = async (args: string[]) => {
    const res = await run(tool, args, { cwd: ctx.root, timeoutMs: 15 * 60_000 });
    const json = parseJsonLoose<TrivyReport>(res.stdout);
    if (!json) result.warnings.push(`Trivy falhou (${args[0]}, código ${res.code}): ${res.stderr.trim().split('\n').slice(-1)[0] ?? ''}`);
    return json;
  };

  const conf = await scan(['config', '--format', 'json', '--quiet', '.']);
  for (const r of conf?.Results ?? []) {
    for (const m of r.Misconfigurations ?? []) {
      if (m.Status !== 'FAIL') continue;
      result.findings.push(makeFinding({
        tool: 'trivy', ruleId: `trivy/${m.ID}`, message: `${m.Title}: ${m.Message}`, category: 'vulnerability',
        severity: MISCONF_SEV[m.Severity] ?? 'minor', file: toRepoPath(ctx.root, path.resolve(ctx.root, r.Target)),
        line: m.CauseMetadata?.StartLine ?? 1, endLine: m.CauseMetadata?.EndLine, helpUri: m.PrimaryURL,
      }, ctx.config.severityOverrides));
    }
  }

  if (image) {
    const rep = await scan(['image', '--format', 'json', '--quiet', '--scanners', 'vuln', '--ignore-unfixed', image]);
    // um achado por pacote (como no audit), com as CVEs nos detalhes
    const byPkg = new Map<string, { sev: string; items: string[]; url?: string; version: string; fixed: Set<string> }>();
    const RANK = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    for (const r of rep?.Results ?? []) {
      for (const v of r.Vulnerabilities ?? []) {
        const e = byPkg.get(v.PkgName) ?? { sev: v.Severity, items: [], url: v.PrimaryURL, version: v.InstalledVersion, fixed: new Set<string>() };
        if (RANK.indexOf(v.Severity) > RANK.indexOf(e.sev)) e.sev = v.Severity;
        e.items.push(`${v.VulnerabilityID} (${v.Severity})${v.Title ? ` ${v.Title}` : ''}${v.PrimaryURL ? ` — ${v.PrimaryURL}` : ''}`);
        if (v.FixedVersion) e.fixed.add(v.FixedVersion);
        byPkg.set(v.PkgName, e);
      }
    }
    const file = files[0] ? toRepoPath(ctx.root, files[0]) : 'Dockerfile';
    for (const [pkg, e] of byPkg) {
      result.findings.push(makeFinding({
        tool: 'trivy', ruleId: `trivy-image/${pkg}`, category: 'dependency', severity: VULN_SEV[e.sev] ?? 'major',
        message: `Imagem ${image}: ${pkg} ${e.version} tem ${e.items.length} vulnerabilidade(s); corrigido em ${[...e.fixed].join(', ')}`,
        details: e.items, file, line: 1, helpUri: e.url,
      }, ctx.config.severityOverrides));
    }
  }
  return result;
}
