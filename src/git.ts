import path from 'node:path';
import type { ChangedLines } from './types.js';
import { run } from './util.js';

async function git(root: string, args: string[]) {
  return run('git', args, { cwd: root, timeoutMs: 60_000 });
}

export async function gitTopLevel(root: string): Promise<string | null> {
  const r = await git(root, ['rev-parse', '--show-toplevel']);
  return r.code === 0 ? path.resolve(r.stdout.trim()) : null;
}

export async function gitInfo(root: string): Promise<{ commit?: string; branch?: string }> {
  const [c, b] = await Promise.all([git(root, ['rev-parse', '--short', 'HEAD']), git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])]);
  return {
    commit: c.code === 0 ? c.stdout.trim() : undefined,
    branch: process.env.CI_COMMIT_REF_NAME ?? (b.code === 0 ? b.stdout.trim() : undefined),
  };
}

/** Converte a saída de "git diff -U0" em linhas adicionadas/alteradas por arquivo. */
export function parseUnifiedDiff(diff: string, toRepoRelative: (p: string) => string | null): ChangedLines {
  const changed: ChangedLines = new Map();
  let current: Set<number> | null = null;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      if (p === '/dev/null') { current = null; continue; }
      const rel = toRepoRelative(p.replace(/^b\//, '').replace(/^"|"$/g, ''));
      if (!rel) { current = null; continue; }
      current = changed.get(rel) ?? new Set();
      changed.set(rel, current);
    } else if (line.startsWith('@@') && current) {
      const m = /\+(\d+)(?:,(\d+))?/.exec(line);
      if (!m) continue;
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      for (let i = 0; i < count; i++) current.add(start + i);
    }
  }
  return changed;
}

/**
 * Linhas alteradas em relação a uma referência.
 *  - ref = 'staged': o que está no índice (pre-commit)
 *  - ref = branch/sha: desde o merge-base com HEAD, incluindo o que ainda não foi commitado
 */
export async function changedLines(root: string, ref: string): Promise<{ changed?: ChangedLines; error?: string }> {
  const top = await gitTopLevel(root);
  if (!top) return { error: 'não é um repositório git' };
  let args: string[];
  if (ref === 'staged') args = ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--relative'];
  else {
    const mb = await git(root, ['merge-base', ref, 'HEAD']);
    if (mb.code !== 0) return { error: `referência "${ref}" não encontrada (no CI, aumente GIT_DEPTH ou faça git fetch)` };
    args = ['diff', mb.stdout.trim(), '-U0', '--no-color', '--no-ext-diff', '--relative'];
  }
  const r = await git(root, args);
  if (r.code !== 0) return { error: r.stderr.trim().split('\n')[0] };
  // --relative: caminhos já relativos à pasta analisada; arquivos fora dela são omitidos
  return { changed: parseUnifiedDiff(r.stdout, (p) => p.split(path.sep).join('/')) };
}

export async function stagedFiles(root: string): Promise<string[]> {
  const r = await git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '--relative']);
  if (r.code !== 0) return [];
  return r.stdout.split(/\r?\n/).filter(Boolean).map((f) => path.resolve(root, f));
}

/** Branch principal do repositório (origin/HEAD, ou main/master/develop que existir). */
export async function defaultBranch(root: string): Promise<string | null> {
  const head = await git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head.code === 0 && head.stdout.trim()) return head.stdout.trim();
  for (const b of ['origin/main', 'origin/master', 'origin/develop', 'main', 'master', 'develop']) {
    if ((await git(root, ['rev-parse', '--verify', '--quiet', b])).code === 0) return b;
  }
  return null;
}

/**
 * Referência de "código novo" quando não há baseline nem --since (newCodeOnly):
 *  1. CI em push: o commit anterior ao push (CI_COMMIT_BEFORE_SHA)
 *  2. numa branch de feature: o ponto onde ela saiu da principal
 *  3. na própria principal: só o que ainda não foi commitado
 */
export async function autoNewCodeRef(root: string): Promise<{ ref: string; label: string } | null> {
  const before = process.env.CI_COMMIT_BEFORE_SHA;
  if (before && !/^0+$/.test(before)) return { ref: before, label: `push anterior (${before.slice(0, 8)})` };
  const main = await defaultBranch(root);
  if (main) {
    const [mb, head] = await Promise.all([git(root, ['merge-base', main, 'HEAD']), git(root, ['rev-parse', 'HEAD'])]);
    if (mb.code === 0 && head.code === 0 && mb.stdout.trim() !== head.stdout.trim()) return { ref: main, label: main };
  }
  if ((await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0) return { ref: 'HEAD', label: 'último commit (só o que não foi commitado)' };
  return null;
}
