import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../util.js';
const MARKER = '# farol pre-commit';
function script() {
    // caminho absoluto do CLI como alternativa, caso "farol" não esteja no PATH do git
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli.js').split(path.sep).join('/');
    return `#!/bin/sh
${MARKER}
if command -v farol >/dev/null 2>&1; then FAROL="farol"; else FAROL="node \\"${cli}\\""; fi
eval "$FAROL analyze --staged" || {
  echo ""
  echo "Farol bloqueou o commit. Corrija, marque com farol-ignore, ou pule com: git commit --no-verify"
  exit 1
}
`;
}
async function hooksDir(root) {
    const r = await run('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root });
    return r.code === 0 ? path.resolve(root, r.stdout.trim()) : null;
}
export async function hook(root, action) {
    const husky = path.join(root, '.husky');
    const target = existsSync(husky) ? path.join(husky, 'pre-commit') : (await hooksDir(root)) && path.join((await hooksDir(root)), 'pre-commit');
    if (!target) {
        console.error('Não é um repositório git.');
        return 2;
    }
    if (action === 'install') {
        if (existsSync(target)) {
            const current = readFileSync(target, 'utf8');
            if (current.includes(MARKER)) {
                console.log('Hook já instalado.');
                return 0;
            }
            // já existe um hook (ex.: husky/lint-staged): acrescenta ao final em vez de sobrescrever
            writeFileSync(target, current.trimEnd() + '\n\n' + script().replace('#!/bin/sh\n', ''));
        }
        else
            writeFileSync(target, script());
        try {
            chmodSync(target, 0o755);
        }
        catch { /* Windows */ }
        console.log(`✔ Hook pre-commit instalado em ${path.relative(root, target)}`);
        console.log('  A cada commit: ESLint e busca de segredos só nos arquivos staged, gate só nas linhas alteradas.');
        return 0;
    }
    if (action === 'uninstall') {
        if (!existsSync(target)) {
            console.log('Nenhum hook instalado.');
            return 0;
        }
        const current = readFileSync(target, 'utf8');
        const idx = current.indexOf(MARKER);
        if (idx < 0) {
            console.log('O hook existente não é do Farol; nada removido.');
            return 0;
        }
        const before = current.slice(0, idx).trimEnd();
        if (!before || before === '#!/bin/sh')
            rmSync(target);
        else
            writeFileSync(target, before + '\n');
        console.log('✔ Hook do Farol removido.');
        return 0;
    }
    console.error('Use: farol hook install | farol hook uninstall');
    return 2;
}
