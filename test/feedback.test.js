// Feedback de uso real: versão do TypeScript no lint, dependência de dev na auditoria e config tratada como código morto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chooseTypescript, semverInRange } from '../dist/typescript-version.js';
import { devOnlySeverity } from '../dist/collectors/npm-audit.js';
import { CONFIG_FILE, referencedIn } from '../dist/collectors/knip.js';

const projeto = (tsVersion, declared) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'farol-ts-'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: declared ? { typescript: declared } : {} }));
  if (tsVersion) {
    mkdirSync(path.join(dir, 'node_modules', 'typescript'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'typescript', 'package.json'), JSON.stringify({ name: 'typescript', version: tsVersion }));
  }
  return dir;
};

test('faixa de versão do TypeScript (inclui pré-release)', () => {
  assert.equal(semverInRange('5.4.5', '>=4.8.4 <6.1.0'), true);
  assert.equal(semverInRange('6.0.3', '>=4.8.4 <6.1.0'), true);
  assert.equal(semverInRange('7.1.2', '>=4.8.4 <6.1.0'), false);
  assert.equal(semverInRange('4.7.4', '>=4.8.4 <6.1.0'), false);
  assert.equal(semverInRange('6.1.0-dev.20261201', '>=4.8.4 <6.1.0'), false);
});

test('lint usa o TypeScript do projeto quando o typescript-eslint suporta', () => {
  const dir = projeto('5.4.5', '^5.4.0');
  const ts = chooseTypescript(dir);
  assert.deepEqual([ts.source, ts.version, ts.dir, ts.note], ['projeto', '5.4.5', dir, undefined]);
});

test('TypeScript 7 no projeto: usa o 6.0 do Farol e explica', () => {
  const ts = chooseTypescript(projeto('7.1.2', '^7.1.0'));
  assert.equal(ts.source, 'farol');
  assert.match(ts.version, /^6\.0\./);
  assert.equal(ts.dir, undefined);
  assert.match(ts.note, /TypeScript 7\.1\.2.*ponte/);
});

test('TypeScript declarado e não instalado: avisa', () => {
  const ts = chooseTypescript(projeto(undefined, '~5.6.0'));
  assert.equal(ts.source, 'farol');
  assert.match(ts.note, /não está instalado/);
  assert.equal(chooseTypescript(projeto()).note, undefined);
});

test('auditoria: falha só em dependência de dev desce de nível; pacote malicioso não', () => {
  assert.equal(devOnlySeverity('blocker', ['Path Traversal']), 'major');
  assert.equal(devOnlySeverity('critical', ['ReDoS']), 'minor');
  assert.equal(devOnlySeverity('major', ['x']), 'minor');
  assert.equal(devOnlySeverity('blocker', ['Embedded Malicious Code in event-stream']), 'blocker');
  assert.equal(devOnlySeverity('critical', ['Malware in faker-js-new']), 'critical');
});

test('arquivo de config não é código morto', () => {
  for (const f of ['pwa-assets.config.ts', 'vite.config.mts', '.eslintrc.cjs', 'jest.setup.js', 'src/setupTests.ts', 'src/setupProxy.js', 'config-overrides.js', 'public/sw.js', 'src/service-worker.ts']) {
    assert.ok(CONFIG_FILE.test(f), f);
  }
  for (const f of ['src/configuracao.ts', 'src/utils/format.ts', 'src/swiper.ts', 'src/Setup.tsx']) {
    assert.ok(!CONFIG_FILE.test(f), f);
  }
});

test('arquivo citado no package.json não é código morto (mas "vite build" não cita build.ts)', () => {
  const s = ['vite build', 'pwa-assets-generator --preset minimal public/logo.svg', 'node ./scripts/gerar-icones', 'tsx scripts/seed.ts', 'public/icons/manifest-icon.ts'];
  assert.ok(referencedIn('scripts/gerar-icones.ts', s));
  assert.ok(referencedIn('scripts/seed.ts', s));
  assert.ok(referencedIn('public/icons/manifest-icon.ts', s));
  assert.ok(!referencedIn('src/build.ts', s));
  assert.ok(!referencedIn('src/logo.ts', s));
});
