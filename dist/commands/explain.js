import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { aiSettings, complete } from '../ai.js';
import { loadConfig } from '../config.js';
import { SEVERITY_ORDER } from '../types.js';
import { rerenderReport } from './report.js';
import { canOpenBrowser, openInBrowser } from './open.js';
const SYSTEM = `Você é um revisor de código sênior. Recebe um achado de análise estática e o trecho de código.
Responda em português do Brasil, curto e direto, neste formato:
**Problema:** uma ou duas frases sobre o que está errado neste trecho.
**Por que importa:** o impacto real (bug, falha de segurança, manutenção).
**Correção:** o código corrigido num bloco \`\`\` com só as linhas relevantes.
Se o achado parecer falso positivo, diga isso em **Problema** e explique como suprimir com um comentário "farol-ignore <regra> -- motivo".`;
function snippet(root, f, around = 8) {
    try {
        const lines = readFileSync(path.join(root, f.file), 'utf8').split(/\r?\n/);
        const start = Math.max(1, f.line - around);
        const end = Math.min(lines.length, (f.endLine ?? f.line) + around);
        return lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(5)}${start + i === f.line ? ' >' : '  '} ${l}`).join('\n');
    }
    catch {
        return null;
    }
}
export async function explain(root, opts) {
    const cfg = loadConfig(root);
    const { settings, error } = aiSettings(cfg);
    if (!settings) {
        console.error(`IA não configurada: ${error}`);
        return 2;
    }
    const outDir = path.resolve(root, opts.out);
    const findingsFile = path.join(outDir, 'findings.json');
    if (!existsSync(findingsFile)) {
        console.error('Rode "farol analyze" antes do "farol explain".');
        return 2;
    }
    const doc = JSON.parse(readFileSync(findingsFile, 'utf8'));
    const cacheFile = path.join(outDir, 'explain.json');
    const cache = (existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {});
    // Segredos nunca vão para a IA: o trecho conteria a própria credencial.
    const candidates = doc.findings
        .filter((f) => f.tool !== 'secrets' && f.category !== 'duplication' && f.category !== 'coverage' && f.category !== 'dependency')
        .filter((f) => opts.all || (f.isNew !== false && SEVERITY_ORDER.indexOf(f.severity) <= SEVERITY_ORDER.indexOf('major')))
        .slice(0, opts.max);
    if (!candidates.length) {
        console.log('Nada para explicar (filtro: achados novos de severidade major ou maior; use --all para todos).');
        return 0;
    }
    console.log(`🤖 Explicando ${candidates.length} achado(s) com ${settings.provider}/${settings.model} (${settings.baseUrl})`);
    console.log('   O trecho de código de cada achado é enviado para esse provedor.\n');
    let done = 0, failed = 0;
    for (const f of candidates) {
        const code = snippet(root, f);
        if (!code)
            continue;
        const hash = createHash('sha256').update(f.ruleId + f.message + code).digest('hex').slice(0, 16);
        if (cache[f.fingerprint]?.hash === hash) {
            done++;
            continue;
        }
        const prompt = `Arquivo: ${f.file}:${f.line}\nRegra: ${f.ruleId} (${f.tool}, ${f.severity}, ${f.category})\nMensagem: ${f.message}\n\nTrecho (a linha marcada com ">" é a do achado):\n${code}`;
        try {
            const text = await complete(settings, SYSTEM, prompt);
            cache[f.fingerprint] = { text, model: `${settings.provider}/${settings.model}`, hash };
            done++;
            console.log(`  ✔ ${f.file}:${f.line} ${f.ruleId}`);
        }
        catch (err) {
            failed++;
            console.log(`  ✘ ${f.file}:${f.line} ${f.ruleId}: ${err.message}`);
            if (failed >= 3 && done === 0) {
                console.error('\nVárias falhas seguidas, parando. Confira a chave, o modelo e a URL.');
                break;
            }
        }
    }
    writeFileSync(cacheFile, JSON.stringify(cache, null, 2));
    const md = candidates.filter((f) => cache[f.fingerprint]).map((f) => `## ${f.file}:${f.line} · \`${f.ruleId}\`\n\n_${f.severity} · ${f.message}_\n\n${cache[f.fingerprint].text}\n`).join('\n---\n\n');
    writeFileSync(path.join(outDir, 'explain.md'), `# Farol · explicações\n\n${md}`);
    const file = rerenderReport(root, outDir);
    if (file && opts.open && canOpenBrowser())
        openInBrowser(file);
    console.log(`\n${done} explicado(s). Veja ${path.relative(root, outDir)}/report.html (clique no achado) ou explain.md.`);
    return failed && !done ? 1 : 0;
}
