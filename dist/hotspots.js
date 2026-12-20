import { existsSync } from 'node:fs';
import path from 'node:path';
import { matchesAny } from './glob.js';
import { ticketsIn, ticketsInBranch } from './tickets.js';
import { run } from './util.js';
const CODE = /\.(c|m)?(j|t)sx?$|\.(vue|svelte|cs|cshtml|razor|py|java|kt|go|rb|php|scss|css|html)$/i;
const SEV_WEIGHT = { blocker: 10, critical: 5, major: 2, minor: 0.5, info: 0 };
const HALF_LIFE_DAYS = 180;
const SEP = '\x1e', FIELD = '\x1f', END = '\x1d';
/** Nome da branch de origem numa mensagem de merge (GitLab, GitHub, Azure DevOps, Bitbucket). */
export function branchFromMerge(subject) {
    return /^Merge branch '([^']+)'/.exec(subject)?.[1]
        ?? /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject)?.[1]
        ?? /^Merged PR \d+: (.+)/.exec(subject)?.[1]
        ?? /^Merged in (\S+)/.exec(subject)?.[1];
}
/** "src/{old => new}/a.ts" e "old.ts => new.ts" viram o caminho novo; devolve [novo, antigo?] */
export function parseNumstatPath(p) {
    const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(p);
    if (brace) {
        const [, pre, a, b, post] = brace;
        const clean = (s) => s.replace(/\/\//g, '/').replace(/^\//, '');
        return [clean(pre + b + post), clean(pre + a + post)];
    }
    const arrow = /^(.*) => (.*)$/.exec(p);
    return arrow ? [arrow[2], arrow[1]] : [p];
}
/** Lê a saída de "git log --numstat" com o formato do Farol. */
export function parseLog(text) {
    const events = [];
    const renames = new Map();
    for (const chunk of text.split(SEP)) {
        if (!chunk.trim())
            continue;
        const endIdx = chunk.indexOf(END);
        if (endIdx < 0)
            continue;
        const [hash, author, time, subject, body] = chunk.slice(0, endIdx).split(FIELD);
        const files = [];
        for (const line of chunk.slice(endIdx + 1).split(/\r?\n/)) {
            const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
            if (!m)
                continue;
            const [now, before] = parseNumstatPath(m[3]);
            files.push(now);
            // log vem do mais novo para o mais antigo: o nome antigo aponta para o atual
            if (before && !renames.has(before))
                renames.set(before, now);
        }
        const subj = subject ?? '';
        events.push({ hash: hash ?? '', author: author ?? '', time: Number(time) * 1000, subject: subj, body: body ?? '', branch: branchFromMerge(subj), files });
    }
    return { events, renames };
}
function resolveRename(file, renames) {
    let cur = file;
    for (let i = 0; i < 20 && renames.has(cur); i++)
        cur = renames.get(cur);
    return cur;
}
/** Calcula o ranking (função pura, testável sem git). */
export function rankHotspots(input, findings, cfg, opts = {}) {
    const now = opts.now ?? Date.now();
    let fixRe;
    try {
        fixRe = new RegExp(cfg.hotspots.fixPattern, 'i');
    }
    catch {
        fixRe = /fix|bug/i;
    }
    const pattern = cfg.tickets.pattern;
    const acc = new Map();
    let recent = 0, recentWithTicket = 0;
    for (const e of input.events) {
        const text = `${e.subject}\n${e.body}`;
        const tickets = [...new Set([...ticketsIn(text, pattern), ...ticketsInBranch(e.branch, pattern)])];
        const isFix = fixRe.test(e.branch ?? '') || fixRe.test(e.subject) || (e.branch !== undefined && fixRe.test(e.body.split('\n')[0] ?? ''));
        const ageDays = Math.max(0, (now - e.time) / 86_400_000);
        if (ageDays <= 90) {
            recent++;
            if (tickets.length)
                recentWithTicket++;
        }
        // mudança recente pesa mais: meia-vida de 6 meses
        const w = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
        for (const raw of new Set(e.files.map((f) => resolveRename(f, input.renames)))) {
            if (!CODE.test(raw) || matchesAny(raw, cfg.ignore))
                continue;
            const a = acc.get(raw) ?? { changes: 0, fixes: 0, rawChanges: 0, rawFixes: 0, tickets: new Set(), bugTickets: new Set(), last: 0 };
            a.changes += w;
            a.rawChanges++;
            if (isFix) {
                a.fixes += w;
                a.rawFixes++;
                tickets.forEach((t) => a.bugTickets.add(t));
            }
            tickets.forEach((t) => a.tickets.add(t));
            a.last = Math.max(a.last, e.time);
            acc.set(raw, a);
        }
    }
    const byFile = new Map();
    for (const f of findings) {
        const list = byFile.get(f.file) ?? [];
        list.push(f);
        byFile.set(f.file, list);
    }
    const weightOf = (file) => (byFile.get(file) ?? []).reduce((s, f) => s + SEV_WEIGHT[f.severity], 0);
    const exists = opts.exists ?? (() => true);
    const files = [...acc.keys()].filter(exists);
    const max = (fn) => Math.max(1e-9, ...files.map(fn));
    const maxC = max((f) => acc.get(f).changes), maxF = max((f) => acc.get(f).fixes), maxW = max(weightOf);
    const ranked = files.map((file) => {
        const a = acc.get(file);
        const w = weightOf(file);
        // histórico (mudanças e, principalmente, correções) × problemas encontrados.
        // Sem achados ainda pontua um pouco: arquivo que quebra muito merece atenção mesmo sem alerta.
        const history = 0.4 * (a.changes / maxC) + 0.6 * (a.fixes / maxF);
        const score = Math.round(history * (0.15 + 0.85 * (w / maxW)) * 1000) / 10;
        const sev = {};
        for (const f of byFile.get(file) ?? [])
            sev[f.severity] = (sev[f.severity] ?? 0) + 1;
        const reasons = [`mudou em ${a.rawChanges} entrega(s)`];
        if (a.rawFixes)
            reasons.push(`${a.rawFixes} correção(ões)${a.bugTickets.size ? ` (${[...a.bugTickets].slice(0, 3).join(', ')}${a.bugTickets.size > 3 ? ` +${a.bugTickets.size - 3}` : ''})` : ''}`);
        const high = (sev.blocker ?? 0) + (sev.critical ?? 0) + (sev.major ?? 0);
        const total = Object.values(sev).reduce((s, n) => s + n, 0);
        if (total)
            reasons.push(`${total} achado(s)${high ? `, ${high} alto(s) ou pior` : ''}`);
        const authors = input.authorsByFile.get(file)?.size ?? 0;
        if (authors)
            reasons.push(`${authors} pessoa(s)`);
        return {
            file, score, changes: a.rawChanges, fixes: a.rawFixes, tickets: [...a.tickets], bugTickets: [...a.bugTickets],
            authors, lastChange: new Date(a.last).toISOString(), findings: sev, reasons,
        };
    }).filter((h) => h.score > 0).sort((x, y) => y.score - x.score || y.fixes - x.fixes);
    return {
        months: cfg.hotspots.months, events: input.events.length,
        ticketAdoption: recent ? Math.round((recentWithTicket / recent) * 1000) / 10 : null, recentEvents: recent,
        hotspots: ranked.slice(0, cfg.hotspots.top),
    };
}
async function git(root, args) {
    return run('git', args, { cwd: root, timeoutMs: 120_000 });
}
/** Lê o histórico e monta o ranking. */
export async function computeHotspots(root, findings, cfg) {
    const inside = await git(root, ['rev-parse', '--is-inside-work-tree']);
    if (inside.code !== 0)
        return null;
    const warnings = [];
    const shallow = (await git(root, ['rev-parse', '--is-shallow-repository'])).stdout.trim() === 'true';
    if (shallow)
        warnings.push('Clone raso (GIT_DEPTH): o histórico está incompleto e o ranking fica impreciso. No CI, use GIT_DEPTH: 0 no job do Farol ou rode o ranking localmente.');
    const since = `--since=${cfg.hotspots.months} months ago`;
    const fmt = `--format=${SEP}%H${FIELD}%ae${FIELD}%at${FIELD}%s${FIELD}%b${END}`;
    // primeira linha (first-parent): cada MR mesclado conta uma vez, com o nome da branch e o título do MR;
    // -m mostra os arquivos do merge em relação à branch principal
    const [log, authors] = await Promise.all([
        git(root, ['log', since, '--first-parent', '-m', '--numstat', '--relative', '--no-color', fmt]),
        git(root, ['log', since, '--no-merges', '--name-only', '--relative', '--no-color', `--format=${SEP}%ae`]),
    ]);
    if (log.code !== 0) {
        warnings.push(`git log falhou: ${log.stderr.trim().split('\n')[0]}`);
        return { generatedAt: new Date().toISOString(), months: cfg.hotspots.months, events: 0, ticketAdoption: null, recentEvents: 0, shallow, hotspots: [], warnings };
    }
    const { events, renames } = parseLog(log.stdout);
    const authorsByFile = new Map();
    for (const chunk of authors.stdout.split(SEP)) {
        const [who, ...files] = chunk.split(/\r?\n/).filter(Boolean);
        if (!who)
            continue;
        for (const f of files) {
            const file = resolveRename(f, renames);
            const set = authorsByFile.get(file) ?? new Set();
            set.add(who.toLowerCase());
            authorsByFile.set(file, set);
        }
    }
    const ranked = rankHotspots({ events, renames, authorsByFile }, findings, cfg, { exists: (f) => existsSync(path.join(root, f)) });
    if (!events.length)
        warnings.push(`Nenhum commit nos últimos ${cfg.hotspots.months} meses.`);
    return { generatedAt: new Date().toISOString(), shallow, warnings, ...ranked };
}
