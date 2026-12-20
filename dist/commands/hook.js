import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../util.js';
const HOOKS = {
    'pre-commit': {
        marker: '# farol pre-commit',
        body: `eval "$FAROL analyze --staged" || {
  echo ""
  echo "Farol bloqueou o commit. Corrija, marque com farol-ignore, ou pule com: git commit --no-verify"
  exit 1
}`,
        say: 'pre-commit: ESLint e busca de segredos só nos arquivos staged, gate só nas linhas alteradas.',
    },
    'commit-msg': {
        marker: '# farol commit-msg',
        body: `eval "$FAROL check-commit \\"$1\\"" || exit 1`,
        say: 'commit-msg: confere se o commit ou a branch cita o chamado (tickets.mode: warn avisa, block barra).',
    },
};
function script(name) {
    // caminho absoluto do CLI como alternativa, caso "farol" não esteja no PATH do git
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js').split(path.sep).join('/');
    return `#!/bin/sh
${HOOKS[name].marker}
if command -v farol >/dev/null 2>&1; then FAROL="farol"; else FAROL="node \\"${cli}\\""; fi
${HOOKS[name].body}
`;
}
async function hooksDir(root) {
    if (existsSync(path.join(root, '.husky')))
        return path.join(root, '.husky');
    const r = await run('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root });
    return r.code === 0 ? path.resolve(root, r.stdout.trim()) : null;
}
export async function hook(root, action) {
    const dir = await hooksDir(root);
    if (!dir) {
        console.error('Não é um repositório git.');
        return 2;
    }
    if (action !== 'install' && action !== 'uninstall') {
        console.error('Use: farol hook install | farol hook uninstall');
        return 2;
    }
    for (const name of Object.keys(HOOKS)) {
        const target = path.join(dir, name);
        const { marker, say } = HOOKS[name];
        if (action === 'install') {
            if (existsSync(target)) {
                const current = readFileSync(target, 'utf8');
                if (current.includes(marker)) {
                    console.log(`= ${name} já instalado.`);
                    continue;
                }
                // já existe um hook (ex.: husky/lint-staged): acrescenta ao final em vez de sobrescrever
                writeFileSync(target, current.trimEnd() + '\n\n' + script(name).replace('#!/bin/sh\n', ''));
            }
            else
                writeFileSync(target, script(name));
            try {
                chmodSync(target, 0o755);
            }
            catch { /* Windows */ }
            console.log(`✔ ${path.relative(root, target)} — ${say}`);
        }
        else {
            if (!existsSync(target))
                continue;
            const current = readFileSync(target, 'utf8');
            const idx = current.indexOf(marker);
            if (idx < 0)
                continue;
            const before = current.slice(0, idx).trimEnd();
            if (!before || before === '#!/bin/sh')
                rmSync(target);
            else
                writeFileSync(target, before + '\n');
            console.log(`✔ ${name} do Farol removido.`);
        }
    }
    return 0;
}
