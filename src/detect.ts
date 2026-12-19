import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Stack } from './types.js';

const SKIP = new Set(['node_modules', 'bin', 'obj', 'dist', 'build', '.git', '.farol', 'coverage', '.next', 'out', '.nuxt', '.angular', '.turbo', 'target', 'venv', '__pycache__', 'site-packages']);

/** Busca rasa (até 3 níveis) por arquivos que batem com o teste. */
export function findFiles(root: string, test: (name: string) => boolean, maxDepth = 3): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIP.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1);
      } else if (test(e.name)) out.push(path.join(dir, e.name));
    }
  };
  walk(root, 0);
  return out.sort();
}

export function detectStacks(root: string): Stack[] {
  const stacks: Stack[] = [];
  if (existsSync(path.join(root, 'package.json'))) stacks.push('node');
  if (findFiles(root, (n) => /\.(sln|slnx|csproj)$/i.test(n)).length) stacks.push('dotnet');
  const has = (f: string) => existsSync(path.join(root, f));
  if (['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile', 'poetry.lock', 'uv.lock'].some(has)
    || findFiles(root, (n) => n.endsWith('.py'), 2).length) stacks.push('python');
  if (javaBuild(root)) stacks.push('java');
  return stacks;
}

/** Ferramenta de build Java do projeto (Maven ou Gradle), se houver. */
export function javaBuild(root: string): 'maven' | 'gradle' | null {
  const has = (f: string) => existsSync(path.join(root, f));
  if (has('pom.xml')) return 'maven';
  if (['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'].some(has)) return 'gradle';
  return null;
}

export function dockerfiles(root: string): string[] {
  return findFiles(root, (n) => /^Dockerfile(\..+)?$|\.dockerfile$/i.test(n), 3);
}

/** Rótulo legível das stacks: "JS/TS: React + Java (Maven)" */
export function stackLabel(root: string, stacks: Stack[]): string[] {
  return stacks.map((s) => {
    if (s === 'node') return `JS/TS: ${detectNodeFlavor(root).framework}`;
    if (s === 'dotnet') return '.NET';
    if (s === 'python') return 'Python';
    return `Java (${javaBuild(root) === 'maven' ? 'Maven' : 'Gradle'})`;
  });
}

/** Identifica o framework pelo package.json, só para exibir e ajustar a config do ESLint. */
export function detectNodeFlavor(root: string): { framework: string; runtime: 'node' | 'browser' | 'both' } {
  let deps: Record<string, string> = {};
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    deps = { ...pkg.dependencies, ...pkg.devDependencies };
  } catch { /* package.json inválido: segue genérico */ }
  const has = (d: string) => d in deps;
  if (has('@nestjs/core')) return { framework: 'NestJS', runtime: 'node' };
  if (has('next')) return { framework: 'Next.js', runtime: 'both' };
  if (has('nuxt')) return { framework: 'Nuxt', runtime: 'both' };
  if (has('@angular/core')) return { framework: 'Angular', runtime: 'browser' };
  if (has('react')) return { framework: 'React', runtime: 'browser' };
  if (has('vue')) return { framework: 'Vue', runtime: 'browser' };
  if (has('svelte')) return { framework: 'Svelte', runtime: 'browser' };
  if (has('express') || has('fastify') || has('koa') || has('@hapi/hapi')) return { framework: 'Node API', runtime: 'node' };
  if (has('vite')) return { framework: 'Vite', runtime: 'browser' };
  return { framework: 'JS/TS', runtime: 'both' };
}

/** Escolhe o alvo do dotnet build: .sln/.slnx na raiz > único .sln > único .csproj. */
export function findDotnetTarget(root: string, configured?: string): { target?: string; error?: string } {
  if (configured) return { target: path.resolve(root, configured) };
  const slns = findFiles(root, (n) => /\.slnx?$/i.test(n));
  const atRoot = slns.filter((s) => path.dirname(s) === root);
  if (atRoot.length === 1) return { target: atRoot[0] };
  if (slns.length === 1) return { target: slns[0] };
  if (slns.length > 1) return { error: `Várias soluções encontradas (${slns.map((s) => path.relative(root, s)).join(', ')}). Defina "dotnetSolution" no farol.config.json.` };
  const projs = findFiles(root, (n) => /\.csproj$/i.test(n));
  if (projs.length === 1) return { target: projs[0] };
  return { error: 'Vários .csproj sem uma .sln. Defina "dotnetSolution" no farol.config.json.' };
}
