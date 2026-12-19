import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const FAROL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Executa um comando sem shell (exceto .cmd no Windows), sem nunca lançar exceção. */
export function run(cmd, args, opts) {
    return new Promise((resolve) => {
        // no Windows estes vêm como .cmd/.bat e precisam do shell para rodar
        const isWinScript = process.platform === 'win32' && /^(npm|pnpm|yarn|npx|mvn|gradle|pmd)$|(mvnw|gradlew)(\.cmd|\.bat)?$/i.test(path.basename(cmd));
        const winCmd = /^(npm|pnpm|yarn|npx|mvn)$/.test(cmd) ? `${cmd}.cmd` : cmd;
        const child = spawn(isWinScript ? winCmd : cmd, args, {
            cwd: opts.cwd,
            shell: isWinScript,
            env: { ...process.env, ...opts.env },
        });
        let stdout = '';
        let stderr = '';
        // timeout próprio (o "timeout" do spawn deixa um timer preso quando o comando não existe)
        const timer = setTimeout(() => { stderr += '\n[farol] tempo limite excedido'; child.kill(); }, opts.timeoutMs ?? 15 * 60_000);
        timer.unref();
        child.stdout.on('data', (d) => (stdout += d));
        child.stderr.on('data', (d) => (stderr += d));
        child.on('error', (err) => {
            clearTimeout(timer);
            resolve({ code: -1, stdout, stderr: stderr + err.message, notFound: err.code === 'ENOENT' });
        });
        child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr, notFound: false }); });
    });
}
/** Acha o script JS do binário de um pacote subindo a árvore de node_modules a partir de `from`. */
export function resolvePackageBin(pkg, binName, from) {
    let dir = path.resolve(from);
    while (true) {
        const pkgJson = path.join(dir, 'node_modules', pkg, 'package.json');
        if (existsSync(pkgJson)) {
            const meta = JSON.parse(readFileSync(pkgJson, 'utf8'));
            const rel = typeof meta.bin === 'string' ? meta.bin : meta.bin?.[binName];
            if (rel)
                return path.join(path.dirname(pkgJson), rel);
        }
        const parent = path.dirname(dir);
        if (parent === dir)
            return null;
        dir = parent;
    }
}
/** Roda um binário Node com o mesmo executável do Farol (funciona igual em Linux, Mac e Windows). */
export function runNodeBin(binPath, args, cwd, timeoutMs) {
    return run(process.execPath, [binPath, ...args], { cwd, timeoutMs });
}
export function toRepoPath(root, file) {
    const abs = path.isAbsolute(file) ? file : path.resolve(root, file);
    return path.relative(root, abs).split(path.sep).join('/');
}
export function fingerprint(...parts) {
    return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
}
export function makeFinding(f, overrides) {
    const severity = overrides[f.ruleId] ?? f.severity;
    // dependência/cobertura: a mensagem muda (nova CVE, outras linhas), mas é a "mesma" issue
    const stableMsg = f.category === 'dependency' || f.category === 'coverage' || f.category === 'license' ? '' : f.message;
    return { ...f, severity, fingerprint: fingerprint(f.tool, f.ruleId, f.file, stableMsg) };
}
export function readJson(file) {
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    }
    catch {
        return null;
    }
}
/** Extrai o primeiro objeto JSON de uma saída que pode ter lixo antes (avisos do npm, etc). */
export function parseJsonLoose(text) {
    const start = text.indexOf('{');
    if (start < 0)
        return null;
    try {
        return JSON.parse(text.slice(start));
    }
    catch {
        return null;
    }
}
export const categoryLabel = {
    bug: 'Bug', vulnerability: 'Vulnerabilidade', 'code-smell': 'Code smell',
    duplication: 'Duplicação', dependency: 'Dependência', coverage: 'Cobertura', license: 'Licença',
};
/** Acha um executável: no ambiente virtual do projeto (.venv/venv) ou no PATH. Devolve null se não existir. */
export async function findTool(name, root, versionArgs = ['--version']) {
    const win = process.platform === 'win32';
    const local = ['.venv', 'venv'].flatMap((v) => win
        ? [path.join(root, v, 'Scripts', `${name}.exe`)]
        : [path.join(root, v, 'bin', name)]);
    for (const p of local)
        if (existsSync(p))
            return p;
    const r = await run(name, versionArgs, { cwd: root, timeoutMs: 30_000 });
    return r.notFound || (r.code !== 0 && !r.stdout && !r.stderr) ? null : name;
}
/** Pasta de cache entre execuções (ESLint, tsc, Ruff, PMD). Fica em .farol/cache. */
export function cacheDir(root, ...sub) {
    const dir = path.join(root, '.farol', 'cache', ...sub);
    mkdirSync(dir, { recursive: true });
    return dir;
}
