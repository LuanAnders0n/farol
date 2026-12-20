import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { computeHotspots, type HotspotReport } from '../hotspots.js';
import type { Finding } from '../types.js';
import { rerenderReport } from './report.js';
import { openInBrowser } from './open.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: number, s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);

export function printHotspots(r: HotspotReport, max: number) {
  const log = console.log;
  log(c(1, `  🎯 Por onde começar`) + c(90, ` (últimos ${r.months} meses, ${r.events} entregas)`));
  r.hotspots.slice(0, max).forEach((h, i) => {
    log(`  ${String(i + 1).padStart(2)}. ${h.file}  ${c(90, h.reasons.join(' · '))}`);
  });
  if (r.ticketAdoption != null) {
    const pct = r.ticketAdoption.toFixed(0);
    log(c(90, `  Entregas dos últimos 90 dias citando chamado: ${pct}% (${r.recentEvents}). Quanto maior, mais preciso o ranking.`));
  }
  for (const w of r.warnings) log(c(33, `  ! ${w}`));
  log('');
}

/** "farol hotspots": recalcula o ranking com os achados da última análise (não roda as ferramentas de novo). */
export async function hotspotsCommand(root: string, out: string, opts: { months?: number; top?: number; open?: boolean }): Promise<number> {
  const outDir = path.resolve(root, out);
  const file = path.join(outDir, 'findings.json');
  const config = loadConfig(root);
  if (opts.months) config.hotspots.months = opts.months;
  if (opts.top) config.hotspots.top = opts.top;
  const doc = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { findings: Finding[]; hotspots?: HotspotReport } : null;
  if (!doc) console.log('Sem análise anterior: o ranking usa só o histórico do git. Rode "farol analyze" para cruzar com os achados.\n');
  const report = await computeHotspots(root, doc?.findings ?? [], config);
  if (!report) { console.error('Não é um repositório git.'); return 2; }
  console.log('');
  if (!report.hotspots.length) console.log('  Nenhum hotspot: sem mudanças em arquivos de código no período.');
  else printHotspots(report, config.hotspots.top);
  if (doc) {
    doc.hotspots = report;
    writeFileSync(file, JSON.stringify(doc, null, 2));
    const html = rerenderReport(root, outDir);
    if (html) {
      console.log(`  Relatório atualizado: ${path.relative(root, html)}`);
      if (opts.open) openInBrowser(html);
    }
  }
  return 0;
}
