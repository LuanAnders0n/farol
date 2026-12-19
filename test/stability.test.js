import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Linter } from 'eslint';
import farol from '../configs/eslint-plugin-farol.js';
import { discoverRoutes } from '../dist/collectors/smoke.js';
import { dotnetLayerViolations, DEFAULT_DOTNET_LAYERS } from '../dist/collectors/architecture.js';
import { projectHasNullable } from '../dist/collectors/dotnet.js';
import { missingStrictFlags } from '../dist/collectors/tsc.js';
import { findRuntimeUsages } from '../dist/collectors/lifecycle.js';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'farol-'));
const put = (root, file, text) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };

test('plugin farol: JSON.parse, fetch sem timeout, erro engolido', () => {
  const linter = new Linter();
  const rules = { 'farol/json-parse-in-try': 'error', 'farol/fetch-needs-timeout': 'error', 'farol/no-swallowed-error': 'error' };
  const run = (code) => linter.verify(code, [{ plugins: { farol }, rules, languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } }]).map((m) => m.ruleId);
  assert.deepEqual(run('const a = JSON.parse(x);'), ['farol/json-parse-in-try']);
  assert.deepEqual(run('try { JSON.parse(x) } catch (e) { throw e }'), []);
  assert.deepEqual(run('fetch("/a");'), ['farol/fetch-needs-timeout']);
  assert.deepEqual(run('fetch("/a", { method: "POST" });'), ['farol/fetch-needs-timeout']);
  assert.deepEqual(run('fetch("/a", { signal: AbortSignal.timeout(5000) });'), []);
  assert.deepEqual(run('fetch("/a", opts);'), []);
  assert.deepEqual(run('import axios from "axios"; axios.create({ baseURL: "/" });'), ['farol/fetch-needs-timeout']);
  assert.deepEqual(run('try { f() } catch (e) { console.error(e) }'), ['farol/no-swallowed-error']);
  assert.deepEqual(run('p.catch(() => {});'), ['farol/no-swallowed-error']);
  assert.deepEqual(run('p.catch((e) => setErro(e));'), []);
});

test('rotas: Next app router, React Router e parâmetros', () => {
  const root = tmp();
  put(root, 'app/page.tsx', '');
  put(root, 'app/(auth)/login/page.tsx', '');
  put(root, 'app/usuarios/[id]/page.tsx', '');
  put(root, 'app/docs/[...slug]/page.tsx', '');
  put(root, 'src/router.tsx', "createBrowserRouter([{ path: '/perfil' }, { path: '/pedidos/:pedidoId' }, { path: '*' }])");
  const routes = discoverRoutes(root, { id: '7' }).map((r) => r.path).sort();
  assert.deepEqual(routes, ['/', '/login', '/perfil', '/usuarios/7']);
});

test('camadas .NET: domínio não referencia infraestrutura nem teste', () => {
  const refs = [
    { from: 'Loja.Domain', to: 'Loja.Infrastructure', file: 'a', line: 3 },
    { from: 'Loja.Api', to: 'Loja.Application', file: 'b', line: 4 },
    { from: 'Loja.Application', to: 'Loja.Api', file: 'c', line: 5 },
    { from: 'Loja.Api', to: 'Loja.Tests', file: 'd', line: 6 },
    { from: 'Loja.Tests', to: 'Loja.Domain', file: 'e', line: 7 },
  ];
  const v = dotnetLayerViolations(refs, DEFAULT_DOTNET_LAYERS);
  assert.deepEqual(v.map((x) => `${x.from}>${x.to}`), ['Loja.Domain>Loja.Infrastructure', 'Loja.Application>Loja.Api', 'Loja.Api>Loja.Tests']);
});

test('nullable: no csproj ou num Directory.Build.props acima', () => {
  const root = tmp();
  put(root, 'A/A.csproj', '<Project><PropertyGroup><Nullable>enable</Nullable></PropertyGroup></Project>');
  put(root, 'B/B.csproj', '<Project></Project>');
  put(root, 'C/sub/C.csproj', '<Project></Project>');
  put(root, 'C/Directory.Build.props', '<Project><PropertyGroup><Nullable>enable</Nullable></PropertyGroup></Project>');
  assert.equal(projectHasNullable(path.join(root, 'A/A.csproj'), root), true);
  assert.equal(projectHasNullable(path.join(root, 'B/B.csproj'), root), false);
  assert.equal(projectHasNullable(path.join(root, 'C/sub/C.csproj'), root), true);
});

test('modo estrito: só as flags que faltam, seguindo extends', () => {
  const root = tmp();
  put(root, 'tsconfig.base.json', '{ "compilerOptions": { "strict": true } }');
  put(root, 'tsconfig.json', '{ // comentário\n "extends": "./tsconfig.base.json", "compilerOptions": { "noImplicitReturns": true } }');
  assert.deepEqual(missingStrictFlags(path.join(root, 'tsconfig.json')), ['--noUncheckedIndexedAccess', '--noFallthroughCasesInSwitch']);
});

test('fim de suporte: csproj, global.json, .nvmrc, engines e imagens', () => {
  const root = tmp();
  put(root, 'package.json', '{ "name": "x", "engines": { "node": "^18 || ^20" } }');
  put(root, '.nvmrc', 'v20.11.0\n');
  put(root, 'Api/Api.csproj', '<Project>\n<PropertyGroup>\n<TargetFrameworks>net8.0;net48</TargetFrameworks>\n</PropertyGroup>\n</Project>');
  put(root, 'global.json', '{ "sdk": { "version": "9.0.100" } }');
  put(root, 'Dockerfile', 'FROM node:18-alpine\nFROM mcr.microsoft.com/dotnet/aspnet:8.0\n');
  const u = findRuntimeUsages(root, ['node', 'dotnet']).map((x) => `${x.product}:${x.cycle}`).sort();
  assert.deepEqual(u, ['dotnet:8', 'dotnet:8', 'dotnet:9', 'dotnetfx:4.8', 'nodejs:18', 'nodejs:18', 'nodejs:20']);
});
