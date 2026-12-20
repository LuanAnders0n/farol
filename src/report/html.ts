import type { HistoryEntry } from '../history.js';
import type { Finding } from '../types.js';
import type { GateResult } from '../gate.js';
import type { HotspotReport } from '../hotspots.js';

export interface ReportData {
  project: string;
  generatedAt: string;
  commit?: string;
  branch?: string;
  stacks: string[];
  gate: GateResult;
  metrics: Record<string, Record<string, number>>;
  warnings: Array<{ tool: string; message: string }>;
  findings: Finding[];
  ignoredCount: number;
  history: HistoryEntry[];
  explanations: Record<string, { text: string; model: string }>;
  hotspots?: HotspotReport;
}

/** Página única, sem dependências externas: abre direto do disco ou como artifact do CI. */
export function renderHtml(data: ReportData): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Farol · ${escapeHtml(data.project)}</title>
<style>
:root{--bg:#f7f7f5;--card:#fff;--ink:#1d1d1b;--muted:#6b6b66;--line:#e4e3de;--accent:#2f6fde;
--blocker:#8e2a8e;--critical:#c8372d;--major:#c77d0a;--minor:#2f8fa3;--info:#8a8a85;--ok:#1f8a4c;--bad:#c8372d}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--ink:#ecebe6;--muted:#9a9993;--line:#2e2e2b;--accent:#6c9cf0;
--blocker:#d27ad2;--critical:#ef6a5f;--major:#e6a53a;--minor:#5cbfd3;--info:#8a8a85;--ok:#4cc27f;--bad:#ef6a5f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1440px;margin:0 auto;padding:28px 20px 60px}
header{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-end;justify-content:space-between;margin-bottom:22px}
h1{font-size:22px;margin:0}h2{font-size:15px;margin:0 0 12px}
.sub{color:var(--muted);font-size:13px}
.gate{padding:10px 16px;border-radius:10px;font-weight:600;color:#fff}
.gate.ok{background:var(--ok)}.gate.bad{background:var(--bad)}
.gate small{display:block;font-weight:400;opacity:.9;max-width:420px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.kpi{font-size:26px;font-weight:650;font-variant-numeric:tabular-nums}
.kpi-label{color:var(--muted);font-size:12px}
.sevbar{display:flex;height:8px;border-radius:4px;overflow:hidden;margin-top:10px;background:var(--line)}
.legend{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:12px;color:var(--muted)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:16px}
svg text{fill:var(--muted);font-size:11px}
.filters{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px}
.filters input[type=search],.filters select{background:var(--bg);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:7px 10px;font:inherit}
.filters input[type=search]{flex:1;min-width:200px}
.chip{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);border-radius:999px;padding:4px 10px;cursor:pointer;user-select:none;font-size:12px}
.chip input{margin:0}
table{width:100%;border-collapse:collapse;table-layout:fixed}
th{text-align:left;font-size:12px;color:var(--muted);font-weight:500;padding:6px 8px;border-bottom:1px solid var(--line)}
td{padding:8px;border-bottom:1px solid var(--line);vertical-align:top}
tr.row{cursor:pointer}tr.row:hover td{background:color-mix(in srgb,var(--accent) 6%,transparent)}
.sev{font-size:11px;font-weight:650;text-transform:uppercase;letter-spacing:.03em}
.file{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere}
.msg{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.detail .full{overflow-wrap:anywhere;margin:0 0 10px}
.detail ul{margin:0 0 10px;padding-left:18px;max-height:320px;overflow:auto;overflow-wrap:anywhere}
.detail li{margin-bottom:3px}
.rule{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--muted)}
.tag{font-size:10px;font-weight:650;border-radius:4px;padding:1px 5px;background:var(--accent);color:#fff;margin-left:6px}
.tag.ai{background:transparent;color:var(--accent);border:1px solid var(--accent)}
.detail td{background:var(--bg)}
.detail pre{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px;overflow:auto;font-size:12px}
.detail a{color:var(--accent)}
.warn li{margin-bottom:4px;color:var(--muted)}
.empty{color:var(--muted);padding:20px;text-align:center}
.trend-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:24px}
.trend-head{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:6px}
.delta{font-size:12px;color:var(--muted)}.delta.good{color:var(--ok)}.delta.bad{color:var(--bad)}
.count{color:var(--muted);font-size:12px;margin-left:auto}
.tag.likely{background:var(--critical)}.tag.frag{background:transparent;color:var(--major);border:1px solid var(--major)}
.hot td{vertical-align:middle}.hot .rank{color:var(--muted);font-variant-numeric:tabular-nums;width:28px}
.hot .file{cursor:pointer;color:var(--accent)}.hot .why{color:var(--muted);font-size:12px}
.score{display:flex;align-items:center;gap:8px;font-variant-numeric:tabular-nums;font-size:12px}
.score i{display:block;height:6px;border-radius:3px;background:var(--accent)}
.adopt{margin-top:10px;font-size:12px;color:var(--muted)}
</style>
</head>
<body>
<main>
<header>
  <div>
    <h1>🔦 Farol · <span id="project"></span></h1>
    <div class="sub" id="meta"></div>
  </div>
  <div class="gate" id="gate"></div>
</header>
<section class="grid" id="kpis"></section>
<section class="panel" id="trendPanel"><h2>Evolução</h2><div id="trend"></div></section>
<section class="panel" id="hotPanel"><h2>🎯 Por onde começar</h2><div class="sub" id="hotSub" style="margin-bottom:10px"></div>
  <table class="hot"><colgroup><col style="width:32px"><col style="width:min(38%,460px)"><col style="width:120px"><col></colgroup>
  <thead><tr><th>#</th><th>Arquivo</th><th>Prioridade</th><th>Por quê</th></tr></thead><tbody id="hotRows"></tbody></table>
  <div class="adopt" id="adopt"></div></section>
<section class="panel" id="findingsPanel">
  <div class="filters">
    <input type="search" id="q" placeholder="Buscar por arquivo, regra ou mensagem">
    <select id="cat"><option value="">Todas as categorias</option></select>
    <select id="tool"><option value="">Todas as ferramentas</option></select>
    <label class="chip"><input type="checkbox" id="onlyNew"> só novos</label>
    <span id="sevChips"></span>
    <span class="count" id="count"></span>
  </div>
  <table>
    <colgroup><col style="width:100px"><col><col style="width:min(32%,360px)"></colgroup>
    <thead><tr><th>Severidade</th><th>Problema</th><th>Local</th></tr></thead>
    <tbody id="rows"></tbody>
  </table>
</section>
<section class="panel" id="warnPanel"><h2>Avisos das ferramentas</h2><ul class="warn" id="warns"></ul></section>
</main>
<script id="data" type="application/json">${json}</script>
<script>
const D = JSON.parse(document.getElementById('data').textContent);
const SEV = ['blocker','critical','major','minor','info'];
const SEV_PT = {blocker:'Bloqueante',critical:'Crítico',major:'Alto',minor:'Baixo',info:'Info'};
const CAT_PT = {bug:'Bug',vulnerability:'Vulnerabilidade','code-smell':'Code smell',duplication:'Duplicação',dependency:'Dependência',coverage:'Cobertura',license:'Licença'};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $ = id => document.getElementById(id);
const fmt = n => n == null ? '—' : (Math.round(n * 10) / 10).toLocaleString('pt-BR');

$('project').textContent = D.project;
$('meta').textContent = [new Date(D.generatedAt).toLocaleString('pt-BR'), D.branch, D.commit, D.stacks.join(' + ')].filter(Boolean).join(' · ');
const g = $('gate');
g.className = 'gate ' + (D.gate.passed ? 'ok' : 'bad');
g.innerHTML = (D.gate.passed ? '✔ Gate aprovado' : '✘ Gate reprovado') + (D.gate.reasons.length ? '<small>' + esc(D.gate.reasons.join(' · ')) + '</small>' : '');

// ---- KPIs ----
const F = D.findings;
const bySev = Object.fromEntries(SEV.map(s => [s, F.filter(f => f.severity === s).length]));
const newCount = F.filter(f => f.isNew !== false).length;
const cov = D.metrics.coverage?.coveragePercent, newCov = D.metrics.coverage?.newCodeCoveragePercent;
const dup = D.metrics.jscpd?.duplicationPercent;
const kpi = (label, value, extra='') => '<div class="card"><div class="kpi-label">' + label + '</div><div class="kpi">' + value + '</div>' + extra + '</div>';
const bar = '<div class="sevbar">' + SEV.map(s => bySev[s] ? '<span style="flex:' + bySev[s] + ';background:var(--' + s + ')"></span>' : '').join('') + '</div>'
  + '<div class="legend">' + SEV.map(s => '<span><i class="dot" style="background:var(--' + s + ')"></i>' + SEV_PT[s] + ' ' + bySev[s] + '</span>').join('') + '</div>';
$('kpis').innerHTML =
  '<div class="card" style="grid-column:span 2"><div class="kpi-label">Achados</div><div class="kpi">' + F.length + '</div>' + bar + '</div>' +
  (D.gate.newCodeOnly ? kpi('Novos', newCount) : '') +
  kpi('Bloqueantes + críticos', bySev.blocker + bySev.critical) +
  kpi('Cobertura', cov == null ? '—' : fmt(cov) + '%', newCov != null ? '<div class="kpi-label">código novo: ' + fmt(newCov) + '%</div>' : '') +
  kpi('Duplicação', dup == null ? '—' : fmt(dup) + '%') +
  (D.ignoredCount ? kpi('Ignorados', D.ignoredCount, '<div class="kpi-label">farol-ignore / farol.ignore.json</div>') : '');

// ---- tendência: um gráfico por medida, cada um com a própria escala ----
// (numa escala só, 2 críticos ao lado de 2000 achados viram uma linha reta no chão)
const H = D.history;
if (H.length < 2) { $('trend').innerHTML = '<div class="empty">O gráfico aparece a partir da segunda análise.</div>'; }
else {
  const sameDay = new Date(H[0].date).toDateString() === new Date(H[H.length - 1].date).toDateString();
  const when = h => { const d = new Date(h.date); return sameDay ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }); };
  const full = h => new Date(h.date).toLocaleString('pt-BR') + (h.commit ? ' · ' + h.commit : '');
  const chart = (title, key, color) => {
    const W = 540, Hh = 160, P = { l: 48, r: 14, t: 14, b: 26 };
    const vals = H.map(key);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { lo = Math.max(0, lo - 1); hi = hi + 1; }
    const pad = (hi - lo) * 0.15; lo = Math.max(0, lo - pad); hi = hi + pad;
    const x = i => P.l + (i / (H.length - 1)) * (W - P.l - P.r);
    const y = v => P.t + (1 - (v - lo) / (hi - lo)) * (Hh - P.t - P.b);
    const ticks = [lo, (lo + hi) / 2, hi].map(v => Math.round(v)).filter((v, i, a) => a.indexOf(v) === i)
      .map(v => '<line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--line)"/><text x="' + (P.l - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v.toLocaleString('pt-BR') + '</text>').join('');
    const idx = H.length <= 6 ? H.map((_, i) => i) : [0, Math.floor((H.length - 1) / 2), H.length - 1];
    const labels = idx.map(i => '<text x="' + x(i) + '" y="' + (Hh - 6) + '" text-anchor="' + (i === 0 ? 'start' : i === H.length - 1 ? 'end' : 'middle') + '">' + when(H[i]) + '</text>').join('');
    const line = '<polyline fill="none" stroke="' + color + '" stroke-width="2" points="' + H.map((h, i) => x(i) + ',' + y(key(h))).join(' ') + '"/>';
    const dots = H.map((h, i) => '<circle cx="' + x(i) + '" cy="' + y(key(h)) + '" r="3.5" fill="' + color + '"><title>' + full(h) + ': ' + key(h).toLocaleString('pt-BR') + '</title></circle>').join('');
    const last = vals[vals.length - 1], prev = vals[vals.length - 2], diff = last - prev;
    const pct = prev ? ' (' + (diff < 0 ? '−' : '+') + (Math.round(Math.abs(diff) / prev * 1000) / 10).toLocaleString('pt-BR') + '%)' : '';
    // menos achados é sempre melhor: queda em verde, alta em vermelho
    const delta = diff === 0 ? 'igual à última análise' : (diff < 0 ? '▼ ' : '▲ ') + Math.abs(diff).toLocaleString('pt-BR') + pct + ' desde a última análise';
    return '<div><div class="kpi-label">' + title + '</div><div class="trend-head"><span class="kpi">' + last.toLocaleString('pt-BR') + '</span><span class="delta ' + (diff === 0 ? '' : diff < 0 ? 'good' : 'bad') + '">' + delta + '</span></div>' +
      '<svg viewBox="0 0 ' + W + ' ' + Hh + '" width="100%" role="img" aria-label="' + title + ' ao longo das análises">' + ticks + labels + line + dots + '</svg></div>';
  };
  $('trend').innerHTML = '<div class="trend-grid">' +
    chart('Total de achados', h => h.total, 'var(--accent)') +
    chart('Bloqueantes + críticos', h => h.bySeverity.blocker + h.bySeverity.critical, 'var(--critical)') +
    '</div>';
}

// ---- por onde começar (hotspots) ----
const HS = D.hotspots;
if (!HS || !HS.hotspots.length) $('hotPanel').style.display = 'none';
else {
  $('hotSub').textContent = 'Arquivos que mais mudam, mais recebem correções e acumulam achados, nos últimos ' + HS.months + ' meses (' + HS.events + ' entregas). Mexer neles primeiro dá o maior retorno. Clique no arquivo para ver os achados dele.';
  const top = HS.hotspots[0].score || 1;
  $('hotRows').innerHTML = HS.hotspots.map((h, i) => '<tr><td class="rank">' + (i + 1) + '</td><td class="file" data-file="' + esc(h.file) + '">' + esc(h.file) + '</td>' +
    '<td><div class="score"><i style="width:' + Math.max(4, Math.round(h.score / top * 70)) + 'px"></i>' + fmt(h.score) + '</div></td>' +
    '<td class="why">' + esc(h.reasons.join(' · ')) + ' · última mudança ' + new Date(h.lastChange).toLocaleDateString('pt-BR') + '</td></tr>').join('');
  document.querySelectorAll('.hot .file').forEach(td => td.onclick = () => {
    $('q').value = td.dataset.file; $('onlyNew').checked = false; render();
    $('findingsPanel').scrollIntoView({ behavior: 'smooth' });
  });
  const parts = [];
  if (HS.ticketAdoption != null) parts.push('Entregas dos últimos 90 dias que citam o chamado: <b>' + fmt(HS.ticketAdoption) + '%</b> de ' + HS.recentEvents + '. Quanto mais citarem, mais preciso fica o ranking.');
  if (HS.shallow) parts.push('⚠ Clone raso: histórico incompleto.');
  $('adopt').innerHTML = parts.join(' ');
}

// ---- filtros e tabela ----
const cats = [...new Set(F.map(f => f.category))], tools = [...new Set(F.map(f => f.tool))];
$('cat').innerHTML += cats.map(c => '<option value="' + c + '">' + (CAT_PT[c] || c) + '</option>').join('');
$('tool').innerHTML += tools.map(t => '<option>' + esc(t) + '</option>').join('');
$('sevChips').innerHTML = SEV.map(s => '<label class="chip"><input type="checkbox" data-sev="' + s + '" checked><i class="dot" style="background:var(--' + s + ')"></i>' + SEV_PT[s] + '</label>').join(' ');
if (D.gate.newCodeOnly) $('onlyNew').checked = true; else $('onlyNew').parentElement.style.display = 'none';

function md(text) {
  // markdown mínimo e seguro: escapa tudo, depois formata blocos de código, negrito e código inline
  const parts = String(text).split(/\`\`\`[\\w-]*\\n?/);
  return parts.map((p, i) => i % 2 ? '<pre>' + esc(p.replace(/\\n$/, '')) + '</pre>'
    : esc(p).replace(/\\*\\*(.+?)\\*\\*/g, '<b>$1</b>').replace(/\`([^\`]+)\`/g, '<code>$1</code>').replace(/\\n/g, '<br>')).join('');
}

let open = null;
function render() {
  const q = $('q').value.toLowerCase(), cat = $('cat').value, tool = $('tool').value, onlyNew = $('onlyNew').checked;
  const sevs = new Set([...document.querySelectorAll('[data-sev]')].filter(c => c.checked).map(c => c.dataset.sev));
  const list = F.filter(f => sevs.has(f.severity) && (!cat || f.category === cat) && (!tool || f.tool === tool) && (!onlyNew || f.isNew !== false)
    && (!q || (f.file + ' ' + f.ruleId + ' ' + f.message + (f.fragile ? ' padrão frágil' : '')).toLowerCase().includes(q)));
  $('count').textContent = list.length + ' de ' + F.length;
  const shown = list.slice(0, 1500);
  $('rows').innerHTML = shown.length ? shown.map((f, i) => {
    const ex = D.explanations[f.fingerprint];
    let html = '<tr class="row" data-i="' + i + '"><td><span class="sev" style="color:var(--' + f.severity + ')"' + (f.why ? ' title="' + esc(f.why) + '"' : '') + '>' + SEV_PT[f.severity] + '</span></td>' +
      '<td><div class="msg">' + esc(f.message) + '</div>' + (f.isNew === true ? '<span class="tag">novo</span>' : '') +
      (f.fragile ? '<span class="tag frag" title="Funciona hoje, mas quebra fácil com uma mudança. Não barra o gate.">padrão frágil</span>'
        : (f.category === 'bug' && (f.severity === 'blocker' || f.severity === 'critical') ? '<span class="tag likely" title="Comportamento errado provável em tempo de execução">bug provável</span>' : '')) +
      (ex ? '<span class="tag ai">IA</span>' : '') +
      '<div class="rule">' + esc(f.ruleId) + ' · ' + (CAT_PT[f.category] || f.category) + ' · ' + esc(f.tool) + (f.alsoReportedBy ? ' (+' + esc(f.alsoReportedBy.join(', ')) + ')' : '') + '</div></td>' +
      '<td class="file">' + esc(f.file) + ':' + f.line + '</td></tr>';
    if (open === f.fingerprint + ':' + f.line) {
      const long = f.message.length > 220;
      html += '<tr class="detail"><td></td><td colspan="2">' +
        (long ? '<p class="full">' + esc(f.message) + '</p>' : '') +
        (f.why ? '<p class="sub">Por que ' + SEV_PT[f.severity] + ': ' + esc(f.why) + '</p>' : '') +
        (f.details && f.details.length ? '<ul>' + f.details.map(d => '<li>' + esc(d).replace(/https?:\\/\\/[^\\s<]+/g, u => '<a href="' + u + '" target="_blank" rel="noopener">' + u + '</a>') + '</li>').join('') + '</ul>' : '') +
        (ex ? md(ex.text) + '<div class="rule">explicação: ' + esc(ex.model) + '</div>' : '<span class="sub">Sem explicação de IA (rode <code>farol explain</code>).</span>') +
        (f.helpUri ? '<p><a href="' + esc(f.helpUri) + '" target="_blank" rel="noopener">Documentação da regra ↗</a></p>' : '') +
        '<div class="rule">fingerprint ' + esc(f.fingerprint) + '</div></td></tr>';
    }
    return html;
  }).join('') : '<tr><td colspan="3" class="empty">Nada com esses filtros. 🎉</td></tr>';
  document.querySelectorAll('tr.row').forEach(tr => tr.onclick = () => {
    const f = shown[+tr.dataset.i]; const key = f.fingerprint + ':' + f.line;
    open = open === key ? null : key; render();
  });
}
['q','cat','tool','onlyNew'].forEach(id => $(id).addEventListener('input', render));
document.querySelectorAll('[data-sev]').forEach(c => c.addEventListener('change', render));
render();

if (D.warnings.length) $('warns').innerHTML = D.warnings.map(w => '<li><b>' + esc(w.tool) + '</b>: ' + esc(w.message) + '</li>').join('');
else $('warnPanel').style.display = 'none';
</script>
</body>
</html>`;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
