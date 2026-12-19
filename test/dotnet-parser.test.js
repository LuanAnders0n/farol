import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyDotnet, parseBuildOutput } from '../dist/collectors/dotnet.js';

const SAMPLE = `
  Determining projects to restore...
/src/Api/Services/UserService.cs(42,17): warning S2259: 'user' is null on at least one execution path. [/src/Api/Api.csproj]
/src/Api/Services/UserService.cs(42,17): warning S2259: 'user' is null on at least one execution path. [/src/Api/Api.csproj::TargetFramework=net8.0]
C:\\src\\Api\\Data\\Repo.cs(10,9,10,30): warning CA2100: Review SQL queries for security vulnerabilities [C:\\src\\Api\\Api.csproj]
/src/Api/Program.cs(5,13): error CS0103: The name 'buider' does not exist in the current context [/src/Api/Api.csproj]
/src/Api/Api.csproj : warning NU1903: Package 'Newtonsoft.Json' 12.0.1 has a known high severity vulnerability
CSC : error CS5001: Program does not contain a static 'Main' method suitable for an entry point [/src/Worker/Worker.csproj]
/src/Api/Models/Dto.cs(3,18): warning IDE0051: Private member 'Dto.Unused' is unused [/src/Api/Api.csproj]
Build FAILED.
`;

test('extrai diagnósticos, deduplica multi-target e trata linhas sem arquivo', () => {
  const d = parseBuildOutput(SAMPLE);
  assert.equal(d.length, 6);
  assert.deepEqual(d[0], { file: '/src/Api/Services/UserService.cs', line: 42, column: 17, endLine: undefined, level: 'warning', code: 'S2259', message: "'user' is null on at least one execution path.", project: '/src/Api/Api.csproj' });
  assert.equal(d[1].file, 'C:\\src\\Api\\Data\\Repo.cs');
  assert.equal(d[1].endLine, 10);
  assert.equal(d[3].code, 'NU1903');
  assert.equal(d[3].line, 1);
  assert.equal(d[4].file, '/src/Worker/Worker.csproj');
});

test('classifica severidade e categoria', () => {
  assert.deepEqual(classifyDotnet('CS0103', 'error'), { severity: 'blocker', category: 'bug' });
  assert.deepEqual(classifyDotnet('S2259', 'warning'), { severity: 'critical', category: 'bug' });
  assert.deepEqual(classifyDotnet('CA2100', 'warning'), { severity: 'critical', category: 'vulnerability' });
  assert.deepEqual(classifyDotnet('CS8602', 'warning'), { severity: 'major', category: 'bug' });
  assert.deepEqual(classifyDotnet('IDE0051', 'warning'), { severity: 'minor', category: 'code-smell' });
});

test('códigos com letras minúsculas e de analisadores novos', () => {
  const d = parseBuildOutput(`/src/A.cs(3,5): warning AsyncFixer03: Avoid fire-and-forget async-void methods [/src/A.csproj]
/src/A.cs(9,13): warning IDISP001: Dispose created [/src/A.csproj]
/src/A.cs(12,9): warning RS0030: The symbol 'Task<TResult>.Result' is banned in this project: use await [/src/A.csproj]`);
  assert.deepEqual(d.map((x) => x.code), ['AsyncFixer03', 'IDISP001', 'RS0030']);
  assert.deepEqual(classifyDotnet('AsyncFixer03', 'warning'), { severity: 'critical', category: 'bug' });
  assert.deepEqual(classifyDotnet('RS0030', 'warning'), { severity: 'major', category: 'bug' });
});
