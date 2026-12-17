import type { HistoryEntry } from '../history.js';
import type { Finding } from '../types.js';
import type { GateResult } from '../gate.js';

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
.count{color:var(--muted);font-size:12px;margin-left:auto}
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
<section class="panel">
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
const CAT_PT = {bug:'Bug',vulnerability:'Vulnerabilidade','code-smell':'Code smell',duplication:'Duplicação',dependency:'Dependência',coverage:'Cobertura'};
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

// ---- tendência ----
const H = D.history;
if (H.length < 2) { $('trend').innerHTML = '<div class="empty">O gráfico aparece a partir da segunda análise.</div>'; }
else {
  const W = 1100, Hh = 170, P = {l:36, r:12, t:10, b:24};
  const max = Math.max(1, ...H.map(h => h.total));
  const x = i => P.l + (i / (H.length - 1)) * (W - P.l - P.r);
  const y = v => P.t + (1 - v / max) * (Hh - P.t - P.b);
  const line = (key, color) => '<polyline fill="none" stroke="' + color + '" stroke-width="2" points="' + H.map((h, i) => x(i) + ',' + y(key(h))).join(' ') + '"/>' +
    H.map((h, i) => '<circle cx="' + x(i) + '" cy="' + y(key(h)) + '" r="3" fill="' + color + '"><title>' + new Date(h.date).toLocaleDateString('pt-BR') + (h.commit ? ' · ' + h.commit : '') + ': ' + key(h) + '</title></circle>').join('');
  const ticks = [0, Math.round(max / 2), max].map(v => '<text x="' + (P.l - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + '</text><line x1="' + P.l + '" x2="' + (W - P.r) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--line)"/>').join('');
  const labels = [0, H.length - 1].map(i => '<text x="' + x(i) + '" y="' + (Hh - 6) + '" text-anchor="' + (i ? 'end' : 'start') + '">' + new Date(H[i].date).toLocaleDateString('pt-BR') + '</text>').join('');
  $('trend').innerHTML = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" width="100%" role="img" aria-label="Evolução dos achados">' + ticks + labels +
    line(h => h.total, 'var(--accent)') + line(h => h.bySeverity.blocker + h.bySeverity.critical, 'var(--critical)') + '</svg>' +
    '<div class="legend"><span><i class="dot" style="background:var(--accent)"></i>Total</span><span><i class="dot" style="background:var(--critical)"></i>Bloqueantes + críticos</span></div>';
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
    && (!q || (f.file + ' ' + f.ruleId + ' ' + f.message).toLowerCase().includes(q)));
  $('count').textContent = list.length + ' de ' + F.length;
  const shown = list.slice(0, 1500);
  $('rows').innerHTML = shown.length ? shown.map((f, i) => {
    const ex = D.explanations[f.fingerprint];
    let html = '<tr class="row" data-i="' + i + '"><td><span class="sev" style="color:var(--' + f.severity + ')">' + SEV_PT[f.severity] + '</span></td>' +
      '<td><div class="msg">' + esc(f.message) + '</div>' + (f.isNew === true ? '<span class="tag">novo</span>' : '') + (ex ? '<span class="tag ai">IA</span>' : '') +
      '<div class="rule">' + esc(f.ruleId) + ' · ' + (CAT_PT[f.category] || f.category) + ' · ' + esc(f.tool) + (f.alsoReportedBy ? ' (+' + esc(f.alsoReportedBy.join(', ')) + ')' : '') + '</div></td>' +
      '<td class="file">' + esc(f.file) + ':' + f.line + '</td></tr>';
    if (open === f.fingerprint + ':' + f.line) {
      const long = f.message.length > 220;
      html += '<tr class="detail"><td></td><td colspan="2">' +
        (long ? '<p class="full">' + esc(f.message) + '</p>' : '') +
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
