import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE } from './config.js';
import { detectNodeFlavor, detectStacks } from './detect.js';
import { FAROL_ROOT } from './util.js';
export function init(root) {
    const say = (s) => console.log(s);
    const stacks = detectStacks(root);
    const label = stacks.map((s) => (s === 'node' ? `JS/TS (${detectNodeFlavor(root).framework})` : '.NET'));
    say(`Detectado: ${label.join(' + ') || 'nada'}`);
    const cfgPath = path.join(root, CONFIG_FILE);
    if (existsSync(cfgPath))
        say(`= ${CONFIG_FILE} já existe, mantido.`);
    else {
        writeFileSync(cfgPath, JSON.stringify({
            failOn: ['blocker', 'critical'],
            maxDuplicationPercent: null,
            ignore: [],
            collectors: {},
            severityOverrides: {},
            coverage: { minPercent: null, minNewCodePercent: null },
        }, null, 2) + '\n');
        say(`+ ${CONFIG_FILE}`);
    }
    if (stacks.includes('dotnet')) {
        const tpl = (f) => path.join(FAROL_ROOT, 'templates', f);
        const gc = path.join(root, 'farol.globalconfig');
        if (!existsSync(gc)) {
            copyFileSync(tpl('farol.globalconfig'), gc);
            say('+ farol.globalconfig');
        }
        const banned = path.join(root, 'BannedSymbols.txt');
        if (!existsSync(banned)) {
            copyFileSync(tpl('BannedSymbols.txt'), banned);
            say('+ BannedSymbols.txt (APIs proibidas: .Result, .Wait(), new HttpClient()...)');
        }
        const props = path.join(root, 'Directory.Build.props');
        const cpm = existsSync(path.join(root, 'Directory.Packages.props'));
        if (existsSync(props) || cpm) {
            say('');
            say('! Já existe Directory.Build.props ou o repo usa Central Package Management.');
            say('  Copie manualmente o conteúdo de:');
            say(`  ${tpl('Directory.Build.props')}`);
            if (cpm)
                say('  Com CPM, declare SonarAnalyzer.CSharp e Roslynator.Analyzers como <GlobalPackageReference> com versão fixa no Directory.Packages.props.');
        }
        else {
            copyFileSync(tpl('Directory.Build.props'), props);
            say('+ Directory.Build.props (SonarAnalyzer.CSharp + Roslynator + analisadores .NET)');
        }
    }
    const gi = path.join(root, '.gitignore');
    const giText = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
    if (!/^\/?\.farol\/?$/m.test(giText)) {
        appendFileSync(gi, (giText && !giText.endsWith('\n') ? '\n' : '') + '.farol/\n');
        say('+ .farol/ no .gitignore');
    }
    say('');
    say('Próximos passos:');
    say('  farol analyze          primeira análise (abra .farol/report.html)');
    say('  farol baseline         se o projeto já tem muita coisa: aceita o atual e barra só o novo');
    say('  farol hook install     roda no pre-commit');
    say(`  CI: ${path.join(FAROL_ROOT, 'templates', 'gitlab-ci.yml')}`);
    return 0;
}
