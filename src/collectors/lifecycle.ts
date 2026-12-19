import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dockerfiles, findFiles } from '../detect.js';
import type { CollectorResult, Context, Severity, Stack } from '../types.js';
import { cacheDir, makeFinding, toRepoPath } from '../util.js';

/** Datas de fim de suporte (endoflife.date). Atualizadas em tempo de execução quando há rede; esta é a cópia de dez/2026. */
type Cycle = { cycle: string; eol: string | boolean; lts?: string | boolean };
const EMBEDDED: Record<'dotnet' | 'nodejs' | 'dotnetfx', Cycle[]> = {
  dotnet: [
    { cycle: '11', eol: '2028-11-14', lts: false }, { cycle: '10', eol: '2028-11-14', lts: true },
    { cycle: '9', eol: '2026-11-10', lts: false }, { cycle: '8', eol: '2026-11-10', lts: true },
    { cycle: '7', eol: '2024-05-14' }, { cycle: '6', eol: '2024-11-12', lts: true }, { cycle: '5', eol: '2022-05-10' },
    { cycle: '3.1', eol: '2022-12-13', lts: true }, { cycle: '3.0', eol: '2020-03-03' },
    { cycle: '2.2', eol: '2019-12-23' }, { cycle: '2.1', eol: '2021-08-21', lts: true }, { cycle: '2.0', eol: '2018-10-01' },
    { cycle: '1.1', eol: '2019-06-27' }, { cycle: '1.0', eol: '2019-06-27' },
  ],
  nodejs: [
    { cycle: '26', eol: '2029-04-30', lts: '2026-10-28' }, { cycle: '25', eol: '2026-06-01', lts: false },
    { cycle: '24', eol: '2028-04-30', lts: '2025-10-28' }, { cycle: '23', eol: '2025-06-01' },
    { cycle: '22', eol: '2027-04-30', lts: '2024-10-29' }, { cycle: '21', eol: '2024-06-01' },
    { cycle: '20', eol: '2026-04-30', lts: '2023-10-24' }, { cycle: '19', eol: '2023-06-01' },
    { cycle: '18', eol: '2025-04-30', lts: '2022-10-25' }, { cycle: '17', eol: '2022-06-01' },
    { cycle: '16', eol: '2023-09-11', lts: '2021-10-26' }, { cycle: '15', eol: '2021-06-01' },
    { cycle: '14', eol: '2023-04-30', lts: '2020-10-27' }, { cycle: '12', eol: '2022-04-30', lts: '2019-10-21' },
    { cycle: '10', eol: '2021-04-30', lts: '2018-10-30' }, { cycle: '8', eol: '2019-12-31', lts: '2017-10-31' },
  ],
  dotnetfx: [
    { cycle: '4.8.1', eol: false }, { cycle: '4.8', eol: false }, { cycle: '4.7.2', eol: false }, { cycle: '4.7.1', eol: false },
    { cycle: '4.7', eol: false }, { cycle: '4.6.2', eol: '2027-01-12' }, { cycle: '4.6.1', eol: '2022-04-26' },
    { cycle: '4.6', eol: '2022-04-26' }, { cycle: '4.5.2', eol: '2022-04-26' }, { cycle: '4.5.1', eol: '2016-01-12' },
    { cycle: '4.5', eol: '2016-01-12' }, { cycle: '4.0', eol: '2016-01-12' },
  ],
};

