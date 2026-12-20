import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseJsonc } from './jsonc.js';
export const CONFIG_FILE = 'farol.config.json';
export const DEFAULT_CONFIG = {
    failOn: ['blocker', 'critical'],
    maxDuplicationPercent: null,
    ignore: [
        '**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/bin/**', '**/obj/**', '**/.farol/**',
        // saídas de build e cache de frameworks (milhares de arquivos gerados)
        '**/.next/**', '**/out/**', '**/.nuxt/**', '**/.output/**', '**/.svelte-kit/**', '**/.angular/**',
        '**/.turbo/**', '**/.vercel/**', '**/.cache/**', '**/storybook-static/**', '**/*.min.js',
        // Python e Java
        '**/.venv/**', '**/venv/**', '**/__pycache__/**', '**/.mypy_cache/**', '**/.ruff_cache/**', '**/.pytest_cache/**',
        '**/target/**', '**/.gradle/**',
    ],
    collectors: {},
    severityOverrides: {},
    coverage: { minPercent: null, minNewCodePercent: null },
    semgrep: {},
    licenses: {
        deny: ['GPL-*', 'AGPL-*', 'SSPL-*', 'EUPL-*', 'CC-BY-NC-*', 'OSL-*', 'RPL-*'],
        warn: ['LGPL-*', 'MPL-*', 'EPL-*', 'CDDL-*', 'CC-BY-SA-*'],
        exceptions: {},
    },
    strict: { typescript: true, dotnet: true, severity: 'critical' },
    architecture: { rules: [], dotnet: [] },
    smoke: {},
    java: {},
    docker: {},
    hotspots: {
        months: 12,
        top: 10,
        fixPattern: '(^|[^a-z])(fix|fixes|fixed|bug|bugfix|hotfix|corrig\\w*|corre[cç][aãoõ]\\w*|conserta\\w*|erro)([^a-z]|$)',
    },
    tickets: { pattern: '\\b[A-Z][A-Z0-9]+-\\d+\\b|#\\d+\\b', mode: 'warn' },
    ai: { provider: 'anthropic' },
};
export function loadConfig(root) {
    const file = path.join(root, CONFIG_FILE);
    if (!existsSync(file))
        return structuredClone(DEFAULT_CONFIG);
    let user;
    try {
        // aceita comentários, vírgula sobrando e BOM (comum em arquivos salvos pelo Windows)
        user = parseJsonc(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    }
    catch (err) {
        const msg = err.message;
        const hint = /after JSON/.test(msg)
            ? ' Sobrou texto depois do último "}" (outra chave "}", um ``` colado junto ou um segundo objeto). Apague tudo o que vem depois do fechamento.'
            : ' Confira aspas, vírgulas entre os itens e se cada { tem seu }.';
        console.error(`✘ ${CONFIG_FILE} inválido: ${msg}.${hint}`);
        process.exit(2);
    }
    return {
        ...DEFAULT_CONFIG,
        ...user,
        ignore: [...DEFAULT_CONFIG.ignore, ...(user.ignore ?? [])],
        collectors: { ...DEFAULT_CONFIG.collectors, ...user.collectors },
        severityOverrides: { ...DEFAULT_CONFIG.severityOverrides, ...user.severityOverrides },
        coverage: { ...DEFAULT_CONFIG.coverage, ...user.coverage },
        semgrep: { ...DEFAULT_CONFIG.semgrep, ...user.semgrep },
        licenses: { ...DEFAULT_CONFIG.licenses, ...user.licenses },
        docker: { ...DEFAULT_CONFIG.docker, ...user.docker },
        java: { ...DEFAULT_CONFIG.java, ...user.java },
        strict: { ...DEFAULT_CONFIG.strict, ...user.strict },
        architecture: { ...DEFAULT_CONFIG.architecture, ...user.architecture },
        smoke: { ...DEFAULT_CONFIG.smoke, ...user.smoke },
        hotspots: { ...DEFAULT_CONFIG.hotspots, ...user.hotspots },
        tickets: { ...DEFAULT_CONFIG.tickets, ...user.tickets },
        ai: { ...DEFAULT_CONFIG.ai, ...user.ai },
    };
}
export const isEnabled = (cfg, name) => cfg.collectors[name] !== false;
