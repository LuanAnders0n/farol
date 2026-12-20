import { readFileSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { EXEMPT_COMMIT, ticketsIn, ticketsInBranch } from '../tickets.js';
import { run } from '../util.js';
const example = (pattern) => (pattern.includes('A-Z') ? 'ex.: "ADAM-123 corrige fechamento do modal" ou branch fix/ADAM-123' : `padrão: ${pattern}`);
async function currentBranch(root) {
    const r = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root });
    const b = r.stdout.trim();
    return r.code === 0 && b !== 'HEAD' ? b : undefined;
}
/** Hook commit-msg: o commit (ou a branch) precisa citar o chamado. */
export async function checkCommit(root, msgFile) {
    const { tickets } = loadConfig(root);
    if (tickets.mode === 'off')
        return 0;
    let msg = '';
    try {
        msg = readFileSync(msgFile, 'utf8');
    }
    catch {
        return 0;
    }
    // ignora as linhas de comentário que o git coloca no editor
    msg = msg.split(/\r?\n/).filter((l) => !l.startsWith('#')).join('\n').trim();
    if (!msg || EXEMPT_COMMIT.test(msg))
        return 0;
    if (ticketsIn(msg, tickets.pattern).length || ticketsInBranch(await currentBranch(root), tickets.pattern).length)
        return 0;
    const block = tickets.mode === 'block';
    console.log(`${block ? '✘' : '!'} Farol: o commit não cita o chamado (${example(tickets.pattern)}).`);
    console.log(block ? '  Commit bloqueado. Para pular uma vez: git commit --no-verify' : '  Citar o chamado deixa o ranking "por onde começar" mais preciso.');
    return block ? 1 : 0;
}
/** CI: o MR precisa citar o chamado no título, na branch ou em algum commit. */
export async function checkCommits(root, since) {
    const { tickets } = loadConfig(root);
    if (tickets.mode === 'off') {
        console.log('Verificação de chamado desligada (tickets.mode = "off").');
        return 0;
    }
    const branch = process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME ?? process.env.CI_COMMIT_REF_NAME ?? await currentBranch(root);
    const title = process.env.CI_MERGE_REQUEST_TITLE;
    const base = since ?? process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
    const found = [...ticketsInBranch(branch, tickets.pattern), ...ticketsIn(title, tickets.pattern)];
    const missing = [];
    if (base) {
        const r = await run('git', ['log', '--no-merges', '--format=%h %s', `${base}..HEAD`], { cwd: root });
        for (const line of r.stdout.split(/\r?\n/).filter(Boolean)) {
            const subject = line.slice(line.indexOf(' ') + 1);
            if (EXEMPT_COMMIT.test(subject))
                continue;
            const t = ticketsIn(subject, tickets.pattern);
            if (t.length)
                found.push(...t);
            else
                missing.push(line);
        }
    }
    if (found.length) {
        console.log(`✔ Chamado citado: ${[...new Set(found)].join(', ')}`);
        return 0;
    }
    const block = tickets.mode === 'block';
    console.log(`${block ? '✘' : '!'} Nenhum chamado citado no título do MR, na branch (${branch ?? '?'}) nem nos commits.`);
    console.log(`  Cite o chamado (${example(tickets.pattern)}).`);
    if (missing.length)
        console.log(`  Commits sem chamado:\n${missing.slice(0, 15).map((m) => `    ${m}`).join('\n')}`);
    return block ? 1 : 0;
}
