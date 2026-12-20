/** Chamados citados em commits, branches e títulos de MR (ex.: ADAM-123, #456). */
// siglas que parecem chamado mas não são
const NOISE = /^(UTF|ISO|SHA|MD|ES|RFC|CVE|CWE|GPL|LGPL|AGPL|HTTP|TLS|SSL|IPV|WIN|ECMA|UTC|GMT|COVID|RS|HS|AES|RSA|PKCS|IEEE)-/;
export function ticketsIn(text, pattern) {
    if (!text)
        return [];
    let re;
    try {
        re = new RegExp(pattern, 'g');
    }
    catch {
        return [];
    }
    const out = new Set();
    for (const m of text.matchAll(re)) {
        const t = m[0];
        if (!NOISE.test(t.toUpperCase()))
            out.add(t.toUpperCase());
    }
    return [...out];
}
/** Nome de branch costuma vir em minúsculas (feat/adam-12): compara também em maiúsculas. */
export function ticketsInBranch(branch, pattern) {
    if (!branch)
        return [];
    return [...new Set([...ticketsIn(branch, pattern), ...ticketsIn(branch.toUpperCase(), pattern)])];
}
/** Commits que não precisam citar chamado. */
export const EXEMPT_COMMIT = /^(Merge |Revert "|fixup! |squash! |amend! |Initial commit)/;
