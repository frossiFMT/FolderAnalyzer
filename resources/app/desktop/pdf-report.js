'use strict';

// Complete analysis report (replaces the old "50. Schema" TXT report). buildReportHtml() turns
// the public analysis report -- the same data the app shows, ignored corrections and accepted
// warnings already removed by analysis-engine.js -- into a self-contained, printable HTML page;
// main.js renders it in a hidden window and saves it with webContents.printToPDF.
// Every value is HTML-escaped and the page carries no script: it is printed with JavaScript off.

const OBSOLETE_MASTER_ROLE = 'obsolete-master';

const SECTIONS = Object.freeze([
    { key: 'obsolete', title: 'Presente e non necessaria – da togliere', note: 'Non conta nella conformità.' },
    { key: 'missing', title: 'Cartelle mancanti' },
    { key: 'extra', title: 'Elementi extra da verificare' },
    { key: 'rename-suggested', title: 'Rinomine proposte' },
    { key: 'content-warning', title: 'Avvisi sui file' }
]);

function esc(value) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function num(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; }

function jobScore(job) {
    const metrics = job.metrics || {};
    const score = Number(metrics.score);
    if (Number.isFinite(score)) return score;
    const total = num(metrics.total);
    return total ? Math.round(num(metrics.match) * 100 / total) : 100;
}

function segments(entry) {
    if (entry.status === 'missing') return entry.expectedPathSegments || entry.fixPathSegments || [];
    return entry.actualPathSegments || entry.pathSegments || [];
}

function relPath(entry) {
    const parts = segments(entry);
    return Array.isArray(parts) && parts.length ? parts.join('\\') : '(cartella commessa)';
}

function sectionOf(entry) {
    if (entry.role === OBSOLETE_MASTER_ROLE) return 'obsolete';
    return entry.status;
}

// Extra folders: only the top-level ones get a row; their subfolders and files are summarised
// in the same row (the app groups them the same way). Linear in the number of entries.
function extraRows(entries) {
    const keyOf = parts => parts.join('\u0000');
    const byKey = new Map(entries.map(e => [keyOf(segments(e)), e]));
    const groups = new Map();
    for (const entry of entries) {
        const parts = segments(entry);
        let topKey = keyOf(parts);
        for (let i = 1; i < parts.length; i++) { const k = keyOf(parts.slice(0, i)); if (byKey.has(k)) { topKey = k; break; } }
        if (!groups.has(topKey)) groups.set(topKey, { top: byKey.get(topKey), sub: 0, files: 0 });
        const group = groups.get(topKey);
        if (entry !== group.top) group.sub++;
        group.files += Array.isArray(entry.containedFiles) ? entry.containedFiles.length : 0;
    }
    return Array.from(groups.values()).map(({ top, sub, files }) => {
        const parts = [];
        if (sub) parts.push(sub + (sub === 1 ? ' sottocartella' : ' sottocartelle'));
        parts.push(files + ' file in totale');
        const direct = Array.isArray(top.containedFiles) ? top.containedFiles : [];
        return { path: relPath(top), detail: parts.join(' · '), files: direct.slice(0, 20), moreFiles: Math.max(0, direct.length - 20) };
    }).sort((a, b) => a.path.localeCompare(b.path, 'it-IT'));
}

function rowsFor(key, entries) {
    if (key === 'obsolete' || key === 'extra') return extraRows(entries);
    return entries.map(entry => {
        if (key === 'rename-suggested') return { path: relPath(entry), detail: 'Nuovo nome: ' + (entry.renameTo || entry.expectedName || '—') };
        if (key === 'content-warning') {
            const files = Array.isArray(entry.files) ? entry.files.map(f => f && f.name).filter(Boolean) : [];
            return { path: relPath(entry), detail: entry.detail || 'Contenuto file da verificare', files: files.slice(0, 50), moreFiles: Math.max(0, files.length - 50) };
        }
        return { path: relPath(entry), detail: 'Cartella mancante' };
    }).sort((a, b) => a.path.localeCompare(b.path, 'it-IT'));
}

function renderRows(rows) {
    return rows.map(row => {
        let files = '';
        if (row.files && row.files.length) {
            files = '<ul class="files">' + row.files.map(f => '<li>' + esc(f) + '</li>').join('') +
                (row.moreFiles ? '<li class="more">… e altri ' + row.moreFiles + ' file</li>' : '') + '</ul>';
        }
        return '<tr><td class="path">' + esc(row.path) + files + '</td><td>' + esc(row.detail) + '</td></tr>';
    }).join('');
}

function renderJob(job) {
    const metrics = job.metrics || {};
    const score = jobScore(job);
    const entries = Array.isArray(job.entries) ? job.entries : [];
    const compliant = score === 100;
    let body = '';
    for (const section of SECTIONS) {
        const list = entries.filter(e => sectionOf(e) === section.key);
        if (!list.length) continue;
        const rows = rowsFor(section.key, list);
        body += '<h3>' + esc(section.title) + ' <span class="count">(' + rows.length + ')</span></h3>' +
            (section.note ? '<p class="note">' + esc(section.note) + '</p>' : '') +
            '<table class="list"><thead><tr><th>Percorso</th><th>Dettaglio</th></tr></thead><tbody>' + renderRows(rows) + '</tbody></table>';
    }
    if (!body) body = '<p class="ok-text">Nessuna anomalia rilevata.</p>';
    return '<section class="job' + (compliant ? ' compliant' : '') + '">' +
        '<h2>' + esc(job.rootName) + ' <span class="score">' + score + '%</span></h2>' +
        '<p class="metrics">Conformi ' + num(metrics.match) + ' · Mancanti ' + num(metrics.missing) + ' · Extra ' + num(metrics.extra) +
        ' · Rinomina ' + num(metrics.renameSuggested) + ' · Avvisi file ' + num(metrics.contentWarnings) +
        (num(metrics.obsolete) ? ' · Da togliere ' + num(metrics.obsolete) : '') + '</p>' +
        (job.alignmentUnavailable ? '<p class="note">Allineamento automatico non disponibile per questa commessa.</p>' : '') +
        body + '</section>';
}

