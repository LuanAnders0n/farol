import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../dist/config.js';
import { branchFromMerge, computeHotspots, parseNumstatPath, rankHotspots } from '../dist/hotspots.js';
import { ticketsIn, ticketsInBranch } from '../dist/tickets.js';
import { parseYarnAudit } from '../dist/collectors/npm-audit.js';
import { calibrateDupeKeys } from '../dist/collectors/eslint.js';
import { prodTreeFromNodeModules } from '../dist/collectors/licenses.js';
import { satisfiesNode } from '../dist/util.js';

const cfg = structuredClone(DEFAULT_CONFIG);

test('chamados: ADAM-123 e #45 sim, UTF-8 e CVE não; branch em minúsculas', () => {
  assert.deepEqual(ticketsIn('ADAM-123 corrige modal (#45)', cfg.tickets.pattern), ['ADAM-123', '#45']);
  assert.deepEqual(ticketsIn('converte para UTF-8 e corrige CVE-2021-44228', cfg.tickets.pattern), []);
  assert.deepEqual(ticketsInBranch('fix/adam-77-modal', cfg.tickets.pattern), ['ADAM-77']);
});

test('merge: nome da branch no GitLab e no GitHub', () => {
  assert.equal(branchFromMerge("Merge branch 'fix/ADAM-9' into 'master'"), 'fix/ADAM-9');
  assert.equal(branchFromMerge('Merge pull request #12 from org/hotfix/login'), 'hotfix/login');
  assert.equal(branchFromMerge('feat: tela nova'), undefined);
});

test('numstat com renomeação', () => {
  assert.deepEqual(parseNumstatPath('src/{old => new}/a.ts'), ['src/new/a.ts', 'src/old/a.ts']);
  assert.deepEqual(parseNumstatPath('a.ts => b.ts'), ['b.ts', 'a.ts']);
  assert.deepEqual(parseNumstatPath('src/{ => sub}/a.ts'), ['src/sub/a.ts', 'src/a.ts']);
});

test('ranking: muda + corrige + achados vem primeiro; código parado fica fora', () => {
  const now = Date.now();
  const ev = (files, subject, daysAgo = 10, body = '') => ({ hash: 'x', author: 'a', time: now - daysAgo * 86400000, subject, body, branch: branchFromMerge(subject), files });
  const events = [
    ev(['src/Pedido.tsx'], "Merge branch 'fix/ADAM-1' into 'master'"),
    ev(['src/Pedido.tsx'], 'corrige total do pedido ADAM-2'),
    ev(['src/Pedido.tsx', 'src/Lista.tsx'], 'feat: filtros'),
    ev(['src/Lista.tsx'], 'feat: ordenação'),
    ev(['README.md'], 'docs'),
  ];
  const findings = [
    { file: 'src/Pedido.tsx', severity: 'critical' }, { file: 'src/Pedido.tsx', severity: 'major' },
    { file: 'src/Lista.tsx', severity: 'minor' }, { file: 'src/Parado.tsx', severity: 'blocker' },
  ];
  const r = rankHotspots({ events, renames: new Map(), authorsByFile: new Map() }, findings, cfg, { now });
  assert.deepEqual(r.hotspots.map((h) => h.file), ['src/Pedido.tsx', 'src/Lista.tsx']);
  const top = r.hotspots[0];
  assert.equal(top.fixes, 2);
  assert.deepEqual(top.bugTickets.sort(), ['ADAM-1', 'ADAM-2']);
  assert.match(top.reasons.join(' · '), /mudou em 3 entrega.*2 correção.*2 achado/);
  // 2 de 5 entregas citam chamado
  assert.equal(r.ticketAdoption, 40);
});

