import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Finding } from '../types.js';

/** Mostra quais regras/arquivos mais geram achados, para calibrar o farol.config.json. */
export function stats(root: string, out: string): number {
  const file = path.join(path.resolve(root, out), 'findings.json');
  if (!existsSync(file)) { console.error('Rode "farol analyze" antes.'); return 2; }
  const { findings, ignoredCount } = JSON.parse(readFileSync(file, 'utf8')) as { findings: Finding[]; ignoredCount?: number };
  const top = <K extends string>(key: (f: Finding) => K, n: number) => {
    const m = new Map<K, Finding[]>();
    for (const f of findings) m.set(key(f), [...(m.get(key(f)) ?? []), f]);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, n);
  };
  const pct = (n: number) => `${((n / Math.max(1, findings.length)) * 100).toFixed(0)}%`.padStart(4);
  console.log(`\n${findings.length} achado(s)${ignoredCount ? `, ${ignoredCount} ignorado(s)` : ''}\n`);
  console.log('Regras que mais aparecem:');
  for (const [rule, list] of top((f) => f.ruleId, 15)) {
    console.log(`  ${String(list.length).padStart(5)} ${pct(list.length)}  ${list[0]!.severity.padEnd(8)} ${rule}  (${list[0]!.tool})`);
  }
  console.log('\nArquivos com mais achados:');
  for (const [f, list] of top((x) => x.file, 10)) console.log(`  ${String(list.length).padStart(5)}  ${f}`);
  console.log('\nPor ferramenta:');
  for (const [t, list] of top((x) => x.tool, 20)) console.log(`  ${String(list.length).padStart(5)}  ${t}`);

  const noisy = top((f) => f.ruleId, 50).filter(([, l]) => l.length >= Math.max(10, findings.length * 0.15) && ['minor', 'info'].includes(l[0]!.severity));
  if (noisy.length) {
    console.log('\nDica: estas regras de baixa severidade dominam o relatório. Se não agregam, desligue-as:');
    console.log(`  "severityOverrides" não desliga; use farol.ignore.json: { "ignore": [${noisy.map(([r]) => `{ "rule": "${r}", "reason": "..." }`).join(', ')}] }`);
  }
  console.log('');
  return 0;
}