function buildReportHtml(report, meta = {}) {
    const jobs = Array.isArray(report && report.jobs) ? report.jobs : [];
    const when = meta.date instanceof Date ? meta.date : new Date();
    const dateText = when.toLocaleString('it-IT', { dateStyle: 'long', timeStyle: 'short' });
    const compliantJobs = jobs.filter(job => jobScore(job) === 100).length;
    const summaryRows = jobs.map(job => {
        const m = job.metrics || {}, score = jobScore(job);
        return '<tr class="' + (score === 100 ? 'compliant' : '') + '"><td>' + esc(job.rootName) + '</td><td class="n score">' + score + '%</td><td class="n">' + num(m.missing) +
            '</td><td class="n">' + num(m.extra) + '</td><td class="n">' + num(m.renameSuggested) + '</td><td class="n">' + num(m.contentWarnings) + '</td><td class="n">' + num(m.obsolete) + '</td></tr>';
    }).join('');
    return '<!DOCTYPE html><html lang="it"><head><meta charset="utf-8">' +
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
        '<title>Report FolderAnalyzer</title><style>' + CSS + '</style></head><body>' +
        '<header><div class="brand">FMT · FolderAnalyzer</div><h1>Report analisi cartelle</h1>' +
        '<p class="meta">' + esc(dateText) +
        (meta.targetName ? ' · Cartella analizzata: <b>' + esc(meta.targetName) + '</b>' : '') +
        (meta.templateName ? ' · Template: <b>' + esc(meta.templateName) + '</b>' : '') + '</p>' +
        (meta.provisional ? '<p class="warn">Nell’app erano presenti modifiche non ancora ricalcolate: il report riporta i risultati dell’ultima analisi.</p>' : '') +
        '</header>' +
        '<h2 class="section">Riepilogo</h2><p class="meta">Commesse: ' + jobs.length + ' · Conformi al 100%: ' + compliantJobs + '</p>' +
        '<table class="summary"><thead><tr><th>Commessa</th><th>Conformità</th><th>Mancanti</th><th>Extra</th><th>Rinomina</th><th>Avvisi file</th><th>Da togliere</th></tr></thead><tbody>' +
        summaryRows + '</tbody></table>' +
        jobs.map(renderJob).join('') +
        '</body></html>';
}

const CSS = [
    '@page { size: A4; margin: 14mm 12mm; }',
    'body { font-family: "Segoe UI", Arial, sans-serif; color: #1f2937; font-size: 9.5pt; }',
    'header { border-bottom: 3px solid #d81f27; padding-bottom: 6px; margin-bottom: 10px; }',
    '.brand { color: #d81f27; font-weight: 800; letter-spacing: .08em; font-size: 8pt; text-transform: uppercase; }',
    'h1 { margin: 2px 0 4px; font-size: 17pt; }',
    'h2 { font-size: 12.5pt; margin: 0 0 4px; }',
    'h2.section { margin-top: 10px; }',
    'h3 { font-size: 10pt; margin: 10px 0 3px; color: #374151; }',
    '.meta { color: #4b5563; margin: 2px 0; }',
    '.warn { background: #fff7ed; border: 1px solid #f5c59a; color: #9a3412; padding: 4px 6px; border-radius: 4px; }',
    '.note { color: #6b7280; font-style: italic; margin: 0 0 3px; }',
    '.count { color: #6b7280; font-weight: 400; }',
    'table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }',
    'th, td { border: 1px solid #e5e7eb; padding: 3px 5px; text-align: left; vertical-align: top; }',
    'th { background: #f3f4f6; font-size: 8.5pt; }',
    'td.n { text-align: center; width: 9%; }',
    'tr { page-break-inside: avoid; }',
    'table.summary tr.compliant td { background: #ecfdf5; }',
    'td.score { font-weight: 700; color: #b91c1c; }',
    'h2 .score { float: right; color: #b91c1c; }',
    'table.summary tr.compliant td.score, .job.compliant h2 .score { color: #047857; }',
    '.job { border: 1px solid #f1c4c6; border-left: 5px solid #d81f27; border-radius: 6px; padding: 8px 10px; margin-top: 12px; page-break-inside: auto; }',
    '.job.compliant { border-color: #86d4b4; border-left-color: #047857; background: #f6fefb; }',
    '.path { font-family: Consolas, "Courier New", monospace; font-size: 8.5pt; width: 58%; word-break: break-word; }',
    'ul.files { margin: 2px 0 0 14px; padding: 0; color: #4b5563; font-family: "Segoe UI", Arial, sans-serif; }',
    'ul.files li.more { list-style: none; font-style: italic; }',
    '.ok-text { color: #047857; font-weight: 600; }'
].join('\n');

module.exports = { buildReportHtml };