test('hotspots num repositório git de verdade (merges, renomeação, autores)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'farol-hot-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'ci@x' } });
  const commit = (file, content, msg, who = 'ana@x') => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
    g('add', '-A');
    execFileSync('git', ['commit', '-qm', msg], { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: who, GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'ci@x' } });
  };
  g('init', '-q', '-b', 'master');
  commit('src/modal.ts', 'a\n', 'inicial');
  commit('src/lista.ts', 'a\n', 'lista');
  // branch de correção mesclada com merge commit (fluxo do GitLab)
  g('checkout', '-qb', 'fix/adam-10');
  commit('src/modal.ts', 'b\n', 'ajusta fechamento', 'bia@x');
  commit('src/modal.ts', 'c\n', 'mais um ajuste', 'bia@x');
  g('checkout', '-q', 'master');
  g('merge', '--no-ff', '-q', '-m', "Merge branch 'fix/adam-10' into 'master'", 'fix/adam-10');
  commit('src/modal.ts', 'd\n', 'hotfix: modal abre duas vezes', 'caio@x');
  g('mv', 'src/modal.ts', 'src/Modal.tsx');
  g('commit', '-qm', 'renomeia modal');
  commit('src/lista.ts', 'b\n', 'feat ADAM-11 paginação');
  return computeHotspots(dir, [{ file: 'src/Modal.tsx', severity: 'critical' }], cfg).then((r) => {
    const modal = r.hotspots.find((h) => h.file === 'src/Modal.tsx');
    assert.ok(modal, JSON.stringify(r.hotspots));
    assert.equal(r.hotspots[0].file, 'src/Modal.tsx');
    // inicial + merge (conta uma vez) + hotfix + renomeação
    assert.equal(modal.changes, 4);
    assert.equal(modal.fixes, 2);
    assert.deepEqual(modal.bugTickets, ['ADAM-10']);
    // ana, bia, caio e quem renomeou
    assert.equal(modal.authors, 4);
    assert.equal(r.shallow, false);
  });
});

test('yarn audit: formato do yarn 1 e do yarn 2+', () => {
  const v1 = [
    '{"type":"auditAdvisory","data":{"resolution":{"id":1},"advisory":{"module_name":"axios","severity":"high","title":"SSRF","url":"https://x/1","vulnerable_versions":"<0.21.2"}}}',
    '{"type":"auditSummary","data":{"vulnerabilities":{"high":1}}}',
  ].join('\n');
  assert.deepEqual(parseYarnAudit(v1), [{ module: 'axios', severity: 'high', title: 'SSRF', range: '<0.21.2', url: 'https://x/1' }]);
  const berry = '{"value":"lodash","children":{"ID":2,"Issue":"Prototype Pollution","URL":"https://x/2","Severity":"critical","Vulnerable Versions":"<4.17.21"}}';
  assert.deepEqual(parseYarnAudit(berry), [{ module: 'lodash', severity: 'critical', title: 'Prototype Pollution', range: '<4.17.21', url: 'https://x/2' }]);
  assert.equal(parseYarnAudit('Usage Error: x'), null);
});

test('licenças pelo node_modules (yarn): só produção, segue dependências aninhadas', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'farol-yarn-'));
  const pkg = (rel, data) => { mkdirSync(path.join(dir, rel), { recursive: true }); writeFileSync(path.join(dir, rel, 'package.json'), JSON.stringify(data)); };
  pkg('.', { dependencies: { a: '1' }, devDependencies: { dev: '1' } });
  pkg('node_modules/a', { name: 'a', version: '1.0.0', license: 'MIT', dependencies: { b: '1', '@s/c': '1' } });
  pkg('node_modules/a/node_modules/b', { name: 'b', version: '2.0.0', license: 'GPL-3.0' });
  pkg('node_modules/@s/c', { name: '@s/c', version: '3.0.0', licenses: [{ type: 'ISC' }] });
  pkg('node_modules/dev', { name: 'dev', version: '1.0.0', license: 'AGPL-3.0' });
  const got = prodTreeFromNodeModules(dir).map((p) => `${p.name}@${p.version} ${p.license}`).sort();
  assert.deepEqual(got, ['@s/c@3.0.0 ISC', 'a@1.0.0 MIT', 'b@2.0.0 GPL-3.0']);
});

test('chave duplicada com o mesmo valor vira minor; com valor diferente continua', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'farol-dupe-'));
  writeFileSync(path.join(dir, 'a.ts'), [
    'export const a = {',
    '  cor: "azul",',
    '  cor: "azul",',
    '  tam: 1,',
    '  tam: 2,',
    '};',
  ].join('\n'));
  const mk = (line, ruleId = 'no-dupe-keys') => ({ ruleId, file: 'a.ts', line, severity: 'critical', category: 'bug', message: 'Duplicate key.' });
  const f = [mk(3), mk(5), mk(3, 'tsc/TS1117')];
  f[2].severity = 'blocker';
  await calibrateDupeKeys(dir, f, {});
  assert.equal(f[0].severity, 'minor');
  assert.equal(f[0].category, 'code-smell');
  assert.equal(f[1].severity, 'critical');
  assert.equal(f[2].severity, 'minor');
});

test('versão do Node contra engines', () => {
  const r = '^20.12||^22||>=24';
  assert.equal(satisfiesNode(r, '23.5.0'), false);
  assert.equal(satisfiesNode(r, '20.11.1'), false);
  assert.equal(satisfiesNode(r, '22.3.0'), true);
  assert.equal(satisfiesNode('>=18.18', '18.18.0'), true);
});
