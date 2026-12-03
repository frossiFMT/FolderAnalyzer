(function (root, factory) {
    'use strict';
    var exported = factory();
    if (typeof module === 'object' && module.exports) module.exports = exported;
    else root.FolderAnalyzerDesktopRenderer = exported;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
    function text(element, value) { if (element) element.textContent = String(value); }
    function hidden(element, value) { if (element) element.classList.toggle('hidden', value); }
    function percentage(total, completed, failed) { return total > 0 ? Math.min(100, Math.round(((completed || 0) + (failed || 0)) * 100 / total)) : 0; }
    function seconds(ms) { return ms < 10000 ? (ms / 1000).toFixed(1) + ' s' : Math.round(ms / 1000) + ' s'; }
    function eta(value) { return Number.isFinite(value) && value >= 0 ? seconds(value) : 'Non disponibile'; }
    // NOTE on the UNC-path branch (\\\\\\\\, i.e. 4 literal backslash characters): JSON.stringify
    // escapes every single backslash in a string as TWO backslash characters, so a genuine UNC
    // prefix (2 raw backslashes, e.g. "\\server\share") becomes 4 backslash characters in the
    // JSON text -- while an ordinary relative path using "\" as its segment separator (1 raw
    // backslash per separator, e.g. "40. Display\BITMAPS", used throughout this renderer, now
    // including live scan progress paths) becomes only 2. Matching on 2 (as an earlier version
    // of this pattern did) flagged every such ordinary relative path as unsafe and silently
    // dropped it -- requiring 4 catches real UNC paths without that false positive.
    // Guard on everything the main process sends back: no internal token/id FIELDS and no
    // absolute path in any string (drive "X:\" anywhere -- ':' can't appear in a Windows name --
    // or a UNC "\\" double backslash). Walks the value instead of regex-matching its JSON, so a
    // real folder or file name containing words like "process"/"require"/"nonce" (common in a
    // large archive) no longer makes a whole analysis fail with UNSAFE_RENDERER_RESULT.
    var UNSAFE_KEYS = { roottoken: 1, nativetoken: 1, operationid: 1, nonce: 1, selectionid: 1 };
    function publicSafe(value) {
        var stack = [value];
        while (stack.length) {
            var current = stack.pop();
            if (typeof current === 'string') { if (/[A-Za-z]:\\|\\\\/.test(current)) return false; continue; }
            if (!current || typeof current !== 'object') continue;
            if (Array.isArray(current)) { for (var i = 0; i < current.length; i++) stack.push(current[i]); continue; }
            var keys = Object.keys(current);
            for (var k = 0; k < keys.length; k++) {
                if (UNSAFE_KEYS[keys[k].toLowerCase()]) return false;
                stack.push(current[keys[k]]);
            }
        }
        return true;
    }
    function errorMessage(error) {
        // Errors thrown synchronously by an ipcMain.handle() reach the renderer without .code,
        // only as "Error invoking remote method '...': Error: CODE" -- recover the code from there.
        var code = error && error.code;
        if (!code && error && error.message) { var match = String(error.message).match(/([A-Z][A-Z0-9_]{2,63})\s*$/); if (match) code = match[1]; }
        code = code || 'OPERATION_FAILED';
        var messages = {
            DIRECTORY_ENTRY_LIMIT_512: 'oltre 512 elementi; analisi interrotta senza modifiche',
            SCAN_ENTRY_LIMIT: 'L’analisi supera il limite globale; analisi interrotta senza modifiche.',
            PLAN_JOB_STEP_LIMIT: 'Una commessa supera 512 modifiche; allineamento interrotto senza modifiche.',
            DESTINATION_EXISTS: 'Collisione: esiste già un elemento con il nome di destinazione. Nessun elemento è stato sovrascritto.',
            ACCESS_DENIED: 'Windows non consente l’accesso richiesto. Verifica i permessi e riprova.',
            ATOMIC_CAPABILITY_UNAVAILABLE: 'La radice non offre le primitive atomiche no-replace richieste. Allineamento interrotto senza modifiche.',
            UNSAFE_ENTRY_NAME: 'Una cartella o un file nella struttura ha un nome che Windows non gestisce in modo sicuro: termina con uno spazio o un punto, oppure è un nome riservato (CON, PRN, AUX, NUL, COM1-9, LPT1-9). Individua e rinomina l’elemento nel percorso reale, poi ripeti l’analisi.',
            ROOT_RENAME_REQUIRES_CONTAINER: 'La cartella della commessa è quella selezionata: per rinominarla seleziona come destinazione la cartella che la contiene, oppure rinominala in Esplora risorse.',
            SOURCE_IDENTITY_MISMATCH: 'La cartella è cambiata dopo l’analisi. Esegui di nuovo l’analisi.',
            REPARSE_POINT_REJECTED: 'Collegamenti e junction non vengono eliminati per sicurezza.',
            EBUSY: 'Un file è in uso da un altro programma. Chiudilo e riprova.',
            EPERM: 'Permessi insufficienti o file in uso: elemento non eliminato.',
            EACCES: 'Accesso negato: elemento non eliminato.',
            ENOTEMPTY: 'La cartella non è stata svuotata completamente (file in uso?).',
            STALE_ANALYSIS_SESSION: 'Le selezioni sono cambiate. Esegui di nuovo l’analisi prima dell’allineamento.',
            STALE_JOB_SELECTION: 'Questa commessa non può essere allineata: durante l’analisi la verifica di identità delle sue cartelle non è riuscita (probabile anomalia del componente nativo). Il confronto è comunque disponibile; le altre commesse non sono influenzate.',
            IPC_SHUTTING_DOWN: 'L’applicazione si sta chiudendo. La richiesta non può iniziare.',
            OPEN_FOLDER_FAILED: 'Non è stato possibile aprire la cartella in Esplora risorse. Potrebbe essere stata spostata o rinominata: esegui di nuovo l’analisi.',
            OPEN_FOLDER_UNAVAILABLE: 'Questa versione dell’app non può aprire cartelle in Esplora risorse.',
            INVALID_PLC_FILENAME: 'Il nuovo nome del file PLC non rispetta la regola: deve iniziare con il codice commessa e contenere una data nel formato YYYY-MM-DD. Nessun file è stato rinominato.',
            NO_FILES_TO_MOVE: 'La cartella non contiene file o sottocartelle da spostare. Esegui di nuovo l’analisi.',
            INVALID_SCHEMA_FILENAME: 'Il nuovo nome del file in 50. Schema deve terminare con .pdf, .sch o .sh. Nessun file è stato rinominato.'
        };
        return messages[code] || 'L’operazione non è riuscita. Codice: ' + code + '.';
    }
    function createDesktopRenderer(api, documentObject, clock) {
        if (!api || !documentObject) throw new TypeError('desktop renderer');
        var required = ['select', 'analyze', 'align', 'cancel', 'subscribeProgress'];
        if (!required.every(function (name) { return typeof api[name] === 'function'; })) throw new TypeError('desktop API');
        var doc = documentObject, now = clock || Date.now;
        var state = { selections: { template: null, target: null }, analysis: null, activeJobIndex: 0, canAlign: false, active: null, generation: 0, startedAt: 0, unsubscribe: null, filter: 'issues', search: '' };
        var byId = function (id) { return doc.getElementById(id); };
        function message(type, value) { var el = byId('analyzer-message'); if (!el) return; el.className = 'message ' + type; el.setAttribute('role', type === 'error' ? 'alert' : 'status'); text(el, value); }
        function ready() { return !!(state.selections.template && state.selections.target); }
        function lock(active) {
            // Modal "please wait" while anything runs (operations and the re-analysis after them).
            var overlay = byId('busy-overlay');
            if (overlay) {
                hidden(overlay, !active);
                if (active) { text(byId('busy-title'), state.active === 'analysis' ? (state.recalc ? 'Ricalcolo della conformità in corso…' : 'Calcolo della conformità in corso…') : 'Operazione in corso…'); text(byId('busy-detail'), 'Attendere il completamento.'); }
            }
            ['select-template', 'select-target'].forEach(function (id) { var el = byId(id); if (el) el.disabled = !!active; });
            var analyze = byId('analyze-all-folders'); if (analyze) analyze.disabled = !!active || !ready();
            ['align-folders', 'align-all-folders'].forEach(function (id) { var el = byId(id); if (el) el.disabled = !!active || !state.canAlign; });
            var cancel = byId('cancel-operation'); if (cancel) cancel.disabled = !active;
        }
        function renderProgress(progress) {
            if (!state.active || !progress || progress.mode !== state.active) return;
            var busyDetail = byId('busy-detail');
            if (busyDetail) { var counter = progress.total ? ' (' + ((Number(progress.completed) || 0) + (Number(progress.failed) || 0)) + '/' + progress.total + ')' : ((Number(progress.completed) || 0) ? ' (' + Number(progress.completed) + ' elementi letti)' : ''); text(busyDetail, (progress.activity || 'Attendere il completamento.') + counter); }
            var prefix = state.active === 'alignment' ? 'alignment-progress' : 'scan-progress';
            hidden(byId(prefix), false);
            text(byId(prefix + '-title'), state.active === 'alignment' ? 'Allineamento' : 'Analisi in sola lettura');
            text(byId(prefix + '-elapsed'), seconds(Number(progress.elapsedMs) || now() - state.startedAt));
            text(byId(prefix + '-total'), progress.total == null ? '—' : progress.total);
            text(byId(prefix + '-completed'), Number(progress.completed) || 0); text(byId(prefix + '-failed'), Number(progress.failed) || 0);
            text(byId(prefix + '-current'), progress.active || progress.current || '—'); text(byId(prefix + '-eta'), eta(progress.etaMs));
            text(byId(prefix + '-status'), progress.activity || 'Operazione in corso.');
            // total is genuinely unknown during the scan phase (a directory listing streams in
            // one entry at a time over the network share -- counting it ahead of time would
            // mean scanning it twice, doubling the exact wait this is meant to shorten). A
            // fixed scaleX(0) for that whole phase is what left the bar looking frozen even
            // once per-entry progress started arriving, so an unknown total switches the bar
            // into an indeterminate (sliding) visual instead of pinning it to 0%; a known total
            // (per-job alignment/comparison) still renders the real, determinate percentage.
            var total = Number(progress.total), indeterminate = progress.total == null;
            var percent = indeterminate ? 0 : percentage(total, Number(progress.completed), Number(progress.failed));
            var track = byId(prefix + '-track'); if (track) { track.setAttribute('aria-valuenow', String(percent)); track.setAttribute('aria-valuetext', progress.activity || 'Operazione in corso'); }
            var value = byId(prefix + '-value'); if (value) value.style.transform = indeterminate ? '' : ('scaleX(' + (percent / 100) + ')');
            var panel = byId(prefix); if (panel) { panel.classList.remove('complete', 'failed', 'cancelled'); panel.classList.add('running'); panel.classList.toggle('indeterminate', indeterminate); }
        }
        function finishProgress(mode, result) {
            var panel = byId(mode === 'alignment' ? 'alignment-progress' : 'scan-progress'); if (!panel || !result) return;
            panel.classList.remove('running', 'complete', 'failed', 'cancelled', 'warning', 'indeterminate');
            var terminal = result.status === 'cancelled' ? 'cancelled' : (result.status === 'failed' || Number(result.failed) ? 'failed' : 'complete');
            panel.classList.add(terminal); if (mode === 'alignment' && (Number(result.conflicts) || terminal !== 'complete')) panel.classList.add('warning');
            var prefix = mode === 'alignment' ? 'alignment-progress' : 'scan-progress', total = Number(result.total), percent = percentage(total, Number(result.completed), Number(result.failed));
            var track = byId(prefix + '-track'); if (track) track.setAttribute('aria-valuenow', String(percent));
            var value = byId(prefix + '-value'); if (value) value.style.transform = 'scaleX(' + (percent / 100) + ')';
        }
        function appendCell(row, label, value, className) { var cell = doc.createElement('td'); cell.setAttribute('data-label', label); if (className) cell.className = className; text(cell, value); row.appendChild(cell); return cell; }
        function entryPath(job, entry, reportMode) {
            var parts = entry.actualPathSegments || entry.expectedPathSegments || entry.pathSegments || [];
            if (entry.role === 'root' && !parts.length) return job.rootName;
            var relative = Array.isArray(parts) && parts.length ? parts.join('\\') : (entry.name || entry.actualName || entry.expectedName || '—');
            return reportMode === 'container' ? job.rootName + (relative === job.rootName ? '' : '\\' + relative) : relative;
        }
        // Leftover "_C0xxx-xx Master Directory Macchina" inside a job (core.js, role
        // 'obsolete-master'): an extra that must be removed but does not count for conformità.
        function isObsoleteMaster(entry) { return !!entry && entry.role === 'obsolete-master'; }
        function statusLabel(entry) { return isObsoleteMaster(entry) ? 'da togliere' : String(entry.status || '—'); }
        function entryDetail(entry) {
            var labels = { match: 'Conforme', missing: 'Cartella mancante', extra: 'Elemento extra da verificare manualmente', 'rename-suggested': 'Rinomina proposta', 'content-warning': 'Contenuto file da verificare' };
            var detail = labels[entry.status] || entry.status || 'Esito';
            if (isObsoleteMaster(entry)) detail = 'Presente e non necessaria – da togliere (non conta nella conformità)';
            if (entry.renameTo) detail += ': ' + entry.renameTo;
            // HMI: nothing to rename in 40. Display, so the row says which file is missing.
            if (entry.contentRule === 'hmi-file' && entry.detail) detail += ' · ' + entry.detail;
            else if (entry.contentRule) detail += ' · avviso file: ' + entry.contentRule;
            // Direct files of an extra folder (core.js's appendExtraTree): flagged in the row so
            // they're not lost when the folder gets deleted; "Sposta file" moves them.
            if (entry.status === 'extra' && Array.isArray(entry.containedFiles) && entry.containedFiles.length) {
                detail += ' · contiene ' + entry.containedFiles.length + (entry.containedFiles.length === 1 ? ' file' : ' file');
            }
            return detail;
        }
        // "Cartella macchina" = a Cdddd-dd branch under the job root (core.js tags its own
        // root/rename entry and every entry inside it with role:'subjob'; the PLC/Schema
        // content-rule checks that run only inside such branches carry role:'content' instead,
        // since they're produced by a separate validation pass -- both belong here).
        // role:'subjob-manual-rename' is the same branch-root position, but for a name core.js
        // only recognized via its no-hyphen fallback (e.g. "C018701 ..." for "C0187-01 ...");
        // authoritative-planner.js deliberately never turns that one into an automatic move on
        // Allinea, so it's flagged distinctly here too. This whole grouping is purely
        // presentational (a client-side path-shape read, mirroring the same role tags core.js
        // already assigns) layered on top of the existing flat entries list; it changes nothing
        // about what was analyzed or how alignment acts on it.
        function isMachineFolderEntry(entry) { return !!entry && (entry.role === 'subjob' || entry.role === 'subjob-manual-rename' || entry.role === 'content'); }
        function isMachineFolderHeader(entry, parts) { return (entry.role === 'subjob' || entry.role === 'subjob-manual-rename') && parts.length === 1; }
        // Grouping key: fixPathSegments, not actualPathSegments -- core.js always fills
        // fixPathSegments with the REAL, current on-disk parent name (see its own comment on
        // makeEntry), while a 'missing' entry's actualPathSegments is null and its
        // expectedPathSegments describes the CANONICAL (already-renamed) location instead. For
        // a branch whose own name isn't yet canonical (subjob-manual-rename in particular), the
        // header (actualPathSegments) and its missing children (expectedPathSegments, absent
        // fixPathSegments here) would otherwise key off two different strings and split into
        // separate groups. fixPathSegments is consistently the real parent name for every entry
        // shape in this table (header, missing, extra, content-warning alike).
        function machineFolderGroupKey(entry) {
            var parts = entry.fixPathSegments || entry.actualPathSegments || entry.expectedPathSegments || entry.pathSegments || [];
            return parts.length ? parts[0] : null;
        }
        function machineFolderGroups(job) {
            var groups = [], byKey = {};
            (job && job.entries || []).forEach(function (entry) {
                if (!isMachineFolderEntry(entry)) return;
                var parts = entry.actualPathSegments || entry.expectedPathSegments || entry.pathSegments || [];
                var key = machineFolderGroupKey(entry);
                if (!key) return;
                var group = byKey[key];
                if (!group) { group = { key: key, header: null, issues: [] }; byKey[key] = group; groups.push(group); }
                // The branch's own root entry (a single-segment path) is the group's header --
                // its status carries the naming check against the job's code ("Rinomina
                // proposta" when the machine folder's name doesn't match what the job's code
                // implies). Everything else non-conforming inside the branch (missing children,
                // content-rule warnings) is listed as an issue.
                if (isMachineFolderHeader(entry, parts)) group.header = entry;
                else if (entry.status !== 'match') group.issues.push(entry);
            });
            groups.sort(function (a, b) { return a.key.localeCompare(b.key, 'it-IT'); });
            return groups;
        }
        function renderMachineFolders(job) {
            var panel = byId('machine-folders-panel'), list = byId('machine-folders-list'), countEl = byId('machine-folders-count');
            if (!panel || !list) return;
            var groups = machineFolderGroups(job);
            hidden(panel, groups.length === 0);
            while (list.firstChild) list.removeChild(list.firstChild);
            if (!groups.length) return;
            var withIssues = groups.filter(function (g) { return g.issues.length > 0 || (g.header && g.header.status !== 'match'); });
            text(countEl, withIssues.length + ' con anomalie');
            groups.forEach(function (group) {
                var headerEntry = group.header, headerStatus = headerEntry ? headerEntry.status : 'match';
                var headerName = headerEntry ? (headerEntry.actualName || headerEntry.name || group.key) : group.key;
                var flagged = headerStatus !== 'match' || group.issues.length > 0;
                var card = doc.createElement('div'); card.className = 'machine-folder-group' + (flagged ? ' has-issues' : ' compliant');
                var heading = doc.createElement('div'); heading.className = 'machine-folder-group-heading';
                var title = doc.createElement('strong'); text(title, headerName); heading.appendChild(title);
                if (headerEntry && headerStatus !== 'match') {
                    var headerBadge = doc.createElement('span'); headerBadge.className = 'status-badge status-' + String(headerStatus);
                    text(headerBadge, entryDetail(headerEntry)); heading.appendChild(headerBadge);
                    appendIgnoreButton(heading, job, headerEntry);
                    // This specific naming problem (no hyphen between codice and numero) is
                    // never auto-renamed by "Allinea", unlike an ordinary subjob rename -- but,
                    // unlike before, the fix no longer has to happen by hand in Esplora risorse:
                    // a single confirmed click here calls the same 'rename-folder' manual action
                    // ipc-controller.js exposes, which re-derives the canonical target name
                    // itself from this same entry (headerEntry.renameTo) -- nothing typed by the
                    // user is ever trusted for the target, since there's exactly one correct
                    // answer once the code/numero are recognized.
                    if (headerEntry.role === 'subjob-manual-rename') {
                        var manualNote = doc.createElement('span'); manualNote.className = 'machine-folder-manual-note';
                        text(manualNote, 'Rinomina non automatica con “Allinea”: conferma qui sotto, oppure correggi a mano in Esplora risorse.');
                        heading.appendChild(manualNote);
                        if (headerEntry.renameTo && typeof api.manualAction === 'function') {
                            var renameFolderRow = doc.createElement('div'); renameFolderRow.className = 'machine-folder-rename-action';
                            var renameFolderLabel = doc.createElement('span'); renameFolderLabel.className = 'machine-folder-rename-target';
                            text(renameFolderLabel, 'Rinomina in “' + headerEntry.renameTo + '”');
                            var renameFolderButton = doc.createElement('button'); renameFolderButton.type = 'button'; renameFolderButton.className = 'button tiny secondary'; text(renameFolderButton, 'Rinomina cartella');
                            renameFolderButton.addEventListener('click', async function () {
                                var folderRelative = (headerEntry.actualPathSegments || []).join('\\');
                                if (!folderRelative) return;
                                var res = await runManualAction(job, 'rename-folder', { folderRelative: folderRelative });
                                if (res) await afterAction('Cartella rinominata in “' + headerEntry.renameTo + '”. Finché non ricalcoli, le righe al suo interno mostrano ancora il vecchio nome.', { jobId: job.jobId, update: function (entries) { return entries.map(function (e) { return e.status === 'rename-suggested' && (e.actualPathSegments || []).join('\\') === folderRelative ? Object.assign({}, e, { status: 'match' }) : e; }); } });
                            });
                            renameFolderRow.appendChild(renameFolderLabel); renameFolderRow.appendChild(renameFolderButton);
                            heading.appendChild(renameFolderRow);
                        }
                    }
                }
                var count = doc.createElement('span'); count.className = 'machine-folder-issue-count';
                text(count, group.issues.length ? (group.issues.length + (group.issues.length === 1 ? ' anomalia' : ' anomalie')) : 'Conforme');
                heading.appendChild(count);
                card.appendChild(heading);
                if (group.issues.length) {
                    var ul = doc.createElement('ul'); ul.className = 'machine-folder-issues';
                    group.issues.forEach(function (entry) {
                        var li = doc.createElement('li'), status = doc.createElement('span');
                        status.className = 'status-badge status-' + String(entry.status || 'unknown'); text(status, entry.status || '—');
                        var pathSpan = doc.createElement('span'); pathSpan.className = 'machine-folder-issue-path'; text(pathSpan, entryPath(job, entry, 'single'));
                        var detailSpan = doc.createElement('span'); detailSpan.className = 'machine-folder-issue-detail'; text(detailSpan, entryDetail(entry));
                        appendWarningCheckbox(li, job, entry);
                        li.appendChild(status); li.appendChild(pathSpan); li.appendChild(detailSpan);
                        appendIgnoreButton(li, job, entry);
                        appendFileRenameControls(li, job, entry);
                        ul.appendChild(li);
                    });
                    card.appendChild(ul);
                }
                list.appendChild(card);
            });
        }
        // Individual non-conforming PLC/Schema files (core.js's validateRequiredFiles) inside a
        // "Cartelle macchina" issue row -- one text field + "Rinomina" button per file, pre-filled
        // with the app's own editable suggestion (entry.files[].suggested) when it has one, or
        // the current filename otherwise. Renaming a file is never automatic on "Allinea" -- the
        // same manual-confirmation stance as the folder rename above -- but is now a single
        // confirmed in-app action (ipc-controller.js's 'rename-file') instead of Esplora risorse.
        function appendFileRenameControls(li, job, entry) {
            if (!job || entry.status !== 'content-warning' || !Array.isArray(entry.files) || !entry.files.length || typeof api.manualAction !== 'function') return;
            var folderRelative = (entry.actualPathSegments || []).join('\\');
            if (!folderRelative) return;
            var wrap = doc.createElement('ul'); wrap.className = 'machine-folder-file-list';
            entry.files.forEach(function (file) {
                if (!file || typeof file.name !== 'string' || !file.name) return;
                var row = doc.createElement('li'); row.className = 'machine-folder-file-row';
                var nameSpan = doc.createElement('span'); nameSpan.className = 'machine-folder-file-name'; text(nameSpan, file.name);
                var input = doc.createElement('input'); input.type = 'text'; input.className = 'machine-folder-file-input';
                // Empty field: the user types the new name freely (no automatic proposal -- it
                // was often wrong). The placeholder only recalls the folder's naming rule.
                input.value = ''; input.setAttribute('aria-label', 'Nuovo nome per ' + file.name);
                input.placeholder = entry.contentRule === 'plc-file' ? 'Scrivi il nuovo nome (es. ' + (job.code || 'C0000') + '01-00001 PLC+HMI 2026-12-03 Rossi.zap16)' : (entry.contentRule === 'schema-file' ? 'Scrivi il nuovo nome (.pdf, .sch o .sh)' : 'Scrivi il nuovo nome');
                input.title = 'Nome attuale: ' + file.name;
                var button = doc.createElement('button'); button.type = 'button'; button.className = 'button tiny secondary'; text(button, 'Rinomina');
                button.addEventListener('click', async function () {
                    var targetName = (input.value || '').trim();
                    if (!targetName || targetName === file.name) { message('info', 'Scrivi il nuovo nome (diverso da quello attuale) prima di confermare.'); input.focus(); return; }
                    // PLC: free rename. If the new name does not follow the naming rule the user
                    // is warned and may rename anyway (the file stays flagged in that case).
                    var core = typeof globalThis !== 'undefined' ? globalThis.FolderAnalyzerCore : null;
                    var plcValid = entry.contentRule !== 'plc-file' || !(core && typeof core.isValidPlcFilename === 'function') || core.isValidPlcFilename(targetName, job.code);
                    if (!plcValid) {
                        var goOn = await showActionConfirm({ title: 'Nome non conforme', intro: 'Il nuovo nome non rispetta la nomenclatura PLC: ' + (job.code || 'C0xxx') + 'xx-xxxxx PLC+HMI (oppure PLC) AAAA-MM-GG Cognome (x = cifre, Cognome con l’iniziale maiuscola). Rinominare comunque? Il file resterà segnalato.', items: ['“' + file.name + '”  →  “' + targetName + '”'], confirmLabel: 'Rinomina comunque', cancelLabel: 'Correggi il nome', danger: false });
                        if (!goOn) { input.focus(); return; }
                    }
                    if (entry.contentRule === 'schema-file' && core && typeof core.isValidSchemaFilename === 'function' && !core.isValidSchemaFilename(targetName)) {
                        message('error', 'Il nuovo nome deve terminare con .pdf, .sch o .sh. Cambiare solo l’estensione non converte il file: assicurati che il contenuto sia davvero in quel formato.');
                        input.focus();
                        return;
                    }
                    var res = await runManualAction(job, 'rename-file', { folderRelative: folderRelative, oldName: file.name, targetName: targetName });
                    // "Continua": a schema rename passed its rule, so the folder's warning goes away.
                    // For PLC (checked per file) only this file leaves the list when its new name is
                    // valid; with a non-conforming name it stays listed under the new name.
                    if (res) await afterAction('File “' + file.name + '” rinominato in “' + targetName + '”.', { jobId: job.jobId, update: function (entries) {
                        return entries.map(function (e) {
                            if (!(e.status === 'content-warning' && e.contentRule === entry.contentRule && (e.actualPathSegments || []).join('\\') === folderRelative)) return e;
                            if (entry.contentRule !== 'plc-file') return null;
                            var files = (e.files || []).map(function (f) { return f && f.name === file.name ? (plcValid ? null : { name: targetName, suggested: null }) : f; }).filter(Boolean);
                            return files.length ? Object.assign({}, e, { files: files }) : null;
                        }).filter(Boolean);
                    } });
                });
                row.appendChild(nameSpan); row.appendChild(input); row.appendChild(button); wrap.appendChild(row);
            });
            li.appendChild(wrap);
        }
        function jobScore(job) { var metrics = job.metrics || {}, score = Number(metrics.score); if (Number.isFinite(score)) return score; var total = Number(metrics.total); if (!Number.isFinite(total)) total = (job.entries || []).length; return total ? Math.round((Number(metrics.match) || 0) * 100 / total) : 100; }
        // Category filter (the "Solo anomalie/Tutto/Mancanti/Extra/Avvisi file" buttons) and free-text
        // search (over the same path/detail text already shown in the table) combine with AND.
        function matchesFilter(entry, filter) { if (filter === 'all') return true; if (filter === 'issues') return entry.status !== 'match'; return entry.status === filter; }
        function matchesSearch(job, entry, query) { if (!query) return true; var haystack = (entryPath(job, entry, 'single') + ' ' + entryDetail(entry)).toLowerCase(); return haystack.indexOf(query) !== -1; }
        function extraRelativeOf(entry) { return (entry.actualPathSegments || []).join('\\'); }
        function missingRelativeOf(entry) { return (entry.fixPathSegments || entry.expectedPathSegments || []).join('\\'); }
        // An "extra" entry is nested when another "extra" entry in the same job is an ancestor
        // of it (core.js's appendExtraTree emits one entry per descendant of an unexpected
        // folder). Acting on the top-level entry already moves/ignores the whole subtree, so
        // only top-level extra rows get action controls -- nested ones just note that.
        // Grouping of extra folders for the main table: for every extra entry (keyed by its
        // relative path) its extra ancestors (outermost first), its top-level extra folder
        // (`root`), its depth below that root and -- for a root -- all its extra descendants.
        function extraGroups(entries) {
            var byRelative = {}, groups = {};
            (entries || []).forEach(function (e) { if (e.status === 'extra') { var rel = extraRelativeOf(e); if (rel) byRelative[rel] = e; } });
            Object.keys(byRelative).forEach(function (rel) {
                var parts = rel.split('\\'), ancestors = [];
                for (var i = 1; i < parts.length; i++) { var prefix = parts.slice(0, i).join('\\'); if (byRelative[prefix]) ancestors.push(prefix); }
                groups[rel] = { entry: byRelative[rel], ancestors: ancestors, depth: ancestors.length, root: ancestors.length ? byRelative[ancestors[0]] : byRelative[rel], descendants: [] };
            });
            Object.keys(groups).forEach(function (rel) { var g = groups[rel]; if (g.depth) groups[extraRelativeOf(g.root)].descendants.push(g.entry); });
            return groups;
        }
        function collapsedExtrasFor(job) {
            if (!state.collapsedExtras) state.collapsedExtras = {};
            if (!state.collapsedExtras[job.jobId]) state.collapsedExtras[job.jobId] = {};
            return state.collapsedExtras[job.jobId];
        }
        function isNestedExtra(entry, allEntries) {
            var mine = extraRelativeOf(entry);
            return (allEntries || []).some(function (other) {
                if (other === entry || other.status !== 'extra') return false;
                var otherRelative = extraRelativeOf(other);
                return !!otherRelative && mine.length > otherRelative.length && mine.indexOf(otherRelative + '\\') === 0;
            });
        }
        // `fields` carries whichever of extraRelative/missingRelative (pair, trash) or
        // folderRelative/oldName/targetName (rename-folder, rename-file) this action needs;
        // every field the chosen action doesn't use is sent as null, matching exactly what
        // preload.js's manualAction() bridge and ipc-controller.js's own handler both expect.
        async function runManualAction(job, manualAction, fields) {
            if (!job || !ready() || state.active || typeof api.manualAction !== 'function') return null;
            var generation = ++state.generation; state.active = 'alignment'; state.startedAt = now(); lock(true);
            message('info', 'Operazione in corso. L’annullamento avviene al confine tra commesse.');
            try {
                var request = { jobId: job.jobId, manualAction: manualAction, extraRelative: null, missingRelative: null, folderRelative: null, oldName: null, targetName: null };
                for (var key in fields) if (Object.prototype.hasOwnProperty.call(fields, key)) request[key] = fields[key];
                var result = await api.manualAction(request);
                if (generation !== state.generation || state.active !== 'alignment') return null;
                if (!publicSafe(result)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
                finishProgress('alignment', result);
                var failed = Number(result && result.failed) || 0;
                message(failed ? 'warning' : 'success', failed ? 'Operazione non riuscita. Nessuna modifica parziale è stata applicata.' : 'Operazione completata.');
                return result;
            } catch (error) { if (generation === state.generation) message('error', errorMessage(error)); return null; }
            finally { if (generation === state.generation) { state.active = null; lock(false); } }
        }
        // Note: publicSafe() deliberately isn't applied here, unlike analyze/align/manualAction.
        // It exists to catch real Windows absolute/UNC paths and internal IPC bookkeeping
        // tokens (rootToken, nonce, operationId, ...) accidentally leaking into rendered state.
        // The ignore-list channel carries neither: only relative paths (which legitimately
        // contain "\" as the segment separator, same as every path already shown in this
        // table) and the small ignore-record fields defined in ignore-store.js -- validated
        // structurally below instead (must be a plain items array).
        function safeIgnoreResult(result) { return !!result && Array.isArray(result.items); }
        async function runIgnoreExtra(job, relative, action, kind) {
            if (!job || state.active || typeof api.ignoreExtra !== 'function') return null;
            try {
                var request = { action: action, jobId: job.jobId, jobDisplayName: job.rootName, relative: relative };
                if (kind) request.kind = kind;
                var result = await api.ignoreExtra(request);
                if (!safeIgnoreResult(result)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
                return result;
            } catch (error) { message('error', errorMessage(error)); return null; }
        }
        async function refreshIgnoredList(job) {
            var panel = byId('ignored-extras-panel'), list = byId('ignored-extras-list'), countEl = byId('ignored-extras-count');
            if (!panel || !list) return;
            if (!job || typeof api.ignoreExtra !== 'function') { hidden(panel, true); return; }
            try {
                var result = await api.ignoreExtra({ action: 'list', jobId: job.jobId });
                if (!safeIgnoreResult(result)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
                var items = (result && result.items) || [];
                while (list.firstChild) list.removeChild(list.firstChild);
                text(countEl, items.length); hidden(panel, items.length === 0);
                var KIND_LABELS = { extra: '  — extra ignorato', 'content-warning': '  — avviso file accettato', missing: '  — cartella mancante ignorata', rename: '  — rinomina ignorata' };
                items.forEach(function (item) {
                    var kind = KIND_LABELS[item.kind] ? item.kind : 'extra';
                    var li = doc.createElement('li'), span = doc.createElement('span'); text(span, (item.relative === '.' ? job.rootName + ' (cartella commessa)' : item.relative) + KIND_LABELS[kind]);
                    var button = doc.createElement('button'); button.type = 'button'; button.className = 'button tiny ghost'; text(button, 'Ripristina');
                    // A restored correction can't be rebuilt on screen without re-analyzing: on
                    // "Continua" it simply reappears at the next analysis.
                    button.addEventListener('click', async function () { if (state.active) return; var res = await runIgnoreExtra(job, item.relative, 'remove', kind === 'extra' ? undefined : kind); if (res) { refreshIgnoredList(job); await afterAction('Correzione ripristinata: tornerà a essere segnalata e a contare nella conformità dalla prossima analisi.', null); } });
                    li.appendChild(span); li.appendChild(button); list.appendChild(li);
                });
            } catch (error) { hidden(panel, true); }
        }
        // "Apri cartella": clicking a row whose folder actually exists on disk (anything
        // with actualPathSegments -- a 'missing' entry has none, nothing to open yet) reveals
        // it in Esplora risorse. Read-only, so no lock()/state.active involvement -- it can run
        // even mid-operation, same as ignoreExtra. The absolute path never reaches this file;
        // main.js resolves it server-side from the session and hands it straight to shell.openPath.
        function isOpenableEntry(entry) { return !!entry && Array.isArray(entry.actualPathSegments); }
        async function runOpenFolder(job, entry) {
            if (!job || !isOpenableEntry(entry) || typeof api.openFolder !== 'function') return null;
            try {
                var result = await api.openFolder({ jobId: job.jobId, relative: entry.actualPathSegments.join('\\') });
                if (!result || result.opened !== true) throw Object.assign(Error('OPEN_FOLDER_FAILED'), { code: 'OPEN_FOLDER_FAILED' });
                return result;
            } catch (error) { message('error', errorMessage(error)); return null; }
        }
        function appendActionsCell(row, job, entry) {
            var cell = appendCell(row, 'Azioni', '', 'actions-cell');
            // "Rinomina": any rename-suggested row of this table (machine folders without the
            // hyphen keep their own button in the "Cartelle macchina" panel). The new name is
            // re-derived server-side from the analysis; here it's only shown for confirmation.
            if (job && entry.status === 'rename-suggested' && entry.role !== 'subjob-manual-rename' && typeof api.manualAction === 'function') {
                var newName = entry.renameTo || entry.expectedName, oldName = entry.actualName || entry.name;
                if (newName && newName !== oldName) {
                    var renameButton = doc.createElement('button'); renameButton.type = 'button'; renameButton.className = 'button tiny secondary'; text(renameButton, 'Rinomina');
                    renameButton.title = 'Rinomina in “' + newName + '”';
                    renameButton.addEventListener('click', async function () {
                        var ok = await showActionConfirm({ title: 'Conferma rinomina', intro: 'La cartella verrà rinominata sul disco.', items: ['“' + oldName + '”  →  “' + newName + '”'], confirmLabel: 'Rinomina', danger: false });
                        if (!ok) return;
                        await runRenameEntry(job, (entry.actualPathSegments || []).join('\\'), newName);
                    });
                    cell.appendChild(renameButton);
                }
                appendIgnoreButton(cell, job, entry);
                return cell;
            }
            if (job && entry.status === 'rename-suggested') { appendIgnoreButton(cell, job, entry); return cell; }
            if (job && entry.status === 'content-warning') { appendWarningCheckbox(cell, job, entry); appendIgnoreButton(cell, job, entry); return cell; }
            // A missing folder: "Allinea" would create it; "Ignora" leaves it out (and its
            // missing subfolders too) from both the conformità and the alignment plan.
            if (job && entry.status === 'missing') { appendIgnoreButton(cell, job, entry); return cell; }
            if (!job || entry.status !== 'extra') return cell;
            var extraRelative = extraRelativeOf(entry);
            // Nested extra rows (inside another extra folder) get no controls: delete/ignore act
            // on the whole top-level subtree, and "Sposta" on the main row already moves the
            // direct subfolders as whole units (never descending below them).
            if (isNestedExtra(entry, job.entries)) return cell;
            if (typeof api.manualAction === 'function') {
                var selection = selectedExtrasFor(job);
                var checkLabel = doc.createElement('label'); checkLabel.className = 'select-extra'; checkLabel.title = 'Seleziona per “Elimina selezionati”';
                var checkbox = doc.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = !!selection[extraRelative]; checkbox.setAttribute('aria-label', 'Seleziona ' + extraRelative);
                checkbox.addEventListener('change', function () { if (checkbox.checked) selection[extraRelative] = true; else delete selection[extraRelative]; renderBulkBar(job); });
                checkLabel.appendChild(checkbox); cell.appendChild(checkLabel);
            }
            // A leftover Master Directory is only to be removed ("Elimina selezionati"): moving its
            // content or ignoring it makes no sense (it does not count for conformità anyway).
            if (isObsoleteMaster(entry)) return cell;
            appendMoveFilesControls(cell, job, entry, extraRelative);
            appendIgnoreButton(cell, job, entry);
            return cell;
        }
        // Direct subfolders of an extra folder, as listed in the table (extra entries one level down).
        function directExtraSubfolders(job, extraRelative) {
            var depth = extraRelative.split('\\').length;
            return (job.entries || []).filter(function (e) {
                return e.status === 'extra' && Array.isArray(e.actualPathSegments) && e.actualPathSegments.length === depth + 1 && e.actualPathSegments.slice(0, depth).join('\\') === extraRelative;
            }).map(function (e) { return e.actualPathSegments[depth]; }).sort(function (a, b) { return a.localeCompare(b); });
        }
        function moveCountLabel(fileCount, folderCount) {
            var parts = [];
            if (folderCount) parts.push(folderCount + (folderCount === 1 ? ' cartella' : ' cartelle'));
            if (fileCount) parts.push(fileCount + ' file');
            return parts.join(' e ');
        }
        // "Sposta": from an extra folder, its direct files AND its direct subfolders (each as a
        // whole unit, with everything inside -- never descending below that level) are moved into
        // a conforming folder of the same job picked from the list ('match' rows that exist on
        // disk). ipc-controller.js re-derives both lists and re-checks the destination; a name
        // that already exists there is skipped and reported, never overwritten or merged. The
        // extra folder stays where it is (delete it afterwards with "Elimina selezionati").
        function appendMoveFilesControls(cell, job, entry, extraRelative) {
            var files = Array.isArray(entry.containedFiles) ? entry.containedFiles : [];
            var folders = directExtraSubfolders(job, extraRelative);
            if ((!files.length && !folders.length) || typeof api.manualAction !== 'function') return;
            var destinations = (job.entries || []).filter(function (e) {
                if (e.status !== 'match' || !Array.isArray(e.actualPathSegments) || !e.actualPathSegments.length) return false;
                var rel = e.actualPathSegments.join('\\');
                return rel !== extraRelative && rel.indexOf(extraRelative + '\\') !== 0;
            });
            if (!destinations.length) return;
            var picker = doc.createElement('span'); picker.className = 'pair-picker';
            var select = doc.createElement('select'); select.className = 'pair-select'; select.setAttribute('aria-label', 'Scegli la cartella in cui spostare i file di ' + extraRelative);
            var placeholder = doc.createElement('option'); placeholder.value = ''; text(placeholder, 'Sposta contenuto in…'); select.appendChild(placeholder);
            destinations.forEach(function (destination) { var option = doc.createElement('option'); option.value = destination.actualPathSegments.join('\\'); text(option, entryPath(job, destination, 'single')); select.appendChild(option); });
            var moveButton = doc.createElement('button'); moveButton.type = 'button'; moveButton.className = 'button tiny secondary'; text(moveButton, 'Sposta ' + moveCountLabel(files.length, folders.length));
            moveButton.title = 'Sposta i file diretti e le sottocartelle intere (con tutto il loro contenuto)';
            moveButton.addEventListener('click', async function () {
                var destination = select.value;
                if (!destination) { message('info', 'Scegli prima la cartella in cui spostare il contenuto.'); return; }
                var listed = folders.map(function (name) { return '📁 ' + name + ' (cartella intera)'; }).concat(files);
                var ok = await showActionConfirm({ title: 'Conferma spostamento', intro: moveCountLabel(files.length, folders.length) + ' verranno spostati da “' + extraRelative + '” a “' + destination + '”. Le sottocartelle vengono spostate intere, con tutto il loro contenuto. Un elemento con lo stesso nome già presente nella destinazione non verrà sovrascritto né unito.', items: listed, confirmLabel: 'Sposta', danger: false });
                if (!ok) return;
                var res = await runManualAction(job, 'move-files', { extraRelative: extraRelative, folderRelative: destination });
                if (!res) return;
                var movedFiles = Number(res.movedFiles) || 0, movedFolders = Number(res.movedFolders) || 0, skipped = Array.isArray(res.skippedFiles) ? res.skippedFiles : [];
                var movedFolderNames = Array.isArray(res.movedFolderNames) ? res.movedFolderNames : [];
                var items = skipped.map(function (item) { return (item.kind === 'folder' ? '📁 ' : '') + item.name + (item.reason === 'exists' ? ' — esiste già nella destinazione, non spostato' : ' — non più presente, non spostato'); });
                var remaining = skipped.filter(function (item) { return item.reason === 'exists' && item.kind !== 'folder'; }).map(function (item) { return item.name; });
                var summary = (moveCountLabel(movedFiles, movedFolders) || 'Nessun elemento') + ' spostati in “' + destination + '”.' + (skipped.length ? ' ' + skipped.length + ' elementi non spostati (elenco sotto).' : '');
                // "Continua": the moved subfolders (and their nested extra rows) leave the table.
                var movedPrefixes = movedFolderNames.map(function (name) { return extraRelative + '\\' + name; });
                await afterAction(summary, { jobId: job.jobId, update: function (entries) {
                    return entries.filter(function (e) {
                        if (e.status !== 'extra') return true;
                        var rel = (e.actualPathSegments || []).join('\\');
                        return !movedPrefixes.some(function (p) { return rel === p || rel.indexOf(p + '\\') === 0; });
                    }).map(function (e) { return e.status === 'extra' && (e.actualPathSegments || []).join('\\') === extraRelative ? Object.assign({}, e, { containedFiles: remaining }) : e; });
                } }, items);
            });
            picker.appendChild(select); picker.appendChild(moveButton); cell.appendChild(picker);
        }
        // ---- Selezione multipla + "Elimina selezionati" (eliminazione definitiva) ----
        function selectedExtrasFor(job) {
            if (!state.selectedExtras) state.selectedExtras = {};
            if (!state.selectedExtras[job.jobId]) state.selectedExtras[job.jobId] = {};
            return state.selectedExtras[job.jobId];
        }
        function selectableExtras(job) {
            return ((job && job.entries) || []).filter(function (e) { return e.status === 'extra' && !isNestedExtra(e, job.entries); }).map(extraRelativeOf).filter(Boolean);
        }
        function activeJob() { return state.analysis && (state.analysis.jobs || [])[state.activeJobIndex]; }
        function renderBulkBar(job) {
            var bar = byId('bulk-delete-bar'); if (!bar) return;
            if (!job || typeof api.manualAction !== 'function') { hidden(bar, true); return; }
            var available = selectableExtras(job), selection = selectedExtrasFor(job);
            Object.keys(selection).forEach(function (key) { if (available.indexOf(key) < 0) delete selection[key]; });
            var count = Object.keys(selection).length;
            hidden(bar, available.length === 0);
            var button = byId('delete-selected'); if (button) { text(button, count ? 'Elimina selezionati (' + count + ')' : 'Elimina selezionati'); button.disabled = !count || !!state.active; }
            var all = byId('select-all-extras'); if (all) { all.checked = count > 0 && count === available.length; all.indeterminate = count > 0 && count < available.length; all.disabled = !!state.active; }
        }
        function showActionConfirm(options) {
            return new Promise(function (resolve) {
                var overlay = byId('action-confirm'), body = byId('action-confirm-body'), okBtn = byId('action-confirm-ok'), cancelBtn = byId('action-confirm-cancel');
                if (!overlay || !body || !okBtn || !cancelBtn) { resolve(false); return; }
                text(byId('action-confirm-title'), options.title || 'Conferma'); text(byId('action-confirm-intro'), options.intro || '');
                text(okBtn, options.confirmLabel || 'Conferma'); okBtn.className = 'button ' + (options.danger ? 'danger' : 'success');
                // The cancel button's own label (from index.html) is remembered once, so a dialog
                // that renames it (options.cancelLabel) doesn't leak that label into the next one.
                var defaultCancel = cancelBtn.getAttribute('data-default-label');
                if (defaultCancel === null) { defaultCancel = cancelBtn.textContent; cancelBtn.setAttribute('data-default-label', defaultCancel); }
                text(cancelBtn, options.cancelLabel || defaultCancel);
                hidden(cancelBtn, !!options.info);
                while (body.firstChild) body.removeChild(body.firstChild);
                var list = doc.createElement('ul'); list.className = 'align-preview-list';
                (options.items || []).slice(0, 30).forEach(function (item) { var li = doc.createElement('li'); text(li, item); list.appendChild(li); });
                if ((options.items || []).length > 30) { var more = doc.createElement('li'); more.className = 'align-preview-more'; text(more, '+ altri ' + (options.items.length - 30) + ' elementi…'); list.appendChild(more); }
                body.appendChild(list);
                hidden(overlay, false);
                function finish(result) { hidden(overlay, true); okBtn.removeEventListener('click', onOk); cancelBtn.removeEventListener('click', onCancel); doc.removeEventListener('keydown', onKeydown); resolve(result); }
                function onOk() { finish(true); }
                function onCancel() { finish(false); }
                function onKeydown(event) { if (event.key === 'Escape') finish(false); }
                okBtn.addEventListener('click', onOk); cancelBtn.addEventListener('click', onCancel); doc.addEventListener('keydown', onKeydown);
                if (options.info) { if (typeof okBtn.focus === 'function') okBtn.focus(); }
                else if (typeof cancelBtn.focus === 'function') cancelBtn.focus();
            });
        }
        // ---- Dopo ogni azione: "Ricalcola ora" oppure "Continua le modifiche" ----
        // Nothing re-analyzes on its own any more: after every action the user decides. On
        // "Continua" the action's effect is applied to the results on screen (localUpdate), the
        // conformità is recomputed from those entries with core.js's own calculateMetrics -- so
        // an ignored correction raises it straight away -- and the results are flagged as
        // provisional (state.stale) until the next real analysis. "Allinea" always re-analyzes
        // first while results are stale, since its plan was computed at analysis time.
        function analysisJob(jobId) { return state.analysis && (state.analysis.jobs || []).filter(function (j) { return j && j.jobId === jobId; })[0] || null; }
        function underPath(relative, prefix) { var a = String(relative).toLocaleLowerCase(), b = String(prefix).toLocaleLowerCase(); return a === b || a.indexOf(b + '\\') === 0; }
        function showStaleNotice() { message('warning', 'Risultati provvisori: le modifiche fatte non sono ancora verificate sul disco. Premi “Avvia analisi” quando vuoi ricalcolare.'); }
        function applyLocally(jobId, update) {
            var job = analysisJob(jobId);
            state.stale = true;
            if (job && typeof update === 'function') {
                job.entries = update(job.entries || []) || job.entries || [];
                var core = typeof globalThis !== 'undefined' ? globalThis.FolderAnalyzerCore : null;
                if (core && typeof core.calculateMetrics === 'function') job.metrics = core.calculateMetrics(job.entries);
            }
            if (state.analysis) { renderJobs(state.analysis); renderSelectedJob(state.analysis); renderAggregateView(state.analysis); }
            showStaleNotice();
        }
        async function afterAction(summary, localUpdate, items) {
            if (!ready()) return false;
            if (!state.analysis) { await run('analysis', null, true); return true; }
            var recalc = await showActionConfirm({ title: 'Operazione completata', intro: summary + ' Vuoi ricalcolare ora l’analisi oppure continuare con altre modifiche e ricalcolare dopo?', items: items || [], confirmLabel: 'Ricalcola ora', cancelLabel: 'Continua le modifiche', danger: false });
            if (recalc) { await run('analysis', null, true); return true; }
            applyLocally(localUpdate && localUpdate.jobId, localUpdate && localUpdate.update);
            return false;
        }
        // ---- "Ignora" su ogni correzione proposta ----
        // Each anomaly kind maps to an ignore-store kind (ignore-store.js): extra / missing match
        // their whole subtree, content-warning / rename only the exact folder. Missing folders
        // are keyed by their template path, renames by the current path ('.' = job folder).
        function ignoreTargetOf(entry) {
            if (!entry) return null;
            var actual = (entry.actualPathSegments || []).join('\\');
            if (entry.status === 'extra') return { kind: 'extra', relative: actual };
            if (entry.status === 'content-warning') return { kind: 'content-warning', relative: actual };
            if (entry.status === 'missing') return { kind: 'missing', relative: (entry.expectedPathSegments || []).join('\\') };
            if (entry.status === 'rename-suggested') return { kind: 'rename', relative: actual || '.' };
            return null;
        }
        function entryMatchesIgnore(entry, target) {
            var own = ignoreTargetOf(entry);
            if (!own || own.kind !== target.kind) return false;
            if (target.kind === 'extra' || target.kind === 'missing') return underPath(own.relative, target.relative);
            return own.relative.toLocaleLowerCase() === target.relative.toLocaleLowerCase();
        }
        var IGNORE_SUMMARIES = { extra: 'Cartella extra ignorata.', 'content-warning': 'Avviso file ignorato.', missing: 'Cartella mancante ignorata: non verrà creata con “Allinea”.', rename: 'Rinomina ignorata: la cartella mantiene il nome attuale.' };
        function appendIgnoreButton(container, job, entry) {
            if (!job || typeof api.ignoreExtra !== 'function') return;
            var target = ignoreTargetOf(entry); if (!target || !target.relative) return;
            var button = doc.createElement('button'); button.type = 'button'; button.className = 'button tiny ghost'; text(button, 'Ignora');
            button.title = 'Non applicare questa correzione: non conterà più nella conformità. Si può ripristinare da “Correzioni ignorate e avvisi accettati”.';
            button.addEventListener('click', async function (event) {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                if (state.active) return;
                var res = await runIgnoreExtra(job, target.relative, 'add', target.kind === 'extra' ? undefined : target.kind);
                if (!res) return;
                refreshIgnoredList(job);
                await afterAction(IGNORE_SUMMARIES[target.kind] + ' (' + (target.relative === '.' ? job.rootName : target.relative) + ')', { jobId: job.jobId, update: function (entries) { return entries.filter(function (e) { return !entryMatchesIgnore(e, target); }); } });
            });
            container.appendChild(button);
        }
        function showOutcome(title, lines) { return showActionConfirm({ title: title, intro: '', items: lines, confirmLabel: 'OK', danger: false, info: true }); }
        function failureCode(result) {
            var failedJob = ((result && result.jobs) || []).filter(function (j) { return j && j.ok === false; })[0];
            return failedJob && failedJob.code || 'OPERATION_FAILED';
        }
        async function runRenameEntry(job, folderRelative, newName) {
            if (!job || !ready() || state.active || typeof api.manualAction !== 'function') { await showOutcome('Rinomina non eseguita', ['Un’altra operazione è in corso oppure le cartelle non sono selezionate.']); return; }
            var generation = ++state.generation, outcome = null; state.active = 'alignment'; state.startedAt = now(); lock(true);
            try {
                var result = await api.manualAction({ jobId: job.jobId, manualAction: 'rename-entry', folderRelative: folderRelative });
                finishProgress('alignment', result);
                // Renaming the selected job folder itself: the app re-registers it under its new
                // name and hands back the new selection, so the next analysis uses it directly.
                var ns = result && result.newSelection;
                if (ns && typeof ns.selectionId === 'string' && typeof ns.displayName === 'string' && ns.role === 'target') {
                    state.selections.target = { selectionId: ns.selectionId, displayName: ns.displayName, role: 'target' }; state.analysis = null; state.canAlign = false;
                    text(byId('target-status'), ns.displayName);
                } else if (result && folderRelative === '' && Object.prototype.hasOwnProperty.call(result, 'newSelection')) {
                    state.selections.target = null; state.analysis = null; state.canAlign = false; text(byId('target-status'), 'Nessuna cartella selezionata');
                }
                outcome = Number(result && result.failed) ? { ok: false, text: errorMessage({ code: failureCode(result) }) + ' (codice ' + failureCode(result) + ')' } : { ok: true };
            } catch (error) { outcome = { ok: false, text: errorMessage(error) + ' [' + String(error && error.message || '').slice(-120) + ']' }; }
            finally { if (generation === state.generation) { state.active = null; lock(false); } }
            if (!ready()) outcome.text = (outcome.text ? outcome.text + ' ' : '') + 'Seleziona di nuovo la cartella della commessa.';
            // Success: one dialog, which also offers "Ricalcola ora" / "Continua" (afterAction
            // re-analyzes straight away when the job folder itself was renamed in single mode,
            // since the previous results then belong to a selection that no longer exists).
            if (outcome.ok && ready()) {
                message('success', 'Cartella rinominata in “' + newName + '”.');
                await afterAction('Cartella rinominata in “' + newName + '”.' + (outcome.text ? ' ' + outcome.text : '') + ' Finché non ricalcoli, le righe al suo interno mostrano ancora il vecchio nome.', { jobId: job.jobId, update: function (entries) { return entries.map(function (e) { var rel = (e.actualPathSegments || []).join('\\'); return e.status === 'rename-suggested' && rel === folderRelative ? Object.assign({}, e, { status: 'match' }) : e; }); } });
                return;
            }
            await showOutcome(outcome.ok ? 'Rinomina completata' : 'Rinomina non riuscita', [outcome.ok ? 'Nuovo nome: “' + newName + '”' + (outcome.text ? ' — ' + outcome.text : '') : outcome.text]);
            message(outcome.ok ? 'success' : 'error', outcome.ok ? 'Cartella rinominata in “' + newName + '”.' : 'Rinomina non riuscita: ' + outcome.text);
        }
        async function runDeleteSelected() {
            var job = activeJob();
            if (!job || !ready() || state.active || typeof api.manualAction !== 'function') return null;
            var items = Object.keys(selectedExtrasFor(job)).sort(function (a, b) { return a.localeCompare(b, 'it-IT'); });
            if (!items.length) return null;
            var ok = await showActionConfirm({ title: 'Eliminazione definitiva', intro: 'Stai per eliminare ' + items.length + (items.length === 1 ? ' elemento' : ' elementi') + ' con tutto il loro contenuto. Non passano dal Cestino e non si possono recuperare.', items: items, confirmLabel: 'Elimina definitivamente', danger: true });
            if (!ok) { message('info', 'Eliminazione annullata: nessuna modifica applicata.'); return null; }
            var generation = ++state.generation; state.active = 'alignment'; state.startedAt = now(); lock(true); renderBulkBar(job);
            message('info', 'Eliminazione in corso…');
            var done = 0, failures = [];
            try {
                for (var i = 0; i < items.length; i++) {
                    if (generation !== state.generation) return null;
                    try {
                        var result = await api.manualAction({ jobId: job.jobId, manualAction: 'delete', extraRelative: items[i], missingRelative: null });
                        if (result && Number(result.failed)) failures.push(items[i]);
                        else { done++; delete selectedExtrasFor(job)[items[i]]; }
                    } catch (error) { failures.push(items[i] + ' (' + errorMessage(error) + ')'); }
                }
                finishProgress('alignment', { total: items.length, completed: done, failed: failures.length, conflicts: 0, status: failures.length ? 'failed' : 'completed' });
            } finally { if (generation === state.generation) { state.active = null; lock(false); } }
            var deleted = items.filter(function (item) { return failures.every(function (failure) { return failure !== item && failure.indexOf(item + ' (') !== 0; }); });
            var deleteSummary = failures.length ? ('Eliminati ' + done + ' su ' + items.length + '. Non eliminati: ' + failures.join('; ')) : ('Eliminat' + (done === 1 ? 'o 1 elemento.' : 'i ' + done + ' elementi.'));
            message(failures.length ? 'warning' : 'success', deleteSummary);
            await afterAction(deleteSummary, { jobId: job.jobId, update: function (entries) { return entries.filter(function (e) { return !(e.status === 'extra' && deleted.some(function (item) { return underPath(extraRelativeOf(e), item); })); }); } });
            return { done: done, failed: failures.length };
        }
        // ---- Avvisi "Contenuto file da verificare": selezione + "Accetta selezionati" ----
        function warningRelativeOf(entry) { return (entry.actualPathSegments || []).join('\\'); }
        function selectedWarningsFor(job) {
            if (!state.selectedWarnings) state.selectedWarnings = {};
            if (!state.selectedWarnings[job.jobId]) state.selectedWarnings[job.jobId] = {};
            return state.selectedWarnings[job.jobId];
        }
        function selectableWarnings(job) {
            var seen = {};
            return ((job && job.entries) || []).filter(function (e) { return e.status === 'content-warning'; }).map(warningRelativeOf).filter(function (rel) { if (!rel || seen[rel]) return false; seen[rel] = true; return true; });
        }
        function appendWarningCheckbox(container, job, entry) {
            if (!job || entry.status !== 'content-warning' || typeof api.ignoreExtra !== 'function') return;
            var relative = warningRelativeOf(entry); if (!relative) return;
            var selection = selectedWarningsFor(job);
            var label = doc.createElement('label'); label.className = 'select-warning'; label.title = 'Seleziona per “Accetta selezionati”';
            var checkbox = doc.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = !!selection[relative]; checkbox.setAttribute('aria-label', 'Accetta ' + relative);
            checkbox.addEventListener('click', function (event) { event.stopPropagation(); });
            checkbox.addEventListener('change', function () { if (checkbox.checked) selection[relative] = true; else delete selection[relative]; renderAcceptBar(job); });
            label.appendChild(checkbox);
            if (container.firstChild) container.insertBefore(label, container.firstChild); else container.appendChild(label);
        }
        function renderAcceptBar(job) {
            var bar = byId('accept-warnings-bar'); if (!bar) return;
            if (!job || typeof api.ignoreExtra !== 'function') { hidden(bar, true); return; }
            var available = selectableWarnings(job), selection = selectedWarningsFor(job);
            Object.keys(selection).forEach(function (key) { if (available.indexOf(key) < 0) delete selection[key]; });
            var count = Object.keys(selection).length;
            hidden(bar, available.length === 0);
            var button = byId('accept-selected'); if (button) { text(button, count ? 'Accetta selezionati (' + count + ')' : 'Accetta selezionati'); button.disabled = !count || !!state.active; }
            var all = byId('select-all-warnings'); if (all) { all.checked = count > 0 && count === available.length; all.indeterminate = count > 0 && count < available.length; all.disabled = !!state.active; }
        }
        async function runAcceptSelected() {
            var job = activeJob();
            if (!job || !ready() || state.active || typeof api.ignoreExtra !== 'function') return null;
            var items = Object.keys(selectedWarningsFor(job)).sort(function (a, b) { return a.localeCompare(b, 'it-IT'); });
            if (!items.length) return null;
            var ok = await showActionConfirm({ title: 'Accetta avvisi', intro: 'Questi avvisi verranno considerati verificati e non conteranno più nella conformità. Potrai ripristinarli da “Correzioni ignorate e avvisi accettati”.', items: items, confirmLabel: 'Accetta', danger: false });
            if (!ok) return null;
            var failures = [], accepted = [];
            for (var i = 0; i < items.length; i++) {
                try {
                    var result = await api.ignoreExtra({ action: 'add', kind: 'content-warning', jobId: job.jobId, jobDisplayName: job.rootName, relative: items[i] });
                    if (!safeIgnoreResult(result)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
                    delete selectedWarningsFor(job)[items[i]]; accepted.push(items[i]);
                } catch (error) { failures.push(items[i] + ' (' + errorMessage(error) + ')'); }
            }
            refreshIgnoredList(job);
            var acceptSummary = failures.length ? 'Alcuni avvisi non sono stati accettati: ' + failures.join('; ') : (accepted.length === 1 ? 'Avviso accettato.' : accepted.length + ' avvisi accettati.');
            message(failures.length ? 'warning' : 'success', acceptSummary);
            await afterAction(acceptSummary, { jobId: job.jobId, update: function (entries) { return entries.filter(function (e) { return !(e.status === 'content-warning' && accepted.indexOf(warningRelativeOf(e)) >= 0); }); } });
            return { accepted: accepted.length };
        }
        function renderSelectedJob(report) {
            var job = (report.jobs || [])[state.activeJobIndex], metrics = job && job.metrics || {}, score = job ? jobScore(job) : 100;
            text(byId('analysis-title'), job ? job.rootName : 'Dettaglio commessa'); text(byId('metric-score'), score + '%'); text(byId('metric-match'), Number(metrics.match) || 0);
            var metricTrack = byId('metric-progress-track'); if (metricTrack) metricTrack.setAttribute('aria-valuenow', String(score)); var metricValue = byId('metric-progress'); if (metricValue) metricValue.style.transform = 'scaleX(' + (score / 100) + ')';
            text(byId('metric-missing'), Number(metrics.missing) || 0); text(byId('metric-extra'), Number(metrics.extra) || 0); text(byId('metric-rename'), Number(metrics.renameSuggested) || 0); text(byId('metric-content-warning'), Number(metrics.contentWarnings) || 0);
            // Cartella-macchina entries (role:'subjob'/'content') now have their own dedicated
            // section (renderMachineFolders, below) grouped by machine folder -- excluded here
            // so they aren't shown twice. 'extra' entries always keep role:'extra' regardless of
            // where they sit (core.js's appendExtraTree hardcodes it), so unexpected folders
            // found inside a machine folder still show here, right where their Sposta file/Ignora/
            // Sposta actions live.
            var allEntries = ((job && job.entries) || []).filter(function (entry) { return !isMachineFolderEntry(entry); });
            var searchQuery = (state.search || '').trim().toLowerCase();
            var visibleEntries = allEntries.filter(function (entry) { return matchesFilter(entry, state.filter) && matchesSearch(job, entry, searchQuery); });
            var groups = extraGroups(allEntries), collapsed = collapsedExtrasFor(job);
            var body = byId('analysis-rows'); if (body) { while (body.firstChild) body.removeChild(body.firstChild); visibleEntries.forEach(function (entry) {
                // Extra folders are shown as a group: the top-level extra folder first (with a
                // ▾/▸ toggle and a summary of what's inside), its subfolders right below it,
                // indented and showing only their own name. A subfolder whose top-level folder is
                // filtered out by the search is shown on its own, with its full path.
                var group = entry.status === 'extra' ? groups[extraRelativeOf(entry)] : null;
                var rootVisible = group && group.depth > 0 && visibleEntries.indexOf(group.root) >= 0;
                if (rootVisible && group.ancestors.some(function (rel) { return collapsed[rel]; })) return;
                var row = doc.createElement('tr'), status = doc.createElement('span'); status.className = 'status-badge status-' + String(entry.status || 'unknown'); text(status, statusLabel(entry)); var statusCell = appendCell(row, 'Stato', '', 'status-cell'); statusCell.appendChild(status);
                if (isObsoleteMaster(entry)) { status.classList.add('status-obsolete'); row.classList.add('obsolete-master-row'); }
                if (rootVisible) {
                    row.classList.add('extra-group-child');
                    status.classList.add('status-sub'); text(status, 'sottocartella');
                    var childCell = appendCell(row, 'Percorso rilevato', '', 'path-cell');
                    var branch = doc.createElement('span'); branch.className = 'extra-branch'; branch.style.paddingLeft = ((group.depth - 1) * 18) + 'px'; text(branch, '└─ ');
                    var leaf = doc.createElement('span'); leaf.className = 'extra-leaf'; text(leaf, entry.actualName || (entry.actualPathSegments || []).slice(-1)[0] || entry.name);
                    childCell.title = entryPath(job, entry, 'single');
                    childCell.appendChild(branch); childCell.appendChild(leaf);
                } else if (group && group.descendants.length) {
                    row.classList.add('extra-group-root');
                    var rootCell = appendCell(row, 'Percorso rilevato', '', 'path-cell'), relative = extraRelativeOf(entry), isCollapsed = !!collapsed[relative];
                    var toggle = doc.createElement('button'); toggle.type = 'button'; toggle.className = 'extra-group-toggle'; text(toggle, isCollapsed ? '▸' : '▾');
                    toggle.setAttribute('aria-expanded', String(!isCollapsed)); toggle.title = isCollapsed ? 'Mostra le sottocartelle' : 'Nascondi le sottocartelle';
                    toggle.addEventListener('click', function (event) { event.stopPropagation(); if (collapsed[relative]) delete collapsed[relative]; else collapsed[relative] = true; renderSelectedJob(report); });
                    toggle.addEventListener('keydown', function (event) { event.stopPropagation(); });
                    var rootName = doc.createElement('span'); text(rootName, entryPath(job, entry, 'single'));
                    var totalFiles = group.descendants.concat([entry]).reduce(function (sum, e) { return sum + (Array.isArray(e.containedFiles) ? e.containedFiles.length : 0); }, 0);
                    var summary = doc.createElement('span'); summary.className = 'extra-group-summary';
                    text(summary, group.descendants.length + (group.descendants.length === 1 ? ' sottocartella' : ' sottocartelle') + ' · ' + totalFiles + ' file in totale' + (isCollapsed ? ' (nascoste)' : ''));
                    rootCell.appendChild(toggle); rootCell.appendChild(rootName); rootCell.appendChild(summary);
                } else {
                    if (group) row.classList.add('extra-group-root', 'extra-group-single');
                    appendCell(row, 'Percorso rilevato', entryPath(job, entry, 'single'), 'path-cell');
                }
                appendCell(row, 'Dettaglio', entryDetail(entry), 'detail-cell'); appendActionsCell(row, job, entry); if (isOpenableEntry(entry) && typeof api.openFolder === 'function') { row.classList.add('row-openable'); row.tabIndex = 0; row.setAttribute('role', 'button'); row.setAttribute('title', 'Apri questa cartella in Esplora risorse'); var openRow = function (event) { if (event.target && event.target.closest && event.target.closest('.actions-cell')) return; runOpenFolder(job, entry); }; row.addEventListener('click', openRow); row.addEventListener('keydown', function (event) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openRow(event); } }); } body.appendChild(row); }); if (!body.firstChild) { var empty = doc.createElement('tr'); appendCell(empty, '', allEntries.length ? 'Nessun elemento corrisponde al filtro o alla ricerca correnti.' : 'Nessuna anomalia rilevata.', 'empty-state').setAttribute('colspan', '4'); body.appendChild(empty); } }
            renderMachineFolders(job);
            refreshIgnoredList(job);
            renderBulkBar(job);
            renderAcceptBar(job);
        }
        function renderJobs(report) {
            var list = byId('jobs-list'); if (!list) return; while (list.firstChild) list.removeChild(list.firstChild);
            (report.jobs || []).forEach(function (job, index) {
                var metrics = job.metrics || {}, button = doc.createElement('button'); button.type = 'button'; button.className = 'job-button';
                var active = index === state.activeJobIndex;
                button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
                // Fully conforming job: green card instead of the brand red.
                button.classList.toggle('compliant', Number(jobScore(job)) === 100);
                var name = doc.createElement('span'); name.className = 'job-name'; text(name, job.rootName); button.appendChild(name);
                [['Conformità', jobScore(job) + '%', 'score'], ['Mancanti', Number(metrics.missing) || 0, ''], ['Extra', Number(metrics.extra) || 0, 'optional'], ['Rinomina', Number(metrics.renameSuggested) || 0, 'optional'], ['Avvisi file', Number(metrics.contentWarnings) || 0, 'optional']].forEach(function (value) {
                    var stat = doc.createElement('span'); stat.className = 'job-stat ' + value[2]; var strong = doc.createElement('strong'); text(strong, value[1]); stat.appendChild(strong); var label = doc.createElement('span'); text(label, value[0]); stat.appendChild(label); button.appendChild(stat);
                });
                button.addEventListener('click', function () { state.activeJobIndex = index; renderJobs(report); renderSelectedJob(report); }); list.appendChild(button);
            });
        }
        // One row per commessa (conformità + all counts side by side) so a container with many
        // commesse can be scanned/compared at a glance instead of clicking through job cards
        // one at a time. Only worth showing once there's more than one commessa to compare.
        function renderAggregateView(report) {
            var section = byId('aggregate-section'), body = byId('aggregate-rows');
            if (!section || !body) return;
            var jobs = report.jobs || [];
            hidden(section, jobs.length <= 1);
            while (body.firstChild) body.removeChild(body.firstChild);
            jobs.forEach(function (job, index) {
                var metrics = job.metrics || {}, row = doc.createElement('tr');
                appendCell(row, 'Commessa', job.rootName, 'path-cell');
                appendCell(row, 'Conformità', jobScore(job) + '%');
                appendCell(row, 'Conformi', Number(metrics.match) || 0);
                appendCell(row, 'Mancanti', Number(metrics.missing) || 0);
                appendCell(row, 'Extra', Number(metrics.extra) || 0);
                appendCell(row, 'Rinomina', Number(metrics.renameSuggested) || 0);
                appendCell(row, 'Avvisi file', Number(metrics.contentWarnings) || 0);
                row.classList.add('row-openable'); row.tabIndex = 0; row.setAttribute('role', 'button'); row.setAttribute('title', 'Apri il dettaglio di questa commessa');
                var jump = function () {
                    state.activeJobIndex = index; renderJobs(report); renderSelectedJob(report);
                    var target = byId('analysis-section'); if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                };
                row.addEventListener('click', jump);
                row.addEventListener('keydown', function (event) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); jump(); } });
                body.appendChild(row);
            });
        }
        function renderReport(report, previousJobId) {
            text(byId('jobs-count'), Array.isArray(report.jobs) ? report.jobs.length : 0); text(byId('jobs-title'), report.mode === 'single' ? 'Commessa singola' : 'Commesse nel contenitore');
            var jobs = report.jobs || [];
            var restoredIndex = previousJobId ? jobs.findIndex(function (job) { return job.jobId === previousJobId; }) : -1;
            state.activeJobIndex = restoredIndex >= 0 ? restoredIndex : 0;
            renderJobs(report); renderSelectedJob(report); renderAggregateView(report);
            hidden(byId('jobs-section'), false); hidden(byId('analysis-section'), false);
            var exportButton = byId('export-report'); if (exportButton) { exportButton.disabled = report.status !== 'completed'; hidden(exportButton, report.status !== 'completed'); exportButton.setAttribute('aria-hidden', report.status === 'completed' ? 'false' : 'true'); }
        }
        async function saveReport() {
            if (state.active || !state.analysis || state.analysis.status !== 'completed') return null;
            state.active = 'report-save'; lock(true);
            try {
                // The PDF is built by the main process from the last analysis (same data as the app,
                // ignored corrections and accepted warnings excluded). With provisional results
                // ("Continua le modifiche") the user is told the report reflects the last analysis.
                if (state.stale) message('info', 'Ci sono modifiche non ancora ricalcolate: il report riporta i risultati dell’ultima analisi. Usa “Ricalcola ora” per un report aggiornato.');
                var result = await api.select('pdf-report');
                if (!publicSafe(result)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
                message(result.status === 'saved' ? 'success' : 'info', result.status === 'saved' ? 'Report PDF salvato' + (result.fileName ? ': ' + result.fileName : '') + '.' : 'Salvataggio annullato.');
                return result;
            }
            catch (error) { message('error', errorMessage(error)); return null; }
            finally { state.active = null; lock(false); }
        }
        async function run(mode, scope, isRecalc) {
            if (!ready() || state.active) return null;
            state.recalc = mode === 'analysis' && !!isRecalc;
            if (mode === 'alignment' && !state.canAlign) { message('info', 'Nessuna azione di allineamento automatico disponibile per la selezione corrente. Controlla la tabella “Anomalie e struttura”: gli elementi elencati richiedono una verifica manuale.'); return null; }
            var generation = ++state.generation; state.active = mode; state.startedAt = now(); lock(true);
            message('info', mode === 'alignment' ? 'Allineamento in corso. L’annullamento avviene al confine tra commesse.' : 'Analisi in sola lettura. Nessun file o cartella viene modificato.');
            try {
                var activeJob = state.analysis && (state.analysis.jobs || [])[state.activeJobIndex];
                var alignRequest = scope === 'all' ? { mode: 'all' } : { mode: 'selected', jobId: activeJob && activeJob.jobId };
                var result = mode === 'alignment' ? await api.align(alignRequest) : await api.analyze({ templateSelectionId: state.selections.template.selectionId, targetSelectionId: state.selections.target.selectionId, mode: 'auto' });
                if (generation !== state.generation || state.active !== mode) return null;
                if (!publicSafe(result)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
                if (mode === 'analysis') { var previousJobId = activeJob && activeJob.jobId; state.stale = false; state.analysis = clone(result); state.canAlign = result.status === 'completed' && result.canAlign === true; renderReport(result, previousJobId); }
                finishProgress(mode, result);
                var cancelled = result && result.status === 'cancelled', failed = Number(result && result.failed) || 0;
                var counts = 'Completate ' + (Number(result.completed) || 0) + ', fallite ' + failed + ', rimanenti ' + (Number(result.remaining) || 0) + '.';
                if (mode === 'analysis' && result.status === 'completed' && !result.canAlign) message(result.manualCount ? 'warning' : 'success', result.manualCount ? 'Sono presenti elementi da verificare manualmente. Nessun allineamento automatico disponibile. ' + counts : 'Nessuna modifica necessaria. ' + counts);
                else if (mode === 'alignment') { var conflicts = Number(result.conflicts) || 0; message(cancelled || failed || conflicts ? 'warning' : 'success', (cancelled ? 'Operazione annullata tra commesse. ' : 'Allineamento terminato. ') + counts + (conflicts ? ' Collisioni registrate: ' + conflicts + '. Le ricevute di recupero e il registro audit restano durevoli.' : ' Ricevute di recupero e registro audit aggiornati.')); }
                else message(cancelled || failed || Number(result.manualCount) ? 'warning' : 'success', (cancelled ? 'Analisi annullata tra commesse. ' : 'Analisi completata. ') + counts + (Number(result.manualCount) ? ' Sono presenti ' + Number(result.manualCount) + ' elementi da verificare manualmente.' : ''));
                return result;
            } catch (error) { if (generation === state.generation) message('error', errorMessage(error)); return null; }
            finally { if (generation === state.generation) { state.active = null; lock(false); } }
        }
        // Same reasoning as safeIgnoreResult above: previewAlign's target/source fields are
        // backslash-joined relative paths, which legitimately trip publicSafe()'s UNC-path
        // regex once JSON-stringified -- validated structurally here instead.
        function safePreviewResult(result) { return !!result && Array.isArray(result.jobs) && result.jobs.every(function (job) { return job && typeof job.jobId === 'string' && Array.isArray(job.actions); }); }
        var ALIGN_PREVIEW_ACTION_LABELS = { 'create-directory': 'Crea la cartella', 'move-directory-no-replace': 'Sposta', 'merge-directory-conditional': 'Unisce', 'move-job-root-no-replace': 'Rinomina la commessa' };
        var ALIGN_PREVIEW_MAX_ITEMS = 25;
        function describeAlignAction(item) {
            if (item.action === 'create-directory') return ALIGN_PREVIEW_ACTION_LABELS['create-directory'] + ' “' + item.target + '”';
            var label = ALIGN_PREVIEW_ACTION_LABELS[item.action] || item.action;
            return label + ' “' + item.source + '” in “' + item.target + '”';
        }
        // Renders the plan into #align-preview and resolves true/false once the user confirms
        // or cancels (Annulla, Escape, or the modal markup being absent in this build).
        function showAlignPreview(preview) {
            return new Promise(function (resolve) {
                var overlay = byId('align-preview'), body = byId('align-preview-body'), confirmBtn = byId('align-preview-confirm'), cancelBtn = byId('align-preview-cancel');
                if (!overlay || !body || !confirmBtn || !cancelBtn) { resolve(true); return; }
                while (body.firstChild) body.removeChild(body.firstChild);
                var totalActions = 0;
                (preview.jobs || []).forEach(function (job) {
                    totalActions += job.actions.length;
                    var section = doc.createElement('div'); section.className = 'align-preview-job';
                    var heading = doc.createElement('h4'); text(heading, job.displayName || job.jobId); section.appendChild(heading);
                    if (!job.actions.length) {
                        var none = doc.createElement('p'); none.className = 'align-preview-empty'; text(none, 'Nessuna modifica automatica per questa commessa.'); section.appendChild(none);
                    } else {
                        var list = doc.createElement('ul'); list.className = 'align-preview-list';
                        job.actions.slice(0, ALIGN_PREVIEW_MAX_ITEMS).forEach(function (item) { var li = doc.createElement('li'); text(li, describeAlignAction(item)); list.appendChild(li); });
                        if (job.actions.length > ALIGN_PREVIEW_MAX_ITEMS) { var more = doc.createElement('li'); more.className = 'align-preview-more'; text(more, '+ altri ' + (job.actions.length - ALIGN_PREVIEW_MAX_ITEMS) + ' elementi…'); list.appendChild(more); }
                        section.appendChild(list);
                    }
                    if (job.manualCount) { var manual = doc.createElement('p'); manual.className = 'align-preview-manual'; text(manual, job.manualCount + ' elementi richiedono verifica manuale e non saranno modificati.'); section.appendChild(manual); }
                    body.appendChild(section);
                });
                if (!totalActions) { var emptyAll = doc.createElement('p'); emptyAll.className = 'align-preview-empty'; text(emptyAll, 'Nessuna modifica automatica da applicare.'); body.insertBefore(emptyAll, body.firstChild); }
                hidden(overlay, false);
                function finish(result) { hidden(overlay, true); confirmBtn.removeEventListener('click', onConfirm); cancelBtn.removeEventListener('click', onCancel); doc.removeEventListener('keydown', onKeydown); resolve(result); }
                function onConfirm() { finish(true); }
                function onCancel() { finish(false); }
                function onKeydown(event) { if (event.key === 'Escape') finish(false); }
                confirmBtn.addEventListener('click', onConfirm); cancelBtn.addEventListener('click', onCancel); doc.addEventListener('keydown', onKeydown);
                if (typeof confirmBtn.focus === 'function') confirmBtn.focus();
            });
        }
        // Replaces the old direct run('alignment', scope) entry point for the two "Allinea"
        // buttons: fetch a read-only preview of the plan first, let the user confirm or cancel,
        // and only then run the real alignment (same re-analysis-after as before). If this build's
        // preload lacks previewAlign, degrade to the old immediate behaviour rather than blocking.
        async function confirmAndAlign(scope) {
            if (!ready() || state.active) return null;
            // The alignment plan was computed at the last analysis: with provisional results
            // (changes or "Ignora" made without re-analyzing) it would no longer match what's on
            // screen -- e.g. still create a missing folder the user has just ignored. Re-analyze
            // first, then go on with the preview of the fresh plan.
            if (state.stale) {
                message('info', 'I risultati sono provvisori: ricalcolo l’analisi prima di allineare…');
                var fresh = await run('analysis', null, true);
                if (!fresh || fresh.status !== 'completed') return null;
            }
            if (!state.canAlign) { message('info', 'Nessuna azione di allineamento automatico disponibile per la selezione corrente. Controlla la tabella “Anomalie e struttura”: gli elementi elencati richiedono una verifica manuale.'); return null; }
            var alignedNote = 'Allineamento terminato. Finché non ricalcoli, la tabella mostra ancora le anomalie che l’allineamento ha già corretto.';
            if (typeof api.previewAlign !== 'function') { var direct = await run('alignment', scope); if (direct && direct.status !== 'cancelled') await afterAction(alignedNote, null); return direct; }
            var activeJob = state.analysis && (state.analysis.jobs || [])[state.activeJobIndex];
            var request = scope === 'all' ? { mode: 'all' } : { mode: 'selected', jobId: activeJob && activeJob.jobId };
            var preview;
            try {
                preview = await api.previewAlign(request);
                if (!safePreviewResult(preview)) throw Object.assign(Error('UNSAFE_RENDERER_RESULT'), { code: 'UNSAFE_RENDERER_RESULT' });
            } catch (error) { message('error', errorMessage(error)); return null; }
            var confirmed = await showAlignPreview(preview);
            if (!confirmed) { message('info', 'Allineamento annullato: nessuna modifica applicata.'); return null; }
            var res = await run('alignment', scope);
            if (res && res.status !== 'cancelled') await afterAction(alignedNote, null);
            return res;
        }
        async function select(role) {
            if (state.active || !['template', 'target'].includes(role)) return null;
            try {
                var selection = await api.select(role); if (!selection) return null;
                if (!publicSafe({ displayName: selection.displayName, role: selection.role }) || typeof selection.selectionId !== 'string' || typeof selection.displayName !== 'string' || selection.role !== role) throw Object.assign(Error('UNSAFE_SELECTION'), { code: 'UNSAFE_SELECTION' });
                state.selections[role] = { selectionId: selection.selectionId, displayName: selection.displayName, role: role }; state.analysis = null; state.canAlign = false;
                text(byId(role + '-status'), selection.displayName); hidden(byId('analysis-section'), false); lock(false);
                message('success', ready() ? 'Selezioni pronte. Avvia l’analisi in sola lettura.' : 'Selezione registrata. Scegli anche l’altra cartella.'); return clone(state.selections[role]);
            } catch (error) { message('error', errorMessage(error)); return null; }
        }
        async function cancel() { if (!state.active) return { accepted: false }; try { var response = await api.cancel(); if (!response || Object.keys(response).length !== 1 || typeof response.accepted !== 'boolean') throw Object.assign(Error('INVALID_CANCEL_RESPONSE'), { code: 'INVALID_CANCEL_RESPONSE' }); if (response.accepted) message('info', 'Annullamento richiesto. La commessa attiva termina prima dell’arresto.'); return { accepted: response.accepted }; } catch (error) { message('error', errorMessage(error)); return { accepted: false }; } }
        function initialize() {
            doc.documentElement.classList.add('desktop-mode'); text(byId('analyzer-heading'), 'Analizza e allinea le cartelle'); text(byId('template-status'), 'Nessun template selezionato'); text(byId('target-status'), 'Nessuna cartella selezionata');
            var template = byId('select-template'); if (template) { template.disabled = false; template.addEventListener('click', function () { return select('template'); }); }
            var target = byId('select-target'); if (target) { target.disabled = false; target.addEventListener('click', function () { return select('target'); }); }
            var analyze = byId('analyze-all-folders'); if (analyze) { text(analyze, 'Avvia analisi'); analyze.addEventListener('click', function () { return run('analysis'); }); }
            var align = byId('align-folders'); if (align) { text(align, 'Allinea commessa selezionata'); align.addEventListener('click', function () { return confirmAndAlign('selected'); }); }
            var alignAll = byId('align-all-folders'); if (alignAll) { text(alignAll, 'Allinea tutte le commesse'); alignAll.classList.remove('hidden'); alignAll.addEventListener('click', function () { return confirmAndAlign('all'); }); } var cancelButton = byId('cancel-operation'); if (cancelButton) cancelButton.addEventListener('click', cancel);
            var exportButton = byId('export-report'); if (exportButton) { text(exportButton, 'Salva report PDF'); exportButton.disabled = true; exportButton.classList.add('hidden'); exportButton.setAttribute('aria-hidden', 'true'); exportButton.addEventListener('click', saveReport); }
            Array.prototype.forEach.call(doc.querySelectorAll('.filter-button'), function (button) {
                button.disabled = false;
                button.addEventListener('click', function () {
                    state.filter = button.getAttribute('data-filter') || 'issues';
                    Array.prototype.forEach.call(doc.querySelectorAll('.filter-button'), function (other) { var active = other === button; other.classList.toggle('active', active); other.setAttribute('aria-pressed', String(active)); });
                    if (state.analysis) renderSelectedJob(state.analysis);
                });
            });
            var acceptSelected = byId('accept-selected'); if (acceptSelected) acceptSelected.addEventListener('click', function () { return runAcceptSelected(); });
            var selectAllWarnings = byId('select-all-warnings'); if (selectAllWarnings) selectAllWarnings.addEventListener('change', function () {
                var job = activeJob(); if (!job) return;
                var selection = selectedWarningsFor(job);
                Object.keys(selection).forEach(function (key) { delete selection[key]; });
                if (selectAllWarnings.checked) selectableWarnings(job).forEach(function (key) { selection[key] = true; });
                if (state.analysis) renderSelectedJob(state.analysis);
            });
            var deleteSelected = byId('delete-selected'); if (deleteSelected) deleteSelected.addEventListener('click', function () { return runDeleteSelected(); });
            var selectAll = byId('select-all-extras'); if (selectAll) selectAll.addEventListener('change', function () {
                var job = activeJob(); if (!job) return;
                var selection = selectedExtrasFor(job);
                Object.keys(selection).forEach(function (key) { delete selection[key]; });
                if (selectAll.checked) selectableExtras(job).forEach(function (key) { selection[key] = true; });
                if (state.analysis) renderSelectedJob(state.analysis);
            });
            var search = byId('analysis-search'); if (search) search.addEventListener('input', function () { state.search = search.value || ''; if (state.analysis) renderSelectedJob(state.analysis); });
            state.unsubscribe = api.subscribeProgress(function (progress) { if (publicSafe(progress)) renderProgress(progress); }); lock(false); return true;
        }
        function dispose() { state.generation++; state.active = null; if (state.unsubscribe) { state.unsubscribe(); state.unsubscribe = null; } }
        return Object.freeze({ initialize: initialize, dispose: dispose, select: select, analyze: function () { return run('analysis'); }, align: function () { return confirmAndAlign('selected'); }, alignAll: function () { return confirmAndAlign('all'); }, cancel: cancel, saveReport: saveReport, state: state });
    }
    return Object.freeze({ createDesktopRenderer: createDesktopRenderer, publicSafe: publicSafe });
}));
