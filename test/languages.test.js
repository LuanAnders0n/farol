import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseJavacOutput, cvssToSeverity } from '../dist/collectors/java.js';
import { classifyRuff } from '../dist/collectors/python.js';
import { classifyLicense } from '../dist/collectors/licenses.js';

test('javac: formato do Maven e do Gradle/javac, com dedupe', () => {
  const out = `[INFO] Compiling 2 source files
[ERROR] /repo/src/main/java/com/ex/Bad.java:[2,32] cannot find symbol
  symbol:   variable undefinedVar
[WARNING] /repo/src/main/java/com/ex/App.java:[7,5] [rawtypes] found raw type: List
[ERROR] /repo/src/main/java/com/ex/Bad.java:[2,32] cannot find symbol
src/main/java/com/ex/App.java:11: warning: [divzero] division by zero
C:\\repo\\src\\main\\java\\com\\ex\\App.java:15: error: reference to Date is ambiguous
3 errors`;
  const d = parseJavacOutput(out);
  assert.equal(d.length, 4);
  assert.deepEqual(d[0], { file: '/repo/src/main/java/com/ex/Bad.java', line: 2, column: 32, level: 'error', message: 'cannot find symbol', lint: undefined });
  assert.equal(d[1].lint, 'rawtypes');
  assert.equal(d[1].message, 'found raw type: List');
  assert.equal(d[2].lint, 'divzero');
  assert.equal(d[3].file, 'C:\\repo\\src\\main\\java\\com\\ex\\App.java');
});

test('ruff: segurança, bug e estilo', () => {
  assert.deepEqual(classifyRuff('S602'), { severity: 'critical', category: 'vulnerability' });
  assert.deepEqual(classifyRuff('S105'), { severity: 'major', category: 'vulnerability' });
  assert.deepEqual(classifyRuff('F821'), { severity: 'critical', category: 'bug' });
  assert.deepEqual(classifyRuff('B006'), { severity: 'critical', category: 'bug' });
  assert.deepEqual(classifyRuff('F401'), { severity: 'minor', category: 'code-smell' });
  assert.deepEqual(classifyRuff(null), { severity: 'blocker', category: 'bug' });
});

test('licenças: OR aceita a alternativa permissiva, AND exige todas', () => {
  const deny = ['GPL-*', 'AGPL-*'], warn = ['LGPL-*'];
  assert.equal(classifyLicense('MIT', deny, warn), 'ok');
  assert.equal(classifyLicense('GPL-3.0-or-later', deny, warn), 'deny');
  assert.equal(classifyLicense('(MIT OR GPL-3.0)', deny, warn), 'ok');
  assert.equal(classifyLicense('MIT AND GPL-2.0', deny, warn), 'deny');
  assert.equal(classifyLicense('LGPL-2.1', deny, warn), 'warn');
  assert.equal(classifyLicense('', deny, warn), 'unknown');
  assert.equal(classifyLicense('UNLICENSED', deny, warn), 'unknown');
});

test('CVSS → severidade', () => {
  assert.equal(cvssToSeverity('9.8'), 'blocker');
  assert.equal(cvssToSeverity('7.5'), 'critical');
  assert.equal(cvssToSeverity('5'), 'major');
  assert.equal(cvssToSeverity('2.1'), 'minor');
  assert.equal(cvssToSeverity(undefined), 'major');
});
