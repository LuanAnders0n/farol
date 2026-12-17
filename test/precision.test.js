import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff } from '../dist/git.js';
import { globToRegExp } from '../dist/glob.js';
import { parseJsonc } from '../dist/jsonc.js';
import { dedupe, markNew } from '../dist/precision.js';
import { parseCobertura, parseLcov } from '../dist/collectors/coverage.js';

const f = (o) => ({ tool: 'eslint', ruleId: 'r', message: 'm', severity: 'critical', category: 'bug', file: 'src/a.ts', line: 1, fingerprint: 'fp', ...o });

test('diff -U0 vira linhas alteradas por arquivo', () => {
  const diff = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -3,0 +4,2 @@ x
+novo
+novo2
@@ -10 +12 @@
-velho
+trocado
--- a/src/b.ts
+++ /dev/null
@@ -1,3 +0,0 @@
`;
  const m = parseUnifiedDiff(diff, (p) => p);
  assert.deepEqual([...m.get('src/a.ts')], [4, 5, 12]);
  assert.equal(m.has('src/b.ts'), false);
});

test('glob', () => {
  assert.ok(globToRegExp('**/node_modules/**').test('a/node_modules/x/y.js'));
  assert.ok(globToRegExp('**/node_modules/**').test('node_modules/x.js'));
  assert.ok(globToRegExp('src/**/*.{ts,tsx}').test('src/a/b/c.tsx'));
  assert.ok(!globToRegExp('src/*.ts').test('src/a/b.ts'));
});

test('tsconfig com comentários e vírgula sobrando', () => {
  assert.deepEqual(parseJsonc('{ // c\n "a": "http://x", /* b */ "b": [1,], }'), { a: 'http://x', b: [1] });
});

test('baseline respeita contagem e diff filtra por linha', () => {
  const list = [f({ line: 1 }), f({ line: 2 }), f({ fingerprint: 'outro', line: 5 }), f({ fingerprint: 'tsc', severity: 'blocker', line: 99 })];
  markNew(list, { version: 1, createdAt: '', fingerprints: { fp: 1 } }, new Map([['src/a.ts', new Set([2])]]));
  assert.deepEqual(list.map((x) => x.isNew), [false, true, false, true]); // erro de compilação conta mesmo fora do diff
});

test('dedupe só junta vulnerabilidades de ferramentas diferentes', () => {
  const out = dedupe([
    f({ tool: 'eslint', category: 'vulnerability', severity: 'major' }),
    f({ tool: 'semgrep', category: 'vulnerability', severity: 'critical' }),
    f({ tool: 'tsc', category: 'bug' }), f({ tool: 'eslint', category: 'bug' }),
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[0].tool, 'semgrep');
  assert.deepEqual(out[0].alsoReportedBy, ['eslint']);
});

test('lcov e cobertura', () => {
  const m = parseLcov('SF:/r/src/a.ts\nDA:1,1\nDA:2,0\nend_of_record\n', '/r', '/r');
  assert.deepEqual([...m.get('src/a.ts')], [[1, 1], [2, 0]]);
  const xml = `<coverage><sources><source>/r/</source></sources><packages><package><classes>
  <class name="A" filename="Api/A.cs" line-rate="0.5"><lines><line number="3" hits="2" branch="false"/><line hits="0" number="4"/></lines></class>
  </classes></package></packages></coverage>`;
  const c = parseCobertura(xml, '/r', '/r');
  assert.deepEqual([...c.get('Api/A.cs')], [[3, 2], [4, 0]]);
});
