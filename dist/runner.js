/**
 * Roda os coletores com até `limit` ao mesmo tempo, respeitando dependências (`after`).
 * Mostra o progresso: no terminal, uma linha viva com o que está rodando; fora dele, uma linha por coletor concluído.
 * Os resultados voltam na ordem dos jobs (relatórios estáveis entre execuções).
 */
export async function runJobs(jobs, limit, quiet) {
    const tty = Boolean(process.stdout.isTTY) && !quiet;
    const results = new Map();
    const running = new Map();
    const pending = [...jobs];
    const t00 = Date.now();
    const clearLine = () => { if (tty)
        process.stdout.write('\r\x1b[2K'); };
    const drawStatus = () => {
        if (!tty || !running.size)
            return;
        const parts = [...running].map(([n, t]) => `${n} ${Math.round((Date.now() - t) / 1000)}s`);
        clearLine();
        process.stdout.write(`  ⏳ rodando: ${parts.join(' · ')}`);
    };
    const ticker = tty ? setInterval(drawStatus, 1000) : null;
    await new Promise((resolveAll) => {
        const startNext = () => {
            if (!pending.length && !running.size) {
                resolveAll();
                return;
            }
            while (running.size < limit) {
                const i = pending.findIndex((j) => !j.after || results.has(j.after) || !jobs.some((x) => x.name === j.after));
                if (i < 0)
                    break;
                const job = pending.splice(i, 1)[0];
                const t0 = Date.now();
                running.set(job.name, t0);
                drawStatus();
                job.run()
                    .catch((err) => ({ tool: job.name, findings: [], warnings: [`erro interno: ${err.message}`] }))
                    .then((r) => {
                    running.delete(job.name);
                    results.set(job.name, r);
                    if (!quiet) {
                        clearLine();
                        const secs = ((Date.now() - t0) / 1000).toFixed(1);
                        console.log(`  ${r.failed ? '✘' : '✔'} ${job.name.padEnd(14)} ${String(r.findings.length).padStart(5)} achado(s) em ${secs}s`);
                    }
                    drawStatus();
                    startNext();
                });
            }
        };
        startNext();
    });
    if (ticker)
        clearInterval(ticker);
    clearLine();
    if (!quiet)
        console.log(`  Tempo total: ${((Date.now() - t00) / 1000).toFixed(1)}s`);
    return jobs.map((j) => results.get(j.name));
}
