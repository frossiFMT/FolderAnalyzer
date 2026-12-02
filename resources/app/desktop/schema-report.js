'use strict';

const REASONS = Object.freeze({
    MISSING_FOLDER: 'Cartella diretta "50. Schema" mancante.',
    MISSING_DIRECT_FILE: 'Nessun file PDF o SCH presente direttamente in "50. Schema".'
});

function clean(value) {
    return String(value == null ? '' : value).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}
function relative(parts) { return parts.map(clean).filter(Boolean).join('/'); }
function directSchemaFiles(node) {
    return (node && Array.isArray(node.containedFiles) ? node.containedFiles : []).filter(name => /\.(?:pdf|sch)$/i.test(name));
}
function createSchemaReport(jobs, Core) {
    const entries = [];
    let inspected = 0;
    for (const job of jobs) {
        const root = Core.parseJobRootName(job.name);
        for (const name of Object.keys(job.tree.children).sort((a, b) => a.localeCompare(b, 'it-IT'))) {
            const parsed = Core.parseSubjobName(name);
            if (!parsed || !root || parsed.code !== root.code) continue;
            inspected++;
            const subjob = job.tree.children[name], schema = subjob.children['50. Schema'];
            if (!schema) entries.push({ job: clean(job.name), subjob: clean(name), relativePath: relative([job.name, name, '50. Schema']), code: 'MISSING_FOLDER', reason: REASONS.MISSING_FOLDER });
            else if (!directSchemaFiles(schema).length) entries.push({ job: clean(job.name), subjob: clean(name), relativePath: relative([job.name, name, '50. Schema']), code: 'MISSING_DIRECT_FILE', reason: REASONS.MISSING_DIRECT_FILE });
        }
    }
    return { version: 1, criteria: { folderName: '50. Schema', validExtensions: ['.pdf', '.sch'], directFilesOnly: true }, inspected, anomalyCount: entries.length, entries };
}
function schemaReportToText(report) {
    const lines = [
        'FolderAnalyzer - Report 50. Schema', '',
        'Criterio: ogni sottocommessa deve contenere, direttamente nella cartella "50. Schema", almeno un file con estensione .pdf o .sch. Il controllo non considera i file nelle sottocartelle.',
        `Sottocommesse controllate: ${Number(report.inspected) || 0}`,
        `Anomalie: ${Number(report.anomalyCount) || 0}`, ''
    ];
    if (!report.entries || !report.entries.length) lines.push('Nessuna anomalia rilevata.');
    else {
        lines.push('Elenco anomalie:');
        report.entries.forEach((entry, index) => lines.push(`${index + 1}. ${clean(entry.relativePath)} - ${clean(entry.reason)}`));
    }
    return lines.join('\r\n') + '\r\n';
}

module.exports = { createSchemaReport, schemaReportToText, REASONS };
