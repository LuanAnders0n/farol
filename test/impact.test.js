import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Linter } from 'eslint';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import { createRequire } from 'node:module';
import farol from '../configs/eslint-plugin-farol.js';
import { classifyEslint, RULE_IMPACT } from '../dist/impact.js';
import { eslintCollector } from '../dist/collectors/eslint.js';
import { DEFAULT_CONFIG } from '../dist/config.js';

const sev = (ruleId, message, type) => classifyEslint(ruleId, message, type).severity;

test('régua: quebra em runtime é crítico, estilo é info', () => {
  assert.equal(sev('no-undef'), 'critical');
  assert.equal(sev('no-const-assign'), 'critical');
  assert.equal(sev('no-unsafe-optional-chaining'), 'critical');
  assert.equal(sev('no-async-promise-executor'), 'major');
  assert.equal(sev('react/no-unstable-nested-components'), 'major');
  assert.equal(sev('react-hooks/exhaustive-deps'), 'minor');
  assert.equal(sev('react/no-array-index-key'), 'minor');
  assert.equal(sev('react/jsx-no-constructed-context-values'), 'minor');
  assert.equal(sev('no-extra-boolean-cast'), 'info');
  assert.equal(sev('@typescript-eslint/no-require-imports'), 'info');
  assert.equal(sev('jsx-a11y/alt-text'), 'minor');
});

test('régua: o "error" da config não infla mais a severidade', () => {
  // antes: qualquer regra em "error" virava major. Agora vale o impacto, e a regra se declarar "suggestion" pesa
  assert.equal(sev('sonarjs/no-nested-conditional', '', 'suggestion'), 'minor');
  // "problem" que não é bug é corrigido pela tabela
  assert.equal(sev('no-prototype-builtins', '', 'problem'), 'minor');
  assert.equal(sev('@typescript-eslint/no-unused-vars', '', 'problem'), 'minor');
  // "suggestion" que é bug é corrigido pela tabela
  assert.equal(sev('sonarjs/no-in-misuse', '', 'suggestion'), 'major');
});

test('régua: regra fora da tabela segue o meta.type do ESLint', () => {
  assert.deepEqual([sev('plugin/x', '', 'problem'), classifyEslint('plugin/x', '', 'problem').category], ['major', 'bug']);
  assert.equal(sev('plugin/x', '', 'suggestion'), 'minor');
  assert.equal(sev('plugin/x', '', 'layout'), 'info');
  assert.equal(sev('plugin/x'), 'minor');
});

test('régua: segurança, padrão frágil e contexto', () => {
  assert.deepEqual([sev('no-eval'), classifyEslint('no-eval').category], ['critical', 'vulnerability']);
  assert.equal(sev('react/no-danger'), 'major');
  const cond = classifyEslint('react-hooks/rules-of-hooks', 'React Hook "useState" is called conditionally.');
  assert.deepEqual([cond.severity, cond.fragile], ['major', true]);
  assert.equal(sev('react-hooks/rules-of-hooks', 'React Hook "useState" cannot be called at the top level.'), 'critical');
  assert.equal(sev('farol/json-parse-in-try', 'JSON.parse de dado salvo no navegador (localStorage/sessionStorage) fora de try/catch'), 'critical');
  // a mensagem genérica cita "localStorage" como exemplo e não pode virar crítico por isso
  assert.equal(sev('farol/json-parse-in-try', 'JSON.parse fora de try/catch: um texto inválido (localStorage, resposta de API) derruba a tela.'), 'major');
});

test('régua: toda regra da tabela tem severidade válida e justificativa', () => {
  const valid = new Set(['blocker', 'critical', 'major', 'minor', 'info']);
  for (const [id, impact] of Object.entries(RULE_IMPACT)) {
    assert.ok(valid.has(impact.severity), id);
    assert.ok(impact.why?.trim(), `${id} sem why`);
  }
});

