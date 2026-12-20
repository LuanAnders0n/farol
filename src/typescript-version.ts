import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { FAROL_ROOT } from './util.js';

/**
 * Qual TypeScript o typescript-eslint deve usar para analisar tipos.
 *
 * Usar sempre o do Farol gera falso positivo quando o projeto está em outra versão: um TS mais antigo
 * não conhece as libs novas (ex.: "es2025"), todo tipo vira "não resolvido" e as regras de tipo
 * acusam código correto. Por isso:
 *  - o projeto tem um TS que o typescript-eslint suporta → usa o do projeto;
 *  - o projeto está no TS 7 (sem a API JS clássica que o typescript-eslint usa) → usa o TS 6.0 do Farol,
 *    que é a versão "ponte" do 7: mesmos padrões e mesmas libs;
 *  - sem TS no projeto → usa o do Farol.
 */
export interface TsChoice {
  /** Pasta para o typescript-eslint resolver "typescript" (a raiz do projeto); vazio = o do Farol */
  dir?: string;
  version: string;
  projectVersion?: string;
  source: 'projeto' | 'farol';
  note?: string;
}

const readVersion = (file: string): string | undefined => {
  try { return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version; } catch { return undefined; }
};

/** Compara só major.minor.patch (ignora "-beta", "-dev..."). */
export function semverInRange(version: string, range: string): boolean {
  const v = version.split('-')[0]!.split('.').map(Number);
  const cmp = (w: number[]) => { for (let i = 0; i < 3; i++) { const d = (v[i] ?? 0) - (w[i] ?? 0); if (d) return d; } return 0; };
  return range.split('||').some((alt) => alt.trim().split(/\s+/).every((part) => {
    const m = /^(>=|<=|>|<|=)?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(part);
    if (!m) return true;
    const c = cmp([Number(m[2]), Number(m[3] ?? 0), Number(m[4] ?? 0)]);
    return m[1] === '>=' ? c >= 0 : m[1] === '>' ? c > 0 : m[1] === '<=' ? c <= 0 : m[1] === '<' ? c < 0 : c === 0;
  }));
}

/** Faixa de TypeScript clássico que o typescript-eslint instalado aceita (peerDependencies dele). */
export function supportedTsRange(): string {
  try {
    const file = createRequire(path.join(FAROL_ROOT, 'package.json')).resolve('@typescript-eslint/typescript-estree/package.json');
    return (JSON.parse(readFileSync(file, 'utf8')) as { peerDependencies?: Record<string, string> }).peerDependencies?.typescript ?? '>=4.8.4 <6.1.0';
  } catch { return '>=4.8.4 <6.1.0'; }
}

/**
 * TypeScript instalado no projeto: node_modules da raiz ou de uma pasta acima (monorepo).
 * Não usa a resolução do Node, que também acharia um TypeScript global (NODE_PATH) que o projeto não usa.
 */
export function projectTsVersion(root: string): string | undefined {
  let dir = path.resolve(root);
  for (;;) {
    const file = path.join(dir, 'node_modules', 'typescript', 'package.json');
    if (existsSync(file)) return readVersion(file);
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** Pasta cujo node_modules tem o TypeScript do projeto (para o gancho de resolução). */
function projectTsDir(root: string): string {
  let dir = path.resolve(root);
  while (!existsSync(path.join(dir, 'node_modules', 'typescript', 'package.json')) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

export function chooseTypescript(root: string): TsChoice {
  const farol = readVersion(path.join(FAROL_ROOT, 'node_modules', 'typescript', 'package.json'))
    ?? readVersion(createRequire(path.join(FAROL_ROOT, 'package.json')).resolve('typescript/package.json')) ?? '?';
  const project = projectTsVersion(root);
  if (!project) {
    // declarou TypeScript no package.json mas não instalou: avisa, senão o falso positivo parece culpa do código
    let declared: string | undefined;
    try {
      const pj = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      declared = pj.devDependencies?.typescript ?? pj.dependencies?.typescript;
    } catch { /* sem package.json */ }
    return declared
      ? { version: farol, source: 'farol', note: `O package.json pede TypeScript ${declared}, mas ele não está instalado (rode npm ci / pnpm install antes do Farol). Os tipos foram analisados com o TypeScript ${farol} do Farol e podem aparecer falsos positivos nas regras de tipo.` }
      : { version: farol, source: 'farol' };
  }
  const range = supportedTsRange();
  if (semverInRange(project, range)) return { dir: projectTsDir(root), version: project, projectVersion: project, source: 'projeto' };
  const major = Number(project.split('.')[0]);
  const note = major >= 7
    ? `O projeto usa TypeScript ${project}. O typescript-eslint ainda não lê o 7 direto, então os tipos foram analisados com o TypeScript ${farol} do Farol, a versão "ponte" do 7 (mesmos padrões de config e mesmas libs). O tsc do projeto continua checando tudo com o ${project}.`
    : `O projeto usa TypeScript ${project}, fora da faixa que o typescript-eslint aceita (${range}). Os tipos foram analisados com o TypeScript ${farol} do Farol: pode haver diferença nas regras que dependem de tipo.`;
  return { version: farol, projectVersion: project, source: 'farol', note };
}
