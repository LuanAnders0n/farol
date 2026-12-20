import { existsSync } from 'node:fs';
import path from 'node:path';
import { dockerfiles, detectStacks, javaBuild, stackLabel } from '../detect.js';
import { FAROL_ROOT, findTool, packageNodeEngine, resolvePackageBin, satisfiesNode } from '../util.js';
import { yarnMajor } from '../collectors/npm-audit.js';
import { loadConfig } from '../config.js';
import { launchBrowser } from '../collectors/smoke.js';
/** Lista as ferramentas que o projeto usa e se estão instaladas, com o comando para instalar o que falta. */
export async function doctor(root) {
    const stacks = detectStacks(root);
    const checks = [];
    const has = (s) => stacks.includes(s);
    const bundled = (pkg, bin) => Boolean(resolvePackageBin(pkg, bin, root) ?? resolvePackageBin(pkg, bin, FAROL_ROOT));
    if (has('node')) {
        checks.push({ tool: 'eslint', what: 'bugs e segurança JS/TS', level: 'essencial', found: bundled('eslint', 'eslint'), install: 'vem com o Farol' });
        checks.push({ tool: 'typescript', what: 'erros de tipo', level: 'essencial', found: bundled('typescript', 'tsc'), install: 'vem com o Farol' });
        checks.push({ tool: 'node_modules', what: 'dependências do projeto instaladas (sem elas o tsc acusa imports)', level: 'recomendado', found: existsSync(path.join(root, 'node_modules')), install: 'pnpm install (ou npm install / yarn install)' });
        if (existsSync(path.join(root, 'yarn.lock'))) {
            checks.push({ tool: 'yarn', what: 'auditoria de dependências (yarn.lock)', level: 'recomendado', found: Boolean(await yarnMajor(root)), install: 'corepack enable (Node 16.10+) ou npm i -g yarn' });
        }
        // ferramentas do Farol que exigem uma versão mínima de Node
        for (const [pkg, what] of [['dependency-cruiser', 'regras de arquitetura'], ['playwright-core', 'smoke test'], ['@secretlint/node', 'busca de segredos']]) {
            const e = packageNodeEngine(pkg, FAROL_ROOT);
            if (e && !satisfiesNode(e.range))
                checks.push({ tool: `node ${process.versions.node}`, what: `${what}: ${pkg} pede Node ${e.range}`, level: 'recomendado', found: false, install: 'use uma versão LTS do Node (22 ou 24)' });
        }
    }
    if (has('dotnet'))
        checks.push({ tool: 'dotnet', what: 'build + analisadores Roslyn', level: 'essencial', found: Boolean(await findTool('dotnet', root)), install: 'https://dotnet.microsoft.com/download' });
    if (has('python')) {
        checks.push({ tool: 'ruff', what: 'bugs e segurança Python', level: 'essencial', found: Boolean(await findTool('ruff', root)), install: 'pip install ruff' });
        checks.push({ tool: 'pyright', what: 'erros de tipo', level: 'recomendado', found: bundled('pyright', 'pyright'), install: 'vem com o Farol' });
        checks.push({ tool: '.venv', what: 'ambiente virtual (o Pyright resolve os imports por ele)', level: 'recomendado', found: ['.venv', 'venv'].some((v) => existsSync(path.join(root, v))), install: 'python -m venv .venv && pip install -r requirements.txt' });
        checks.push({ tool: 'pip-audit', what: 'dependências vulneráveis', level: 'recomendado', found: Boolean(await findTool('pip-audit', root)), install: 'pip install pip-audit' });
    }
    if (has('java')) {
        const kind = javaBuild(root);
        const wrapper = existsSync(path.join(root, kind === 'maven' ? 'mvnw' : 'gradlew'));
        checks.push({ tool: kind === 'maven' ? 'mvn' : 'gradle', what: 'compilação', level: 'essencial', found: wrapper || Boolean(await findTool(kind === 'maven' ? 'mvn' : 'gradle', root, ['-v'])), install: kind === 'maven' ? 'https://maven.apache.org/install.html (ou adicione o mvnw)' : 'https://gradle.org/install (ou adicione o gradlew)' });
        checks.push({ tool: 'pmd', what: 'bugs e más práticas Java', level: 'recomendado', found: Boolean(await findTool('pmd', root)), install: 'https://pmd.github.io → baixe e coloque a pasta bin no PATH' });
        checks.push({ tool: 'osv-scanner', what: 'dependências Maven/Gradle vulneráveis', level: 'recomendado', found: Boolean(await findTool('osv-scanner', root)), install: 'https://google.github.io/osv-scanner/installation/' });
    }
    if (dockerfiles(root).length) {
        checks.push({ tool: 'hadolint', what: 'boas práticas no Dockerfile', level: 'opcional', found: Boolean(await findTool('hadolint', root)), install: 'https://github.com/hadolint/hadolint#install' });
        checks.push({ tool: 'trivy', what: 'configuração insegura e vulnerabilidades da imagem', level: 'opcional', found: Boolean(await findTool('trivy', root, ['version'])), install: 'https://trivy.dev/latest/getting-started/installation/' });
    }
    const smokeUrl = loadConfig(root).smoke.url;
    if (has('node') && smokeUrl) {
        let browser = false;
        try {
            const b = await launchBrowser(true);
            await b.close();
            browser = true;
        }
        catch { /* sem navegador */ }
        checks.push({ tool: 'navegador', what: `smoke test (${smokeUrl})`, level: 'essencial', found: browser, install: 'Chrome ou Edge instalado, FAROL_BROWSER=<caminho>, ou: npx playwright install chromium' });
    }
    checks.push({ tool: 'gitleaks', what: 'segredos (mais regras e histórico; sem ele usa o secretlint)', level: 'opcional', found: Boolean(await findTool('gitleaks', root, ['version'])), install: 'https://github.com/gitleaks/gitleaks#installing' });
    checks.push({ tool: 'semgrep', what: 'regras extras de segurança e regras do time (farol-rules/)', level: 'opcional', found: Boolean(await findTool('semgrep', root)), install: 'pip install semgrep' });
    checks.push({ tool: 'git', what: 'código novo, baseline por diff, pre-commit, ranking por onde começar', level: 'recomendado', found: Boolean(await findTool('git', root)), install: 'https://git-scm.com' });
    console.log(`\n🔦 Farol doctor · ${root}`);
    console.log(`   Detectado: ${stackLabel(root, stacks).join(' + ') || 'nenhuma stack'}\n`);
    for (const c of checks) {
        const mark = c.found ? '✔' : c.level === 'essencial' ? '✘' : '·';
        console.log(`  ${mark} ${c.tool.padEnd(13)} ${c.level.padEnd(12)} ${c.what}${c.found ? '' : `\n      → ${c.install}`}`);
    }
    const missing = checks.filter((c) => !c.found && c.level === 'essencial');
    console.log(missing.length ? `\n  ${missing.length} ferramenta(s) essencial(is) faltando: a análise vai reprovar até instalar.\n` : '\n  Tudo o que é essencial está instalado.\n');
    return missing.length ? 1 : 0;
}