test('plugin farol: JSON.parse de localStorage, direto ou a um passo', () => {
  const linter = new Linter();
  const run = (code) => linter.verify(code, [{ plugins: { farol }, rules: { 'farol/json-parse-in-try': 'error' }, languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } }])
    .map((m) => (m.message.includes('dado salvo no navegador') ? 'storage' : 'generic'));
  assert.deepEqual(run('JSON.parse(localStorage.getItem("a"));'), ['storage']);
  assert.deepEqual(run('function getUser() { return window.localStorage.getItem("u"); } JSON.parse(getUser());'), ['storage']);
  assert.deepEqual(run('const get = () => sessionStorage.getItem("u"); JSON.parse(get());'), ['storage']);
  assert.deepEqual(run('const raw = sessionStorage.getItem("x"); JSON.parse(raw);'), ['storage']);
  assert.deepEqual(run('JSON.parse(resposta);'), ['generic']);
  assert.deepEqual(run('function f(texto) { return JSON.parse(texto); }'), ['generic']);
  assert.deepEqual(run('import { getUser } from "./store"; JSON.parse(getUser());'), ['generic']);
});

test('coletor: ambientes por arquivo deixam só o no-undef real, e ele sai crítico', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'farol-impact-'));
  const put = (file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  put('package.json', JSON.stringify({ name: 'app', dependencies: { react: '^18.0.0' } }));
  put('src/app.js', 'export const url = process.env.REACT_APP_API;\nexport function abrir() { return idInexistente; }\n');
  put('src/registerServiceWorker.js', 'export const sw = navigator.serviceWorker;\nexport const w = workbox;\n');
  put('src/app.test.js', 'test("soma", () => { expect(1 + 1).toBe(2); });\n');
  put('scripts/build.js', 'const fs = require("fs");\nmodule.exports = { fs, dir: __dirname, env: process.env.NODE_ENV };\n');
  put('config-overrides.js', 'module.exports = (config) => config;\n');
  put('public/custom-sw.js', 'importScripts("workbox-sw.js");\nworkbox.precaching.precacheAndRoute([]);\n');
  put('src/login-store.js', 'function getUserInfo() { return window.localStorage.getItem("userinfo"); }\nexport function usuario() { return JSON.parse(getUserInfo()); }\n');

  const outDir = path.join(root, '.farol');
  mkdirSync(path.join(outDir, 'raw'), { recursive: true });
  const res = await eslintCollector({ root, outDir, config: structuredClone(DEFAULT_CONFIG) });
  assert.deepEqual(res.warnings, []);

  const undef = res.findings.filter((f) => f.ruleId === 'no-undef').map((f) => `${f.file} ${f.message}`).sort();
  assert.deepEqual(undef, [
    "src/app.js 'idInexistente' is not defined.",
    "src/registerServiceWorker.js 'workbox' is not defined.", // workbox só existe dentro do service worker
  ]);
  assert.ok(res.findings.filter((f) => f.ruleId === 'no-undef').every((f) => f.severity === 'critical' && f.why));

  const parse = res.findings.find((f) => f.ruleId === 'farol/json-parse-in-try');
  assert.equal(parse?.severity, 'critical');
});

const require = createRequire(import.meta.url);
const rulesOf = (name) => { const m = require(name); return (m.default ?? m).rules; };

test('régua: toda regra da tabela existe no plugin instalado (pega nome errado ou regra removida numa atualização)', () => {
  const plugins = {
    '@typescript-eslint/': rulesOf('@typescript-eslint/eslint-plugin'),
    '@angular-eslint/': rulesOf('@angular-eslint/eslint-plugin'),
    'sonarjs/': rulesOf('eslint-plugin-sonarjs'),
    'react-hooks/': rulesOf('eslint-plugin-react-hooks'),
    'react/': rulesOf('eslint-plugin-react'),
    'jsx-a11y/': rulesOf('eslint-plugin-jsx-a11y'),
    'farol/': farol.rules,
  };
  const missing = Object.keys(RULE_IMPACT).filter((id) => {
    const prefix = Object.keys(plugins).find((p) => id.startsWith(p));
    return prefix ? !(id.slice(prefix.length) in plugins[prefix]) : !builtinRules.has(id);
  });
  assert.deepEqual(missing, []);
});

test('régua: setState no corpo é crítico pelas duas regras; any espalhado é minor', () => {
  assert.equal(sev('react-hooks/set-state-in-render'), 'critical');
  assert.equal(sev('sonarjs/no-hook-setter-in-body', '', 'problem'), 'critical');
  for (const r of ['assignment', 'member-access', 'call', 'argument', 'return']) {
    assert.equal(sev(`@typescript-eslint/no-unsafe-${r}`, '', 'problem'), 'minor', r);
  }
});