/** Busca as datas atuais (5s de limite) e guarda por 7 dias; sem rede, usa a cópia embutida. */
async function eolData(root: string): Promise<typeof EMBEDDED> {
  const file = path.join(cacheDir(root), 'eol.json');
  try {
    const cached = JSON.parse(readFileSync(file, 'utf8')) as { at: number; data: typeof EMBEDDED };
    if (Date.now() - cached.at < 7 * 864e5) return cached.data;
  } catch { /* sem cache */ }
  try {
    const get = async (p: string) => {
      const r = await fetch(`https://endoflife.date/api/${p}.json`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(String(r.status));
      return (await r.json()) as Cycle[];
    };
    const [dotnet, nodejs, dotnetfx] = await Promise.all([get('dotnet'), get('nodejs'), get('dotnetfx')]);
    const data = { dotnet, nodejs, dotnetfx };
    writeFileSync(file, JSON.stringify({ at: Date.now(), data }));
    return data;
  } catch {
    return EMBEDDED;
  }
}

const fmt = (d: string) => d.split('-').reverse().join('/');

/** Último LTS ainda suportado, para sugerir a atualização. */
function latestLts(list: Cycle[], today: string): string | undefined {
  return list.filter((c) => c.lts && (c.eol === false || (typeof c.eol === 'string' && c.eol > today)))
    .sort((a, b) => Number(b.cycle) - Number(a.cycle))[0]?.cycle;
}

interface Usage { product: 'dotnet' | 'nodejs' | 'dotnetfx'; cycle: string; file: string; line: number; label: string; minimumOnly?: boolean }

/** Onde o projeto declara a versão do runtime: csproj, global.json, .nvmrc, engines, Dockerfile, CI. */
export function findRuntimeUsages(root: string, stacks: Stack[]): Usage[] {
  const out: Usage[] = [];
  const read = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  const lineOf = (text: string, idx: number) => text.slice(0, idx).split('\n').length;

  if (stacks.includes('dotnet')) {
    for (const proj of findFiles(root, (n) => /\.(csproj|fsproj|vbproj)$/i.test(n), 5)) {
      const text = read(proj);
      for (const m of text.matchAll(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/g)) {
        for (const tfm of m[1]!.split(';').map((s) => s.trim()).filter(Boolean)) {
          const net = /^net(\d+)\.(\d+)/.exec(tfm);
          const core = /^netcoreapp(\d+\.\d+)/.exec(tfm);
          const fx = /^net(\d)(\d)(\d)?$/.exec(tfm);
          const u = { file: proj, line: lineOf(text, m.index!), label: tfm };
          if (net && Number(net[1]) >= 5) out.push({ ...u, product: 'dotnet', cycle: net[1]! });
          else if (core) out.push({ ...u, product: 'dotnet', cycle: core[1]! });
          else if (fx) out.push({ ...u, product: 'dotnetfx', cycle: [fx[1], fx[2], fx[3]].filter(Boolean).join('.') });
        }
      }
    }
    const gj = path.join(root, 'global.json');
    const gm = /"version"\s*:\s*"(\d+)\.(\d+)/.exec(read(gj));
    if (gm) out.push({ product: 'dotnet', cycle: Number(gm[1]) >= 5 ? gm[1]! : `${gm[1]}.${gm[2]}`, file: gj, line: lineOf(read(gj), gm.index), label: `SDK ${gm[1]}.${gm[2]} (global.json)` });
  }
  if (stacks.includes('node')) {
    for (const f of ['.nvmrc', '.node-version']) {
      const m = /^v?(\d+)/.exec(read(path.join(root, f)).trim());
      if (m) out.push({ product: 'nodejs', cycle: m[1]!, file: path.join(root, f), line: 1, label: `Node ${m[1]} (${f})` });
    }
    const pkgText = read(path.join(root, 'package.json'));
    const eng = /"node"\s*:\s*"([^"]+)"/.exec(pkgText.slice(pkgText.indexOf('"engines"')));
    if (pkgText.includes('"engines"') && eng) {
      // ">=16" ou "^18 || ^20": a menor versão aceita é a que importa
      const majors = [...eng[1]!.matchAll(/(\d+)/g)].map((x) => Number(x[1])).filter((n) => n >= 4 && n < 100);
      if (majors.length) out.push({ product: 'nodejs', cycle: String(Math.min(...majors)), file: path.join(root, 'package.json'), line: lineOf(pkgText, pkgText.indexOf('"engines"')), label: `Node ${eng[1]} (engines)`, minimumOnly: true });
    }
  }
  // imagens Docker e CI valem para qualquer stack
  const images: string[] = [...dockerfiles(root), path.join(root, '.gitlab-ci.yml')].filter((f) => existsSync(f));
  for (const f of images) {
    const text = read(f);
    for (const m of text.matchAll(/(?:FROM|image:)\s+["']?(?:docker\.io\/)?(?:library\/)?node:(\d+)/gi)) {
      out.push({ product: 'nodejs', cycle: m[1]!, file: f, line: lineOf(text, m.index!), label: `imagem node:${m[1]}` });
    }
    for (const m of text.matchAll(/(?:FROM|image:)\s+["']?mcr\.microsoft\.com\/dotnet\/(?:core\/)?(?:sdk|aspnet|runtime|runtime-deps):(\d+)\.(\d+)/gi)) {
      const cycle = Number(m[1]) >= 5 ? m[1]! : `${m[1]}.${m[2]}`;
      out.push({ product: 'dotnet', cycle, file: f, line: lineOf(text, m.index!), label: `imagem dotnet ${m[1]}.${m[2]}` });
    }
  }
  return out;
}

const NAMES = { dotnet: '.NET', nodejs: 'Node.js', dotnetfx: '.NET Framework' };

/** Runtimes em fim de suporte (ou perto dele): sem correção de segurança depois da data. */
export async function lifecycleCollector(ctx: Context, stacks: Stack[]): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'lifecycle', findings: [], warnings: [] };
  const usages = findRuntimeUsages(ctx.root, stacks);
  if (!usages.length) return result;
  const data = await eolData(ctx.root);
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 180 * 864e5).toISOString().slice(0, 10);
  for (const u of usages) {
    const c = data[u.product].find((x) => x.cycle === u.cycle);
    if (!c || typeof c.eol !== 'string') continue;
    const lts = u.product === 'dotnetfx' ? '4.8.1' : latestLts(data[u.product], today);
    const target = lts ? ` Atualize para ${NAMES[u.product]} ${lts}${u.product === 'dotnetfx' ? ' ou migre para o .NET moderno' : ' (LTS)'}.` : '';
    let severity: Severity | null = null;
    let msg = '';
    // "engines" só diz a mínima aceita: o projeto pode já rodar numa versão nova
    if (c.eol <= today) { severity = u.minimumOnly ? 'minor' : 'major'; msg = `${NAMES[u.product]} ${u.cycle} está sem suporte desde ${fmt(c.eol)}: não recebe mais correções de segurança.${target}`; }
    else if (c.eol <= soon) { severity = 'minor'; msg = `${NAMES[u.product]} ${u.cycle} perde o suporte em ${fmt(c.eol)}.${target}`; }
    if (!severity) continue;
    result.findings.push(makeFinding({
      tool: 'lifecycle', ruleId: `eol/${u.product}-${u.cycle}`, category: 'dependency', severity,
      message: `${msg} (${u.label})`, file: toRepoPath(ctx.root, u.file), line: u.line,
      helpUri: `https://endoflife.date/${u.product}`,
    }, ctx.config.severityOverrides));
  }
  return result;
}
