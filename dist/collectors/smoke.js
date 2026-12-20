import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { findFiles } from '../detect.js';
import { makeFinding } from '../util.js';
export const AUTH_FILE = path.join('.farol', 'smoke-auth.json');
// ---------------- navegador ----------------
/** Usa o Chrome ou o Edge já instalados; sem eles, o Chromium do Playwright (npx playwright install chromium). */
export async function launchBrowser(headless = true) {
    const { chromium } = await import('playwright-core');
    const tries = [];
    if (process.env.FAROL_BROWSER)
        tries.push(() => chromium.launch({ headless, executablePath: process.env.FAROL_BROWSER }));
    tries.push(() => chromium.launch({ headless, channel: 'chrome' }));
    tries.push(() => chromium.launch({ headless, channel: 'msedge' }));
    tries.push(() => chromium.launch({ headless }));
    for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
        if (existsSync(p))
            tries.push(() => chromium.launch({ headless, executablePath: p }));
    }
    for (const t of tries) {
        try {
            return await t();
        }
        catch { /* próxima opção */ }
    }
    throw new Error('Nenhum navegador encontrado. Instale o Chrome ou o Edge, defina FAROL_BROWSER com o caminho do executável, ou rode "npx playwright install chromium".');
}
// ---------------- subir o app ----------------
async function isUp(url) {
    try {
        const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
        return r.status < 500;
    }
    catch {
        return false;
    }
}
function stopProcess(child) {
    if (!child.pid || child.exitCode !== null)
        return;
    try {
        if (process.platform === 'win32')
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else
            process.kill(-child.pid, 'SIGTERM');
    }
    catch { /* já terminou */ }
}
async function startApp(ctx, url) {
    if (await isUp(url))
        return {};
    const cmd = ctx.config.smoke.start;
    if (!cmd)
        return { error: `O app não responde em ${url}. Suba o app antes ou defina "smoke.start" (ex.: "pnpm dev").` };
    const child = spawn(cmd, { cwd: ctx.root, shell: true, detached: process.platform !== 'win32', stdio: 'ignore', env: { ...process.env, BROWSER: 'none' } });
    for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null)
            return { error: `"${cmd}" terminou antes do app subir (código ${child.exitCode}).` };
        if (await isUp(url))
            return { child };
        await new Promise((r) => setTimeout(r, 1000));
    }
    stopProcess(child);
    return { error: `O app não subiu em 120s com "${cmd}" (${url}).` };
}
/** Rotas declaradas no código: Next (app/ e pages/), React Router, Vue Router e Angular. */
export function discoverRoutes(root, params = {}) {
    const out = new Map();
    const fill = (route) => {
        // [id], [...slug], :id → valor de "params"; sem valor, a rota é pulada
        let ok = true;
        const r = route
            .replace(/\[\[?\.{3}(\w+)\]?\]/g, (_, k) => params[k] ?? (ok = false, ''))
            .replace(/\[(\w+)\]/g, (_, k) => params[k] ?? (ok = false, ''))
            .replace(/:(\w+)\??/g, (_, k) => params[k] ?? (ok = false, ''));
        return ok ? r.replace(/\/+/g, '/') : null;
    };
    const add = (route, file) => {
        const filled = fill(route.startsWith('/') ? route : `/${route}`);
        if (filled && !filled.includes('*') && !out.has(filled))
            out.set(filled, { path: filled, file: path.relative(root, file).split(path.sep).join('/') });
    };
    // Next.js app router
    for (const base of ['app', 'src/app']) {
        const dir = path.join(root, base);
        if (!existsSync(dir))
            continue;
        for (const f of findFiles(dir, (n) => /^page\.(t|j)sx?$/.test(n), 10)) {
            const segs = path.relative(dir, path.dirname(f)).split(path.sep).filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@') && !s.startsWith('_'));
            add('/' + segs.join('/'), f);
        }
    }
    // Next.js pages router
    for (const base of ['pages', 'src/pages']) {
        const dir = path.join(root, base);
        if (!existsSync(path.join(root, 'next.config.js')) && !existsSync(path.join(root, 'next.config.mjs')) && !existsSync(path.join(root, 'next.config.ts')))
            break;
        if (!existsSync(dir))
            continue;
        for (const f of findFiles(dir, (n) => /\.(t|j)sx?$/.test(n) && !/^_(app|document|error)\./.test(n), 10)) {
            const rel = path.relative(dir, f).split(path.sep).join('/').replace(/\.(t|j)sx?$/, '').replace(/(^|\/)index$/, '');
            if (rel.startsWith('api/') || rel === 'api')
                continue;
            add('/' + rel, f);
        }
    }
    // React Router / Vue Router / Angular: path: '/x' e <Route path="/x">
    const srcDir = path.join(root, 'src');
    if (existsSync(srcDir)) {
        for (const f of findFiles(srcDir, (n) => /\.(t|j)sx?$|\.vue$/.test(n), 10)) {
            let text = '';
            try {
                text = readFileSync(f, 'utf8');
            }
            catch {
                continue;
            }
            if (!/Route|routes|createBrowserRouter|createRouter|RouterModule/.test(text))
                continue;
            const components = importMap(text, f);
            for (const m of text.matchAll(/(?:\bpath\s*:\s*|<Route\b[^>]*\bpath=\s*\{?)\s*['"`]([^'"`]*)['"`]/g)) {
                // o componente da rota, se vier logo em seguida: element: <Pagina /> | component: Pagina
                const after = text.slice(m.index + m[0].length, m.index + m[0].length + 200);
                const comp = /(?:element\s*[:=]\s*\{?\s*<|component\s*:\s*)(\w+)/.exec(after)?.[1];
                const file = (comp && components.get(comp)) || f;
                if (m[1] === '' || m[1] === '**') {
                    add('/', file);
                    continue;
                }
                add(m[1], file);
            }
        }
    }
    return [...out.values()];
}
/** import X from './x' e import { X } from './x' → caminho real do arquivo do componente */
function importMap(text, file) {
    const map = new Map();
    const resolve = (spec) => {
        const base = path.resolve(path.dirname(file), spec);
        for (const c of ['', '.tsx', '.ts', '.jsx', '.js', '.vue', '/index.tsx', '/index.ts', '/index.jsx', '/index.js']) {
            if (existsSync(base + c) && (c || /\.\w+$/.test(base)))
                return base + c;
        }
        return null;
    };
    for (const m of text.matchAll(/import\s+(\w+)(?:\s*,\s*\{[^}]*\})?\s+from\s+['"](\.[^'"]+)['"]/g)) {
        const r = resolve(m[2]);
        if (r)
            map.set(m[1], r);
    }
    for (const m of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
        const r = resolve(m[2]);
        if (r)
            for (const n of m[1].split(',')) {
                const name = n.trim().split(/\s+as\s+/).pop();
                if (name)
                    map.set(name, r);
            }
    }
    return map;
}
const interpolate = (v) => v.replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? '');
async function checkPage(context, url, cfg, shotFile) {
    const problems = [];
    const ignoreConsole = (cfg.ignoreConsole ?? []).map((r) => new RegExp(r, 'i'));
    const ignoreReq = (cfg.ignoreRequests ?? []).map((r) => new RegExp(r, 'i'));
    const page = await context.newPage();
    const consoleErrors = [];
    const failedRequests = [];
    const serverErrors = [];
    page.on('pageerror', (e) => {
        const message = `Erro JavaScript não tratado: ${e.message.split('\n')[0]}`;
        // o StrictMode do React roda os efeitos duas vezes em dev: o mesmo erro conta uma vez
        if (problems.some((p) => p.message === message))
            return;
        problems.push({ severity: 'critical', rule: 'uncaught-exception', message, details: e.stack ? e.stack.split('\n').slice(0, 8) : undefined });
    });
    page.on('console', (m) => {
        if (m.type() !== 'error')
            return;
        const t = m.text();
        // "Failed to load resource" repete o que já sai em requisições com falha
        if (/Failed to load resource/i.test(t) || ignoreConsole.some((r) => r.test(t)))
            return;
        consoleErrors.push(t.split('\n')[0].slice(0, 300));
    });
    page.on('requestfailed', (r) => {
        const type = r.resourceType();
        if (!['xhr', 'fetch', 'script', 'stylesheet', 'document'].includes(type) || ignoreReq.some((x) => x.test(r.url())))
            return;
        const why = r.failure()?.errorText ?? '';
        if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(why))
            return; // navegação cancelada, não é falha
        failedRequests.push(`${r.method()} ${r.url()} (${type}): ${why}`);
    });
    page.on('response', (r) => {
        const type = r.request().resourceType();
        if (r.status() >= 500 && ['xhr', 'fetch'].includes(type) && !ignoreReq.some((x) => x.test(r.url())))
            serverErrors.push(`${r.request().method()} ${r.url()} → ${r.status()}`);
    });
    const t0 = Date.now();
    let status = 0;
    try {
        const resp = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
        status = resp?.status() ?? 0;
        // espera as chamadas da tela terminarem (sem travar em apps com polling/websocket)
        await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
        await page.waitForTimeout(500);
    }
    catch (e) {
        problems.push({ severity: 'critical', rule: 'load-failed', message: `A página não carregou: ${e.message.split('\n')[0]}` });
    }
    const ms = Date.now() - t0;
    if (status >= 500)
        problems.push({ severity: 'critical', rule: 'http-5xx', message: `A página respondeu ${status}` });
    else if (status === 404)
        problems.push({ severity: 'major', rule: 'http-404', message: 'Rota quebrada: a página respondeu 404' });
    // tela em branco e overlays de erro (Next.js e Vite)
    const state = await page.evaluate(() => {
        const body = document.body;
        const text = (body?.innerText ?? '').trim();
        const visualOnly = body ? body.querySelectorAll('img,svg,canvas,video,iframe').length : 0;
        const overlay = document.querySelector('vite-error-overlay, nextjs-portal');
        // telas de erro padrão: Next.js e React Router (errorElement padrão)
        const appError = /Application error: a client-side exception has occurred|Unhandled Runtime Error|Unexpected Application Error/i.test(text);
        // SPA responde 200 para qualquer rota: o 404 só aparece no texto da página
        const soft404 = text.length < 400 && /\b404\b|p[áa]gina n[ãa]o encontrada|page not found|not found/i.test(text);
        return { textLen: text.length, visualOnly, overlay: overlay ? (overlay.shadowRoot?.textContent ?? overlay.textContent ?? '').trim().slice(0, 300) : '', appError, soft404, sample: text.slice(0, 200) };
    }).catch(() => null);
    if (state) {
        if (state.overlay)
            problems.push({ severity: 'critical', rule: 'error-overlay', message: `Overlay de erro do framework na tela: ${state.overlay.split('\n')[0]}` });
        else if (state.appError)
            problems.push({ severity: 'critical', rule: 'app-error', message: `O app mostrou uma tela de erro: ${state.sample.split('\n')[0]}` });
        else if (status < 400 && state.textLen < 10 && state.visualOnly === 0)
            problems.push({ severity: 'critical', rule: 'blank-page', message: 'Tela em branco: a página carregou sem conteúdo (provável erro no render)' });
        else if (status < 400 && state.soft404)
            problems.push({ severity: 'major', rule: 'soft-404', message: `Rota inexistente: a página mostra "${state.sample.split('\n')[0]}" (link quebrado ou rota removida)` });
    }
    if (consoleErrors.length)
        problems.push({ severity: 'major', rule: 'console-error', message: `${consoleErrors.length} erro(s) no console: ${consoleErrors[0]}`, details: [...new Set(consoleErrors)].slice(0, 20) });
    if (serverErrors.length)
        problems.push({ severity: 'major', rule: 'api-5xx', message: `${serverErrors.length} chamada(s) de API com erro 5xx: ${serverErrors[0]}`, details: [...new Set(serverErrors)].slice(0, 20) });
    if (failedRequests.length)
        problems.push({ severity: 'major', rule: 'request-failed', message: `${failedRequests.length} requisição(ões) falharam: ${failedRequests[0]}`, details: [...new Set(failedRequests)].slice(0, 20) });
    if (ms > 10_000 && !problems.length)
        problems.push({ severity: 'info', rule: 'slow-page', message: `Página lenta: ${(ms / 1000).toFixed(1)}s para carregar` });
    // links da mesma origem, para navegar além das rotas conhecidas
    const links = await page.$$eval('a[href]', (as) => as.map((a) => a.href)).catch(() => []);
    // interação: botões que abrem modal precisam deixar um modal aberto
    if (status < 400) {
        const route = new URL(url).pathname;
        const extra = (cfg.clicks ?? []).filter((c) => !c.route || c.route === route).map((c) => c.selector);
        await checkDialogs(page, url, extra, problems);
    }
    if (problems.some((p) => p.severity === 'critical' || p.severity === 'major')) {
        await page.screenshot({ path: shotFile, fullPage: false }).catch(() => undefined);
    }
    await page.close();
    return { problems, links, ms };
}
// ---------------- interação: modais ----------------
const DIALOG_SEL = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]';
/** Botões que declaram abrir um modal (boa prática de acessibilidade) ou marcados para o Farol */
const OPENER_SEL = '[aria-haspopup="dialog"], [aria-haspopup="true"], [data-farol-click]';
async function visibleDialogs(page) {
    return page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((el) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
    }).length, DIALOG_SEL).catch(() => 0);
}
/**
 * Clica em cada botão que abre modal (até 10 por página, recarregando a página entre um e outro)
 * e confere se o modal continua aberto. Um observador no DOM registra se algum modal chegou a aparecer:
 * assim dá para separar "abriu e fechou sozinho" (bug de evento, ex.: clique fora) de "não abriu nada".
 */
async function checkDialogs(page, url, extraSelectors, problems) {
    const selector = [OPENER_SEL, ...extraSelectors].join(', ');
    const total = await page.locator(selector).count().catch(() => 0);
    for (let i = 0; i < Math.min(total, 10); i++) {
        if (i > 0) {
            await page.goto(url, { waitUntil: 'load', timeout: 30_000 }).catch(() => undefined);
            await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
        }
        const btn = page.locator(selector).nth(i);
        if (!(await btn.isVisible().catch(() => false)))
            continue;
        const label = ((await btn.innerText().catch(() => '')) || (await btn.getAttribute('aria-label').catch(() => '')) || `botão ${i + 1}`).trim().replace(/\s+/g, ' ').slice(0, 60);
        await page.evaluate((sel) => {
            const w = window;
            w.__farolDialogSeen = false;
            const isDialog = (n) => n instanceof Element && (n.matches(sel) || n.querySelector(sel) !== null);
            new MutationObserver((records) => {
                for (const r of records) {
                    if ([...r.addedNodes].some(isDialog))
                        w.__farolDialogSeen = true;
                    if (r.type === 'attributes' && r.target instanceof Element && r.target.matches(sel))
                        w.__farolDialogSeen = true;
                }
            }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'role', 'aria-modal', 'hidden', 'style', 'class'] });
        }, DIALOG_SEL).catch(() => undefined);
        const before = await visibleDialogs(page);
        try {
            await btn.click({ timeout: 5_000 });
        }
        catch (e) {
            problems.push({ severity: 'major', rule: 'click-failed', message: `Não foi possível clicar em "${label}": ${e.message.split('\n')[0]}` });
            continue;
        }
        await page.waitForTimeout(800);
        const after = await visibleDialogs(page);
        if (after > before)
            continue; // o modal abriu e ficou aberto
        const seen = await page.evaluate(() => window.__farolDialogSeen).catch(() => false);
        problems.push(seen
            ? { severity: 'critical', rule: 'dialog-closes-itself', message: `O botão "${label}" abre o modal e ele fecha sozinho na mesma hora (provável clique propagando para um "fechar ao clicar fora")` }
            : { severity: 'major', rule: 'dialog-not-opened', message: `O botão "${label}" deveria abrir um modal, mas nenhum modal apareceu` });
    }
}
// ---------------- coletor ----------------
export async function smokeCollector(ctx) {
    const result = { tool: 'smoke', findings: [], warnings: [] };
    const cfg = ctx.config.smoke;
    const base = (process.env.FAROL_SMOKE_URL ?? cfg.url ?? '').replace(/\/+$/, '');
    if (!base) {
        result.warnings.push('Smoke test sem URL: defina "smoke.url" no farol.config.json (ex.: "http://localhost:5173").');
        result.failed = true;
        return result;
    }
    const { child, error } = await startApp(ctx, base);
    if (error) {
        result.warnings.push(error);
        result.failed = true;
        return result;
    }
    let browser;
    try {
        browser = await launchBrowser(true);
        const authFile = path.join(ctx.root, AUTH_FILE);
        const headers = Object.fromEntries(Object.entries(cfg.headers ?? {}).map(([k, v]) => [k, interpolate(v)]));
        const context = await browser.newContext({
            ...(existsSync(authFile) ? { storageState: authFile } : {}),
            ...(Object.keys(headers).length ? { extraHTTPHeaders: headers } : {}),
            viewport: { width: 1366, height: 800 },
        });
        const shots = path.join(ctx.outDir, 'shots');
        mkdirSync(shots, { recursive: true });
        // fila: "/" + rotas do código + rotas do config; depois, links encontrados navegando
        const discovered = discoverRoutes(ctx.root, cfg.params);
        const fileOf = new Map(discovered.map((r) => [r.path, r.file]));
        const queue = ['/', ...discovered.map((r) => r.path), ...(cfg.routes ?? [])];
        const seen = new Set();
        const max = cfg.maxPages ?? 30;
        let visited = 0;
        while (queue.length && visited < max) {
            const route = queue.shift();
            const key = route.split('#')[0].replace(/\/$/, '') || '/';
            if (seen.has(key))
                continue;
            seen.add(key);
            visited++;
            const slug = key === '/' ? 'home' : key.replace(/[^\w-]+/g, '_').replace(/^_|_$/g, '');
            const shot = path.join(shots, `${slug}.png`);
            const { problems, links, ms } = await checkPage(context, base + key, cfg, shot);
            // uma linha por rota (no terminal, limpa antes a linha de progresso "⏳ rodando")
            if (process.stdout.isTTY)
                process.stdout.write('\r\x1b[2K');
            console.log(`    ${problems.length ? '✘' : '✔'} ${key}${problems.length ? `  ${problems.map((p) => p.rule).join(', ')}` : ''}  ${(ms / 1000).toFixed(1)}s`);
            for (const p of problems) {
                result.findings.push(makeFinding({
                    tool: 'smoke', ruleId: `smoke/${p.rule}`, category: 'bug', severity: p.severity,
                    message: `${key}: ${p.message}`,
                    details: [...(p.details ?? []), ...(existsSync(shot) && p.severity !== 'info' ? [`captura de tela: ${path.relative(ctx.root, shot)}`] : [])],
                    // a rota vira o "arquivo" quando não se sabe qual componente a renderiza
                    file: fileOf.get(key) ?? `rota${key}`, line: 1,
                }, ctx.config.severityOverrides));
            }
            for (const href of links) {
                try {
                    const u = new URL(href);
                    if (u.origin === new URL(base).origin && !/\.(pdf|zip|png|jpe?g|svg|csv|xlsx?)$/i.test(u.pathname))
                        queue.push(u.pathname);
                }
                catch { /* link inválido */ }
            }
        }
        result.metrics = { pages: visited };
        if (!existsSync(authFile) && result.findings.some((f) => /401|403|login/i.test(f.message))) {
            result.warnings.push('Parece que o app pede login: rode "farol smoke --login" uma vez para salvar a sessão.');
        }
        await context.close();
    }
    catch (e) {
        result.warnings.push(`Smoke test falhou: ${e.message.split('\n')[0]}`);
        result.failed = true;
    }
    finally {
        await browser?.close().catch(() => undefined);
        if (child)
            stopProcess(child);
    }
    return result;
}
/** Abre o navegador visível para a pessoa fazer login; salva a sessão para os próximos smoke tests. */
export async function smokeLogin(ctx) {
    const base = (process.env.FAROL_SMOKE_URL ?? ctx.config.smoke.url ?? '').replace(/\/+$/, '');
    if (!base) {
        console.error('Defina "smoke.url" no farol.config.json.');
        return 2;
    }
    const { child, error } = await startApp(ctx, base);
    if (error) {
        console.error(error);
        return 2;
    }
    const browser = await launchBrowser(false);
    const context = await browser.newContext({ viewport: null });
    const page = await context.newPage();
    await page.goto(base);
    console.log('\n🔐 Faça login na janela do navegador. Quando estiver logado, FECHE a aba para salvar a sessão.');
    await page.waitForEvent('close', { timeout: 0 });
    mkdirSync(path.join(ctx.root, '.farol'), { recursive: true });
    await context.storageState({ path: path.join(ctx.root, AUTH_FILE) });
    await browser.close();
    if (child)
        stopProcess(child);
    console.log(`✔ Sessão salva em ${AUTH_FILE} (fica fora do git, dentro de .farol/). Rode "farol smoke".`);
    return 0;
}
