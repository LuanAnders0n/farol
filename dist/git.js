import path from 'node:path';
import { run } from './util.js';
async function git(root, args) {
    return run('git', args, { cwd: root, timeoutMs: 60_000 });
}
export async function gitTopLevel(root) {
    const r = await git(root, ['rev-parse', '--show-toplevel']);
    return r.code === 0 ? path.resolve(r.stdout.trim()) : null;
}
export async function gitInfo(root) {
    const [c, b] = await Promise.all([git(root, ['rev-parse', '--short', 'HEAD']), git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])]);
    return {
        commit: c.code === 0 ? c.stdout.trim() : undefined,
        branch: process.env.CI_COMMIT_REF_NAME ?? (b.code === 0 ? b.stdout.trim() : undefined),
    };
}
/** Converte a saída de "git diff -U0" em linhas adicionadas/alteradas por arquivo. */
export function parseUnifiedDiff(diff, toRepoRelative) {
    const changed = new Map();
    let current = null;
    for (const line of diff.split(/\r?\n/)) {
        if (line.startsWith('+++ ')) {
            const p = line.slice(4).trim();
            if (p === '/dev/null') {
                current = null;
                continue;
            }
            const rel = toRepoRelative(p.replace(/^b\//, '').replace(/^"|"$/g, ''));
            if (!rel) {
                current = null;
                continue;
            }
            current = changed.get(rel) ?? new Set();
            changed.set(rel, current);
        }
        else if (line.startsWith('@@') && current) {
            const m = /\+(\d+)(?:,(\d+))?/.exec(line);
            if (!m)
                continue;
            const start = Number(m[1]);
            const count = m[2] === undefined ? 1 : Number(m[2]);
            for (let i = 0; i < count; i++)
                current.add(start + i);
        }
    }
    return changed;
}
/**
 * Linhas alteradas em relação a uma referência.
 *  - ref = 'staged': o que está no índice (pre-commit)
 *  - ref = branch/sha: desde o merge-base com HEAD, incluindo o que ainda não foi commitado
 */
export async function changedLines(root, ref) {
    const top = await gitTopLevel(root);
    if (!top)
        return { error: 'não é um repositório git' };
    let args;
    if (ref === 'staged')
        args = ['diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--relative'];
    else {
        const mb = await git(root, ['merge-base', ref, 'HEAD']);
        if (mb.code !== 0)
            return { error: `referência "${ref}" não encontrada (no CI, aumente GIT_DEPTH ou faça git fetch)` };
        args = ['diff', mb.stdout.trim(), '-U0', '--no-color', '--no-ext-diff', '--relative'];
    }
    const r = await git(root, args);
    if (r.code !== 0)
        return { error: r.stderr.trim().split('\n')[0] };
    // --relative: caminhos já relativos à pasta analisada; arquivos fora dela são omitidos
    return { changed: parseUnifiedDiff(r.stdout, (p) => p.split(path.sep).join('/')) };
}
export async function stagedFiles(root) {
    const r = await git(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '--relative']);
    if (r.code !== 0)
        return [];
    return r.stdout.split(/\r?\n/).filter(Boolean).map((f) => path.resolve(root, f));
}
