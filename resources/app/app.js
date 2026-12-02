(function () {
    'use strict';

    if (window.folderAnalyzerDesktop && window.FolderAnalyzerDesktopRenderer) {
        var desktopRenderer = window.FolderAnalyzerDesktopRenderer.createDesktopRenderer(
            window.folderAnalyzerDesktop,
            document
        );
        desktopRenderer.initialize();
        window.addEventListener('beforeunload', desktopRenderer.dispose, { once: true });
        return;
    }

    var Core = window.FolderAnalyzerCore;
    var FileSystemOps = window.FolderAnalyzerFileSystemOps;
    var AuditLog = window.FolderAnalyzerAuditLog;

    var state = {
        template: null,
        jobs: [],
        activeJob: null,
        analysisFilter: 'issues',
        lastDirectoryHandle: null,
        auditDirectoryHandle: null,
        scanTracker: null,
        alignmentTracker: null,
        operation: null,
        nextOperationId: 1
    };

    function activeOperation() { return state.operation && state.operation.active ? state.operation : null; }

    function setContextControlsLocked(locked) {
        ['select-template', 'select-target'].forEach(function (id) {
            var element = byId(id);
            if (element) element.disabled = locked || (id === 'select-target' && !state.template);
        });
        var cancel = byId('cancel-operation');
        if (cancel) cancel.disabled = !locked;
    }

    function beginOperation(kind, jobs) {
        if (activeOperation()) throw new Error('È già in corso un’operazione. Attendi il completamento o richiedi l’annullamento.');
        var operation = Object.freeze({
            id: state.nextOperationId++, kind: kind, active: true, cancelRequested: false,
            template: state.template, templateTree: state.template && state.template.tree,
            auditDirectoryHandle: state.auditDirectoryHandle,
            jobs: Object.freeze((jobs || []).slice())
        });
        state.operation = operation;
        setContextControlsLocked(true);
        return operation;
    }

    function requestOperationCancel() {
        var current = activeOperation();
        if (!current) return false;
        state.operation = Object.freeze(Object.assign({}, current, { cancelRequested: true }));
        var tracker = current.kind === 'alignment' ? state.alignmentTracker : state.scanTracker;
        if (tracker) {
            tracker.cancelRequested = true;
            tracker.status = 'Annullamento richiesto. La commessa attiva viene completata in sicurezza; le successive non inizieranno.';
            if (current.kind === 'alignment') renderAlignmentProgress(tracker); else renderScanProgress(tracker);
        }
        return true;
    }

    function operationCancelRequested(operation) {
        return !state.operation || state.operation.id !== operation.id || state.operation.cancelRequested;
    }

    function endOperation(operation) {
        if (state.operation && state.operation.id === operation.id) state.operation = null;
        setContextControlsLocked(false);
    }

    function rejectContextChange() {
        if (!activeOperation()) return false;
        showMessage(byId('analyzer-message'), 'warning', 'Non puoi cambiare template, destinazione o commessa durante un’operazione. Richiedi l’annullamento e attendi la fine della commessa attiva.');
        return true;
    }

    function byId(id) {
        return document.getElementById(id);
    }

    function setHidden(element, hidden) {
        element.classList.toggle('hidden', hidden);
    }

    function showMessage(element, type, text) {
        element.className = 'message ' + type;
        element.textContent = text;
        element.setAttribute('role', type === 'error' ? 'alert' : 'status');
        element.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
        element.classList.remove('hidden');
    }

    function clearMessage(element) {
        element.textContent = '';
        element.className = 'message hidden';
        element.setAttribute('role', 'status');
        element.setAttribute('aria-live', 'polite');
    }

    function errorText(error, fallback) {
        if (!error) return fallback;
        if (error.name === 'AbortError') return '';
        return error.message || fallback;
    }

    function errorDetail(error, fallback) {
        var text = errorText(error, fallback);
        if (error && error.code) text = '[' + error.code + '] ' + text;
        if (error && error.rollbackIncomplete) text += ' Il rollback potrebbe essere incompleto.';
        if (error && error.mergeRecoverable) text += ' Stato recuperabile: il merge può essere ripreso senza sovrascrivere la destinazione.';
        if (error && error.completedMoves && error.completedMoves.length) {
            text += ' Spostamenti già completati: ' + error.completedMoves.map(function (move) {
                if (!move || typeof move !== 'object') return String(move);
                return pathText(move.source || []) + ' → ' + pathText(move.destination || []);
            }).join(', ') + '.';
        }
        if (error && error.sourceDirectoryEmpty === true) text += ' La cartella sorgente è vuota ma non è stata rimossa.';
        if (error && error.sourceDirectoryEmpty === false) text += ' La sorgente contiene ancora elementi e resta recuperabile.';
        if (error && error.destinationPath) text += ' Destinazione interessata: ' + pathText(error.destinationPath) + '.';
        if (error && error.sourcePath) text += ' Sorgente interessata: ' + pathText(error.sourcePath) + '.';
        if (error && error.operationId) text += ' Operazione: ' + String(error.operationId) + '.';
        if (error && Array.isArray(error.remaining) && error.remaining.length) {
            text += ' Elementi rimanenti: ' + error.remaining.map(function (item) {
                return pathText(Array.isArray(item) ? item : [String(item)]);
            }).join(', ') + '.';
        }
        if (error && error.rollback) {
            if (error.rollback.status === 'completed') text += ' Rollback completato.';
            else if (error.rollback.status === 'incomplete') text += ' Rollback incompleto.';
            else text += ' Rollback non eseguito.';
            if (Array.isArray(error.rollback.ownedArtifacts) && error.rollback.ownedArtifacts.length) {
                text += ' Artefatti con ownership: ' + error.rollback.ownedArtifacts.map(function (artifact) {
                    if (!artifact || typeof artifact !== 'object') return String(artifact);
                    return String(artifact.name || '') + (artifact.ownershipTokenPresent ? ' (token presente)' : ' (token assente)');
                }).join(', ') + '.';
            }
        }
        return text;
    }

    function setBusy(button, busy, busyText) {
        if (busy) {
            if (!Object.prototype.hasOwnProperty.call(button.dataset, 'originalText')) {
                button.dataset.originalText = button.textContent;
                button.dataset.originalDisabled = String(button.disabled);
            }
            button.textContent = busyText;
            button.disabled = true;
            button.setAttribute('aria-busy', 'true');
        } else {
            button.textContent = button.dataset.originalText || button.textContent;
            button.disabled = button.dataset.originalDisabled === 'true';
            delete button.dataset.originalText;
            delete button.dataset.originalDisabled;
            button.removeAttribute('aria-busy');
        }
    }

    function elapsedSeconds(tracker) {
        return Math.max(0, (Date.now() - tracker.startedAt) / 1000);
    }

    function formatDuration(seconds) {
        if (seconds < 10) return seconds.toFixed(1) + ' s';
        if (seconds < 60) return Math.round(seconds) + ' s';
        var rounded = Math.round(seconds);
        var hours = Math.floor(rounded / 3600);
        var minutes = Math.floor((rounded % 3600) / 60);
        var remainingSeconds = rounded % 60;
        if (hours) return hours + ' h ' + minutes + ' min';
        return minutes + ' min ' + remainingSeconds + ' s';
    }

    function formatElapsed(tracker) {
        return formatDuration(elapsedSeconds(tracker));
    }

    function alignmentProgressRatio(tracker) {
        if (!tracker.active) return tracker.outcome === 'annullato' || tracker.outcome === 'errore'
            ? tracker.progressRatio : 1;
        if (tracker.phaseKey === 'permission') return 0.02;
        if (tracker.phaseKey === 'preparing') {
            return tracker.totalJobs ? 0.15 * tracker.preparedJobs / tracker.totalJobs : 0.15;
        }
        if (tracker.phaseKey === 'confirming') return 0.15;
        if (tracker.phaseKey === 'aligning') {
            return 0.15 + 0.8 * (tracker.runnableJobs
                ? tracker.processedJobs / tracker.runnableJobs
                : 0);
        }
        if (tracker.phaseKey === 'logging') return 0.97;
        return tracker.progressRatio || 0;
    }

    function alignmentEtaText(tracker) {
        if (!tracker.active) return tracker.outcome === 'completato' || tracker.outcome === 'completato con avvisi'
            ? 'Terminato'
            : 'Non disponibile';
        if (tracker.phaseKey !== 'aligning' || !tracker.processedJobs || !tracker.alignmentStartedAt) {
            return 'Calcolo dopo la prima commessa';
        }
        var elapsed = Math.max(0.1, (Date.now() - tracker.alignmentStartedAt) / 1000);
        var average = elapsed / tracker.processedJobs;
        var remaining = Math.max(0, tracker.runnableJobs - tracker.processedJobs);
        return remaining ? 'Circa ' + formatDuration(average * remaining) : 'Meno di un minuto';
    }

    function alignmentDebugLines(tracker) {
        var lines = [
            'Stato: ' + tracker.outcome,
            'Fase: ' + tracker.phase,
            'Commessa corrente: ' + (tracker.currentJob || '-'),
            'Preparazione: ' + tracker.preparedJobs + '/' + tracker.totalJobs,
            'Processate: ' + tracker.processedJobs + '/' + tracker.runnableJobs,
            'Completate: ' + tracker.completedJobs,
            'Errori: ' + tracker.failedJobs,
            'Cartelle rilette durante la verifica: ' + tracker.folders,
            'File rilevati durante la verifica: ' + tracker.files,
            'Ultimo percorso: ' + (tracker.currentPath || '-'),
            'Tempo trascorso: ' + formatElapsed(tracker),
            'Tempo residuo stimato: ' + alignmentEtaText(tracker)
        ];
        if (tracker.errorName) lines.push('Errore tecnico: ' + tracker.errorName);
        if (tracker.errorCode) lines.push('Codice errore: ' + tracker.errorCode);
        if (tracker.errorMessage) lines.push('Dettaglio errore: ' + tracker.errorMessage);
        return lines;
    }

    function renderAlignmentProgress(tracker) {
        if (!tracker || state.alignmentTracker !== tracker) return;
        var panel = byId('alignment-progress');
        if (!panel) return;
        var ratio = Math.max(0, Math.min(1, alignmentProgressRatio(tracker)));
        tracker.progressRatio = ratio;
        setHidden(panel, false);
        panel.classList.toggle('running', tracker.active);
        panel.classList.toggle('complete', tracker.outcome === 'completato');
        panel.classList.toggle('warning', tracker.outcome === 'completato con avvisi');
        panel.classList.toggle('failed', tracker.outcome === 'errore');
        panel.classList.toggle('cancelled', tracker.outcome === 'annullato');
        byId('alignment-progress-title').textContent = tracker.title;
        byId('alignment-progress-elapsed').textContent = formatElapsed(tracker);
        byId('alignment-progress-completed').textContent = String(tracker.completedJobs);
        byId('alignment-progress-failed').textContent = String(tracker.failedJobs);
        byId('alignment-progress-current').textContent = tracker.currentJob || '—';
        var displayedTotal = tracker.phaseKey === 'permission' || tracker.phaseKey === 'preparing'
            ? tracker.totalJobs
            : tracker.runnableJobs;
        byId('alignment-progress-total').textContent = String(displayedTotal);
        byId('alignment-progress-prepared').textContent = tracker.preparedJobs + '/' + tracker.totalJobs;
        byId('alignment-progress-folders').textContent = String(tracker.folders);
        byId('alignment-progress-eta').textContent = alignmentEtaText(tracker);
        byId('alignment-progress-status').textContent = tracker.status;
        byId('alignment-progress-value').style.transform = 'scaleX(' + ratio + ')';
        var track = byId('alignment-progress-track');
        track.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
        track.setAttribute('aria-valuetext', tracker.status);
        byId('alignment-progress-debug').textContent = alignmentDebugLines(tracker).join('\n');
    }

    function startAlignmentTracker(jobs, batch) {
        if (state.alignmentTracker && state.alignmentTracker.timerId && typeof window.clearInterval === 'function') {
            window.clearInterval(state.alignmentTracker.timerId);
        }
        var tracker = {
            title: batch ? 'Allineamento di tutte le commesse' : 'Allineamento commessa',
            active: true,
            outcome: 'in corso',
            phaseKey: 'permission',
            phase: 'Verifica permessi',
            status: 'Verifica dei permessi di scrittura in corso...',
            startedAt: Date.now(),
            alignmentStartedAt: 0,
            totalJobs: jobs.length,
            runnableJobs: 0,
            preparedJobs: 0,
            processedJobs: 0,
            completedJobs: 0,
            failedJobs: 0,
            folders: 0,
            files: 0,
            accessConfirmed: false,
            currentJob: '',
            currentPath: '',
            errorName: '',
            errorCode: '',
            errorMessage: '',
            progressRatio: 0,
            timerId: null,
            semaphore: createDirectorySemaphore(6)
        };
        state.alignmentTracker = tracker;
        if (typeof window.setInterval === 'function') {
            tracker.timerId = window.setInterval(function () { renderAlignmentProgress(tracker); }, 250);
        }
        renderAlignmentProgress(tracker);
        return tracker;
    }

    function finishAlignmentTracker(tracker, outcome, status, error) {
        if (!tracker) return;
        tracker.active = false;
        tracker.outcome = outcome;
        tracker.status = status;
        if (outcome === 'completato' || outcome === 'completato con avvisi') tracker.progressRatio = 1;
        if (error) {
            tracker.errorName = error.name || 'Error';
            tracker.errorCode = error.code || '';
            tracker.errorMessage = error.message || String(error);
            if (error.scanPath) tracker.currentPath = error.scanPath;
        }
        if (tracker.timerId && typeof window.clearInterval === 'function') {
            window.clearInterval(tracker.timerId);
            tracker.timerId = null;
        }
        renderAlignmentProgress(tracker);
    }

    function browserDiagnostic() {
        var navigatorObject = window.navigator || {};
        var locationObject = window.location || {};
        return [
            'API cartelle: ' + (hasDirectoryPicker() ? 'disponibile' : 'non disponibile'),
            'Contesto sicuro: ' + (window.isSecureContext === false ? 'no' : 'sì'),
            'Protocollo pagina: ' + (locationObject.protocol || 'non disponibile'),
            'Browser: ' + (navigatorObject.userAgent || 'non disponibile')
        ];
    }

    function scanDebugLines(tracker) {
        var lines = [
            'Stato: ' + tracker.outcome,
            'Fase: ' + tracker.phase,
            'Cartella selezionata: ' + (tracker.handleName || 'non ancora restituita dal browser'),
            'Permesso lettura: ' + tracker.readPermission,
            'Accesso filesystem: ' + (tracker.accessConfirmed ? 'confermato' : 'non ancora confermato'),
            'Ultima cartella letta: ' + (tracker.currentPath || '—'),
            'Cartelle lette: ' + tracker.folders,
            'File rilevati: ' + tracker.files,
            'Processate: ' + tracker.processedJobs + '/' + tracker.totalJobs,
            'Completate: ' + tracker.completedJobs,
            'Fallite: ' + tracker.failedJobs,
            'Commessa attiva: ' + (tracker.currentJob || '—'),
            'Tempo: ' + formatElapsed(tracker)
        ];
        if (tracker.errorName) lines.push('Errore tecnico: ' + tracker.errorName);
        if (tracker.errorCode) lines.push('Codice errore: ' + tracker.errorCode);
        if (tracker.errorMessage) lines.push('Dettaglio errore: ' + tracker.errorMessage);
        return lines.concat(browserDiagnostic());
    }

    function renderScanProgress(tracker) {
        if (!tracker || state.scanTracker !== tracker) return;
        var panel = byId('scan-progress');
        if (!panel) return;
        setHidden(panel, false);
        panel.classList.toggle('running', tracker.active);
        panel.classList.toggle('complete', tracker.outcome === 'completata');
        panel.classList.toggle('failed', tracker.outcome === 'errore');
        panel.classList.toggle('cancelled', tracker.outcome === 'annullata o rifiutata');
        byId('scan-progress-title').textContent = tracker.title;
        byId('scan-progress-elapsed').textContent = formatElapsed(tracker);
        byId('scan-progress-folders').textContent = String(tracker.folders);
        byId('scan-progress-files').textContent = String(tracker.files);
        var completed = byId('scan-progress-completed');
        if (completed) completed.textContent = String(tracker.completedJobs);
        var total = byId('scan-progress-total');
        if (total) total.textContent = String(tracker.totalJobs);
        var failed = byId('scan-progress-failed');
        if (failed) failed.textContent = String(tracker.failedJobs);
        var current = byId('scan-progress-current');
        if (current) current.textContent = tracker.currentJob || '—';
        var eta = byId('scan-progress-eta');
        if (eta) {
            var workElapsed = tracker.workStartedAt ? (Date.now() - tracker.workStartedAt) / 1000 : 0;
            eta.textContent = tracker.processedJobs && tracker.totalJobs > tracker.processedJobs
                ? formatDuration((workElapsed / tracker.processedJobs) * (tracker.totalJobs - tracker.processedJobs))
                : tracker.processedJobs >= tracker.totalJobs && tracker.totalJobs ? '0 s' : 'da calcolare';
        }

        var access = byId('scan-progress-access');
        access.textContent = tracker.accessConfirmed ? 'Accesso confermato' : 'Accesso da verificare';
        access.classList.toggle('confirmed', tracker.accessConfirmed);
        access.classList.toggle('pending', !tracker.accessConfirmed);

        var status = tracker.status;
        if (tracker.active && elapsedSeconds(tracker) >= 8) {
            status = tracker.accessConfirmed
                ? 'Accesso confermato. La cartella risponde, ma la scansione è lenta: probabile latenza di rete o molti elementi.'
                : 'Il browser non ha ancora confermato l’accesso. Verifica connessione, credenziali e disponibilità della cartella di rete.';
        }
        byId('scan-progress-status').textContent = status;
        byId('scan-progress-track').setAttribute('aria-valuetext', status);
        byId('scan-progress-debug').textContent = scanDebugLines(tracker).join('\n');
    }

    function startScanTracker(title) {
        if (state.scanTracker && state.scanTracker.timerId && typeof window.clearInterval === 'function') {
            window.clearInterval(state.scanTracker.timerId);
        }
        var tracker = {
            title: title,
            active: true,
            outcome: 'in corso',
            phase: 'Attesa selezione cartella',
            status: 'Scegli la cartella nel selettore di Windows.',
            startedAt: Date.now(),
            folders: 0,
            files: 0,
            totalJobs: 0,
            processedJobs: 0,
            completedJobs: 0,
            failedJobs: 0,
            currentJob: '',
            workStartedAt: null,
            cancelRequested: false,
            currentPath: '',
            handleName: '',
            readPermission: 'non disponibile',
            accessConfirmed: false,
            errorName: '',
            errorCode: '',
            errorMessage: '',
            timerId: null,
            semaphore: createDirectorySemaphore(6)
        };
        state.scanTracker = tracker;
        if (typeof window.setInterval === 'function') {
            tracker.timerId = window.setInterval(function () { renderScanProgress(tracker); }, 250);
        }
        renderScanProgress(tracker);
        return tracker;
    }

    async function setScanHandle(tracker, handle) {
        tracker.handleName = handle && handle.name ? handle.name : '(senza nome)';
        tracker.phase = 'Verifica permesso di lettura';
        tracker.status = 'Cartella ricevuta dal browser. Verifica accesso in corso…';
        if (handle && typeof handle.queryPermission === 'function') {
            try {
                tracker.readPermission = await handle.queryPermission({ mode: 'read' });
            } catch (error) {
                tracker.readPermission = 'verifica non riuscita (' + (error.name || 'errore') + ')';
            }
        } else {
            tracker.readPermission = 'API permessi non esposta';
        }
        renderScanProgress(tracker);
    }

    function finishScanTracker(tracker, outcome, status, error) {
        if (!tracker) return;
        tracker.active = false;
        tracker.outcome = outcome;
        tracker.status = status;
        if (error) {
            tracker.errorName = error.name || 'Error';
            tracker.errorCode = error.code || '';
            tracker.errorMessage = error.message || String(error);
            if (error.scanPath) tracker.currentPath = error.scanPath;
        }
        if (tracker.timerId && typeof window.clearInterval === 'function') {
            window.clearInterval(tracker.timerId);
            tracker.timerId = null;
        }
        renderScanProgress(tracker);
    }

    function selectionFailureText(error, subject) {
        if (!error) return 'Non è stato possibile leggere ' + subject + '.';
        if (error.name === 'AbortError') {
            return 'Selezione annullata oppure cartella rifiutata dal browser. Per una cartella di rete apri la destinazione reale dal selettore; se necessario mappala come unità Windows (per esempio Z:).';
        }
        if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
            return 'Accesso negato dal browser. Verifica i permessi e prova la cartella di rete tramite un’unità Windows mappata.';
        }
        if (error.name === 'NotFoundError') {
            return 'La cartella non è più raggiungibile. Controlla rete, VPN e collegamento, poi selezionala di nuovo.';
        }
        if (error.name === 'NotReadableError') {
            return 'La cartella è stata selezionata ma non è leggibile. Controlla credenziali e permessi della condivisione di rete.';
        }
        return error.message || ('Non è stato possibile leggere ' + subject + '.');
    }

    function createDirectorySemaphore(limit) {
        var active = 0;
        var waiting = [];

        function release() {
            active -= 1;
            if (waiting.length) waiting.shift()();
        }

        return {
            async run(task) {
                if (active >= limit) {
                    await new Promise(function (resolve) { waiting.push(resolve); });
                }
                active += 1;
                try {
                    return await task();
                } finally {
                    release();
                }
            }
        };
    }

    async function mapWithConcurrency(items, limit, worker) {
        var results = new Array(items.length);
        var nextIndex = 0;

        async function runWorker() {
            while (nextIndex < items.length) {
                var index = nextIndex;
                nextIndex += 1;
                results[index] = await worker(items[index], index);
            }
        }

        var workers = [];
        var workerCount = Math.min(limit, items.length);
        for (var index = 0; index < workerCount; index += 1) workers.push(runWorker());
        await Promise.all(workers);
        return results;
    }

    function makeNode() {
        return { children: Object.create(null), containedFiles: [] };
    }

    /**
     * Scan a job conservatively: only its immediate managed branches are
     * descended into. The option is never used while scanning the template.
     */
    async function scanDirectory(directoryHandle, options) {
        var root = makeNode();
        var filterTopLevel = Boolean(options && options.filterTopLevel);
        var tracker = options && options.tracker;
        var basePath = options && options.basePath ? options.basePath : directoryHandle.name;
        var activityJob = options && options.activityJob;
        var semaphore = options && options.semaphore
            ? options.semaphore
            : tracker && tracker.semaphore
                ? tracker.semaphore
                : createDirectorySemaphore(6);

        async function visit(handle, node, depth, pathSegments) {
            var displayPath = pathSegments.join('\\');
            var childDirectories = [];
            try {
                await semaphore.run(async function () {
                    if (tracker) {
                        tracker.phase = 'Lettura struttura';
                        if (activityJob) tracker.currentJob = activityJob;
                        tracker.currentPath = displayPath;
                        tracker.folders += 1;
                        tracker.status = 'Lettura: ' + displayPath;
                        renderScanProgress(tracker);
                    }
                    for await (var entry of handle.values()) {
                        if (tracker) tracker.accessConfirmed = true;
                        if (entry.kind === 'file') {
                            node.containedFiles.push(entry.name);
                            if (tracker) tracker.files += 1;
                            continue;
                        }
                        if (filterTopLevel && depth === 0 && !Core.isManagedTopLevelFolder(entry.name)) {
                            continue;
                        }
                        var child = makeNode();
                        node.children[entry.name] = child;
                        childDirectories.push({
                            handle: entry,
                            node: child,
                            pathSegments: pathSegments.concat(entry.name)
                        });
                    }
                });
                if (tracker) tracker.accessConfirmed = true;
            } catch (error) {
                if (error && typeof error === 'object' && !error.scanPath) error.scanPath = displayPath;
                throw error;
            }
            await Promise.all(childDirectories.map(function (childDirectory) {
                return visit(
                    childDirectory.handle,
                    childDirectory.node,
                    depth + 1,
                    childDirectory.pathSegments
                );
            }));
        }

        await visit(directoryHandle, root, 0, [basePath]);
        return root.children;
    }

    function hasDirectoryPicker() {
        return typeof window.showDirectoryPicker === 'function';
    }

    function directoryPickerOptions(mode) {
        var options = { mode: mode };
        if (state.lastDirectoryHandle) options.startIn = state.lastDirectoryHandle;
        return options;
    }

    function isStalePickerStartError(error) {
        return error && ['TypeError', 'NotFoundError', 'DataError', 'InvalidStateError'].indexOf(error.name) !== -1;
    }

    async function pickDirectory(mode) {
        var options = directoryPickerOptions(mode);
        try {
            return await window.showDirectoryPicker(options);
        } catch (error) {
            if (!options.startIn || error.name === 'AbortError' || !isStalePickerStartError(error)) throw error;
            return window.showDirectoryPicker({ mode: mode });
        }
    }

    async function requestWritePermission(handle) {
        var options = { mode: 'readwrite' };
        if (!handle || typeof handle.queryPermission !== 'function') return Boolean(handle);
        if (await handle.queryPermission(options) === 'granted') return true;
        if (typeof handle.requestPermission !== 'function') return false;
        return (await handle.requestPermission(options)) === 'granted';
    }

    function updateTemplateStatus() {
        var label = state.template
            ? 'Caricato: ' + state.template.displayName
            : 'Nessun template selezionato';
        var element = byId('template-status');
        element.textContent = label;
        element.classList.toggle('loaded', Boolean(state.template));
    }

    async function chooseTemplate(triggerButton, suppliedHandle) {
        if (rejectContextChange()) return false;
        var message = byId('analyzer-message');
        if (!hasDirectoryPicker()) {
            showMessage(message, 'error', 'Questo browser non consente di scegliere cartelle. Apri index.html con una versione recente di Chrome o Edge.');
            return;
        }

        clearMessage(message);
        setBusy(triggerButton, true, 'Lettura template…');
        var tracker = startScanTracker('Verifica template');
        try {
            var handle = suppliedHandle || await pickDirectory('read');
            await setScanHandle(tracker, handle);
            state.lastDirectoryHandle = handle;
            var scannedTree = await scanDirectory(handle, { tracker: tracker, basePath: handle.name });
            var roles = Core.resolveTemplateRoles(scannedTree);
            if (!roles.valid) throw new Error(roles.errors.join(' '));

            state.template = {
                sourceHandle: handle,
                tree: roles.root,
                roles: roles,
                displayName: roles.rootName || handle.name
            };
            state.jobs = [];
            state.activeJob = null;
            setHidden(byId('jobs-section'), true);
            setHidden(byId('analysis-section'), true);
            byId('target-status').textContent = 'Template pronto: scegli la cartella da controllare';
            byId('target-status').classList.remove('loaded');
            updateTemplateStatus();
            byId('select-target').disabled = false;
            finishScanTracker(
                tracker,
                'completata',
                'Accesso confermato: template letto correttamente (' + tracker.folders + ' cartelle, ' + tracker.files + ' file).'
            );
            showMessage(message, 'success', 'Template valido caricato. Ora puoi scegliere una singola commessa o il suo contenitore.');
        } catch (error) {
            var cancelled = error && error.name === 'AbortError';
            var text = selectionFailureText(error, 'il template');
            finishScanTracker(tracker, cancelled ? 'annullata o rifiutata' : 'errore', text, error);
            showMessage(message, cancelled ? 'warning' : 'error', text);
        } finally {
            setBusy(triggerButton, false);
        }
    }

    function looksLikeJobRoot(name) {
        return Boolean(Core.parseJobRootName(String(name || '').trim()));
    }

    async function refreshJob(job, tracker, basePath) {
        job.tree = await scanDirectory(job.handle, {
            filterTopLevel: true,
            tracker: tracker,
            basePath: basePath || job.name,
            activityJob: job.name
        });
        var templateTree = tracker && tracker.operationContext
            ? tracker.operationContext.templateTree : state.template.tree;
        job.comparison = Core.compareJob(templateTree, job.tree, job.name);
        return job;
    }

    async function analyzeJob(handle, tracker, basePath) {
        return refreshJob(
            { name: handle.name, handle: handle, tree: null, comparison: null, parentHandle: null },
            tracker,
            basePath
        );
    }

    async function chooseTarget(suppliedHandle) {
        if (rejectContextChange()) return false;
        var button = byId('select-target');
        var message = byId('analyzer-message');
        if (!state.template) {
            showMessage(message, 'warning', 'Carica prima il template aziendale.');
            return;
        }
        if (!hasDirectoryPicker()) {
            showMessage(message, 'error', 'Apri il programma con Chrome o Edge per selezionare cartelle locali.');
            return;
        }

        clearMessage(message);
        setBusy(button, true, 'Analisi in corso…');
        var tracker = startScanTracker('Verifica cartella da analizzare');
        try {
            var selectedHandle = suppliedHandle || await pickDirectory('read');
            await setScanHandle(tracker, selectedHandle);
            state.lastDirectoryHandle = selectedHandle;
            state.jobs = [];
            state.activeJob = null;
            state.auditDirectoryHandle = null;
            setHidden(byId('jobs-section'), true);
            setHidden(byId('analysis-section'), true);
            var jobs = [];

            if (looksLikeJobRoot(selectedHandle.name)) {
                jobs.push(await analyzeJob(selectedHandle, tracker, selectedHandle.name));
            } else {
                state.auditDirectoryHandle = selectedHandle;
                tracker.phase = 'Lettura contenitore commesse';
                tracker.currentPath = selectedHandle.name;
                tracker.folders += 1;
                try {
                    for await (var entry of selectedHandle.values()) {
                        tracker.accessConfirmed = true;
                        if (entry.kind === 'file') {
                            tracker.files += 1;
                            continue;
                        }
                        if (!looksLikeJobRoot(entry.name)) continue;
                        jobs.push({
                            name: entry.name,
                            handle: entry,
                            tree: null,
                            comparison: null,
                            parentHandle: selectedHandle,
                            pending: true,
                            loading: false
                        });
                    }
                    tracker.accessConfirmed = true;
                } catch (containerError) {
                    if (containerError && typeof containerError === 'object' && !containerError.scanPath) {
                        containerError.scanPath = selectedHandle.name;
                    }
                    throw containerError;
                }
            }

            jobs.sort(function (left, right) {
                return left.name.localeCompare(right.name, 'it', { numeric: true, sensitivity: 'base' });
            });
            if (!jobs.length) {
                throw new Error('Nessuna cartella commessa valida trovata. Il nome deve iniziare con C seguito da quattro cifre.');
            }

            state.jobs = jobs;
            if (!jobs.some(function (job) { return job.comparison; })) {
                tracker.phase = 'Analisi prima commessa';
                tracker.status = 'Contenitore letto: ' + jobs.length + ' commesse trovate. Analisi della prima in corso…';
                jobs[0].loading = true;
                try {
                    await refreshJob(
                        jobs[0],
                        tracker,
                        selectedHandle.name + '\\' + jobs[0].name
                    );
                    jobs[0].pending = false;
                } catch (firstJobError) {
                    jobs[0].error = firstJobError;
                } finally {
                    jobs[0].loading = false;
                }
            }
            state.activeJob = jobs.find(function (job) { return job.comparison && !job.error; }) || null;
            byId('target-status').textContent = 'Caricato: ' + selectedHandle.name;
            byId('target-status').classList.add('loaded');
            renderJobs();
            if (!state.activeJob) throw new Error('Le cartelle rilevate non possono essere confrontate. Controlla i nomi e riprova.');

            renderAnalysis();
            finishScanTracker(
                tracker,
                'completata',
                jobs.length === 1
                    ? 'Accesso confermato: analisi completata (' + tracker.folders + ' cartelle, ' + tracker.files + ' file).'
                    : 'Accesso confermato: ' + jobs.length + ' commesse trovate. La prima è stata analizzata; le altre verranno lette quando le selezioni.'
            );
            showMessage(message, 'success', jobs.length === 1
                ? 'Commessa analizzata correttamente.'
                : jobs.length + ' commesse trovate. La prima è pronta; seleziona una riga per analizzare le altre.');
        } catch (error) {
            var cancelled = error && error.name === 'AbortError';
            var text = selectionFailureText(error, 'la cartella selezionata');
            finishScanTracker(tracker, cancelled ? 'annullata o rifiutata' : 'errore', text, error);
            showMessage(message, cancelled ? 'warning' : 'error', text);
        } finally {
            setBusy(button, false);
        }
    }

    async function activateJob(job) {
        if (rejectContextChange()) return false;
        if (!job || job.error || job.loading) return;
        if (job.comparison) {
            state.activeJob = job;
            renderJobs();
            renderAnalysis();
            return;
        }

        var tracker = startScanTracker('Analisi commessa ' + job.name);
        var message = byId('analyzer-message');
        job.loading = true;
        clearMessage(message);
        renderJobs();
        try {
            await setScanHandle(tracker, job.handle);
            await refreshJob(
                job,
                tracker,
                job.parentHandle ? job.parentHandle.name + '\\' + job.name : job.name
            );
            job.pending = false;
            state.activeJob = job;
            finishScanTracker(
                tracker,
                'completata',
                'Accesso confermato: commessa analizzata (' + tracker.folders + ' cartelle, ' + tracker.files + ' file).'
            );
            renderJobs();
            renderAnalysis();
            showMessage(message, 'success', 'Commessa analizzata correttamente.');
        } catch (error) {
            job.error = error;
            var text = selectionFailureText(error, 'la commessa ' + job.name);
            finishScanTracker(tracker, 'errore', text, error);
            renderJobs();
            showMessage(message, 'error', text);
        } finally {
            job.loading = false;
            renderJobs();
        }
    }

    function renderJobs() {
        var section = byId('jobs-section');
        var list = byId('jobs-list');
        list.replaceChildren();
        byId('jobs-count').textContent = String(state.jobs.length);

        state.jobs.forEach(function (job) {
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'job-button';
            var active = state.activeJob === job;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));

            var name = document.createElement('span');
            name.className = 'job-name';
            name.textContent = job.name;
            button.appendChild(name);

            if (job.loading) {
                var loading = document.createElement('span');
                loading.className = 'job-stat job-pending';
                loading.textContent = 'Analisi in corso…';
                button.appendChild(loading);
                button.disabled = true;
            } else if (job.error) {
                var error = document.createElement('span');
                error.className = 'job-stat';
                error.textContent = errorText(job.error, 'Errore di lettura');
                button.appendChild(error);
                button.disabled = true;
            } else if (!job.comparison) {
                var pending = document.createElement('span');
                pending.className = 'job-stat job-pending';
                pending.textContent = 'Clicca per analizzare';
                button.appendChild(pending);
                button.addEventListener('click', function () { activateJob(job); });
            } else {
                var metrics = job.comparison.metrics;
                [
                    ['Conformità', metrics.score + '%', ''],
                    ['Mancanti', metrics.missing, ''],
                    ['Extra', metrics.extra, 'optional'],
                    ['Rinomina', metrics.renameSuggested, 'optional'],
                    ['Avvisi file', metrics.contentWarnings, 'optional']
                ].forEach(function (value) {
                    var stat = document.createElement('span');
                    stat.className = 'job-stat ' + value[2];
                    var strong = document.createElement('strong');
                    strong.textContent = String(value[1]);
                    stat.appendChild(strong);
                    stat.appendChild(document.createTextNode(value[0]));
                    button.appendChild(stat);
                });
                button.addEventListener('click', function () {
                    activateJob(job);
                });
            }
            list.appendChild(button);
        });
        setHidden(section, false);
    }

    function statusLabel(status) {
        return {
            match: 'Conforme',
            missing: 'Mancante',
            extra: 'Extra',
            'rename-suggested': 'Da rinominare',
            'content-warning': 'File da verificare'
        }[status] || status;
    }

    function entryPath(entry) {
        if (entry.role === 'root') return state.activeJob ? state.activeJob.name : '';
        var path = entry.status === 'missing' ? entry.expectedPathSegments : entry.actualPathSegments;
        return (path || entry.pathSegments || []).join('\\');
    }

    function entryDetail(entry) {
        if (entry.status === 'missing') return 'Richiesta dal template.';
        if (entry.status === 'extra') return 'Allinea struttura la elimina solo se è completamente vuota; il log CSV indica eventuali blocchi.';
        if (entry.status === 'rename-suggested') {
            return entry.role === 'root'
                ? 'Nome atteso: ' + entry.renameTo + '. La cartella principale va rinominata con l’utilità dedicata, non dal browser.'
                : 'Nome atteso: ' + entry.renameTo;
        }
        if (entry.status === 'content-warning') return entry.detail || 'Contenuto da verificare.';
        return 'Struttura corretta.';
    }

    function filteredEntries(entries) {
        if (state.analysisFilter === 'all') return entries;
        if (state.analysisFilter === 'issues') return entries.filter(function (entry) { return entry.status !== 'match'; });
        return entries.filter(function (entry) { return entry.status === state.analysisFilter; });
    }

    function hasAlignmentActions(job) {
        if (!job || !job.comparison) return false;
        return Boolean(
            job.comparison.missing.length
            || job.comparison.renameSuggestions.length
            || job.comparison.extras.length
            || job.comparison.contentWarnings.length
        );
    }

    function renderAnalysis() {
        if (!state.activeJob || state.activeJob.error) return;
        var comparison = state.activeJob.comparison;
        var metrics = comparison.metrics;
        byId('analysis-title').textContent = state.activeJob.name;
        byId('metric-score').textContent = metrics.score + '%';
        byId('metric-progress').style.transform = 'scaleX(' + (metrics.score / 100) + ')';
        byId('metric-progress-track').setAttribute('aria-valuenow', String(metrics.score));
        byId('metric-match').textContent = String(metrics.match);
        byId('metric-missing').textContent = String(metrics.missing);
        byId('metric-extra').textContent = String(metrics.extra);
        byId('metric-rename').textContent = String(metrics.renameSuggested);
        byId('metric-content-warning').textContent = String(metrics.contentWarnings);
        byId('align-folders').disabled = !hasAlignmentActions(state.activeJob);
        byId('analyze-all-folders').disabled = state.jobs.length < 2
            || !state.jobs.some(function (job) { return !job.error && !job.comparison; });
        byId('align-all-folders').disabled = state.jobs.length < 2;

        var tbody = byId('analysis-rows');
        tbody.replaceChildren();
        var entries = filteredEntries(comparison.entries);
        if (!entries.length) {
            var emptyRow = document.createElement('tr');
            var emptyCell = document.createElement('td');
            emptyCell.colSpan = 3;
            emptyCell.className = 'empty-state';
            emptyCell.textContent = state.analysisFilter === 'issues'
                ? 'Nessuna anomalia: la struttura gestita è conforme.'
                : 'Nessuna cartella per questo filtro.';
            emptyRow.appendChild(emptyCell);
            tbody.appendChild(emptyRow);
        } else {
            entries.forEach(function (entry) {
                var row = document.createElement('tr');
                var statusCell = document.createElement('td');
                statusCell.dataset.label = 'Stato';
                var badge = document.createElement('span');
                badge.className = 'status-badge status-' + entry.status;
                badge.textContent = statusLabel(entry.status);
                statusCell.appendChild(badge);

                var pathCell = document.createElement('td');
                pathCell.className = 'path-cell';
                pathCell.dataset.label = 'Percorso';
                pathCell.textContent = entryPath(entry);

                var detailCell = document.createElement('td');
                detailCell.className = 'detail-cell';
                detailCell.dataset.label = 'Dettaglio';
                detailCell.textContent = entryDetail(entry);
                row.appendChild(statusCell);
                row.appendChild(pathCell);
                row.appendChild(detailCell);
                tbody.appendChild(row);
            });
        }
        setHidden(byId('analysis-section'), false);
    }

    async function getDirectoryAt(root, segments) {
        var current = root;
        for (var index = 0; index < segments.length; index += 1) {
            current = await current.getDirectoryHandle(segments[index], { create: false });
        }
        return current;
    }

    async function existingDirectoryAt(root, segments) {
        try {
            return await getDirectoryAt(root, segments);
        } catch (error) {
            if (error && error.name === 'NotFoundError') return null;
            throw error;
        }
    }

    function pathText(path) {
        return Array.isArray(path) ? path.join('\\') : (path || '');
    }

    function addAudit(rows, action, outcome, source, destination, detail) {
        rows.push({
            timestamp: new Date().toISOString(),
            commessa: rows.commessa || '',
            azione: action,
            esito: outcome,
            percorso_origine: pathText(source),
            percorso_destinazione: pathText(destination),
            dettaglio: detail || ''
        });
    }

    function plural(count, one, many) {
        return count === 1 ? one : many;
    }

    function nonEmptyDetail(item) {
        var parts = [];
        if (item.files) parts.push(item.files + ' ' + plural(item.files, 'file', 'file'));
        if (item.directories) parts.push(item.directories + ' ' + plural(item.directories, 'sottocartella', 'sottocartelle'));
        if (item.reason === 'changed-not-empty') {
            return 'Cartella non eliminata: è diventata non vuota durante l’allineamento (' + parts.join(' e ') + ').';
        }
        return 'Cartella non eliminata: contiene ' + parts.join(' e ') + '.';
    }

    function auditRemovalReport(rows, report) {
        report.skipped.forEach(function (item) {
            var detail = item.reason === 'not-found'
                ? 'Cartella non eliminata: non era più presente al momento del controllo.'
                : nonEmptyDetail(item);
            addAudit(rows, 'Eliminazione cartella extra', 'saltato', item.path, '', detail);
        });
        report.failed.forEach(function (item) {
            addAudit(rows, 'Eliminazione cartella extra', 'errore', item.path, '', errorDetail(item.error, 'Errore durante il controllo o l’eliminazione.'));
        });
    }

    async function planNestedNetworkMerges(job) {
        var code = job.comparison.code;
        var plan = [];
        var networkPattern = new RegExp('^' + code + '-00(?:\\s|$)', 'i');
        for await (var topEntry of job.handle.values()) {
            if (topEntry.kind !== 'directory' || !networkPattern.test(topEntry.name)) continue;
            for await (var nested of topEntry.values()) {
                if (nested.kind !== 'directory' || !networkPattern.test(nested.name)) continue;
                var conflicts = [];
                await FileSystemOps.collectMergeConflicts(nested, topEntry, [topEntry.name, nested.name], conflicts);
                plan.push({
                    source: nested,
                    destination: topEntry,
                    sourceParent: topEntry,
                    sourceName: nested.name,
                    sourcePath: [topEntry.name, nested.name],
                    destinationPath: [topEntry.name],
                    conflicts: conflicts
                });
            }
        }
        return plan;
    }

    async function applyNestedNetworkMerges(plan, auditRows, tracker, capabilities) {
        for (var index = 0; index < plan.length; index += 1) {
            var item = plan[index];
            if (tracker) {
                tracker.phase = 'Fusione cartelle rete annidate';
                tracker.currentPath = pathText(item.sourcePath);
                tracker.status = 'Fusione rete ' + (index + 1) + '/' + plan.length + ': ' + pathText(item.sourcePath);
            }
            try {
                var report = await FileSystemOps.mergeDirectory(item.source, item.destination, item.conflicts.length > 0, capabilities);
                if (report.sourceEmpty) await item.sourceParent.removeEntry(item.sourceName);
                var partial = item.conflicts.length > 0 || !report.sourceEmpty;
                var detail = report.sourceEmpty
                    ? 'Rete annidata accorpata nella cartella rete principale.'
                    : 'Parte della rete annidata è rimasta nella sorgente.';
                if (item.conflicts.length) detail += ' ' + item.conflicts.length + ' conflitti non sovrascritti: ' + item.conflicts.join(', ') + '.';
                if (partial) {
                    addAudit(auditRows, 'Fusione rete annidata', 'parziale', item.sourcePath, item.destinationPath, detail);
                }
            } catch (error) {
                addAudit(auditRows, 'Fusione rete annidata', 'errore', item.sourcePath, item.destinationPath, errorDetail(error, 'Fusione non riuscita.'));
                throw error;
            }
        }
    }

    async function removeEmptyExtras(job, tracker) {
        if (tracker) {
            tracker.phase = 'Controllo cartelle extra';
            tracker.status = 'Rilettura di sicurezza prima di rimuovere le cartelle extra vuote...';
        }
        await refreshJob(job, tracker, job.name);
        var paths = job.comparison.extras.map(function (entry) {
            return entry.actualPathSegments || entry.pathSegments || [];
        }).filter(function (path) { return path.length > 0; });
        return FileSystemOps.removeEmptyDirectoriesDetailed(job.handle, paths);
    }

    function conflictsDetail(conflicts, mergeResult) {
        var detail = mergeResult && mergeResult.method === 'move'
            ? 'Rinomina eseguita con spostamento del filesystem.'
            : 'Cartelle unite senza sovrascrivere file esistenti.';
        if (conflicts.length) detail += ' ' + conflicts.length + ' conflitti non sovrascritti: ' + conflicts.join(', ') + '.';
        if (mergeResult && mergeResult.method === 'merge' && !mergeResult.sourceRemoved) {
            detail += ' La cartella di origine contiene elementi non trasferiti.';
        }
        return detail;
    }

    async function prepareRenamePlans(job) {
        var renameEntries = job.comparison.renameSuggestions.filter(function (entry) { return entry.role !== 'root'; });
        var plans = [];
        var conflicts = [];
        var mergeTargets = [];
        var copyFallbackTargets = [];
        for (var index = 0; index < renameEntries.length; index += 1) {
            var entry = renameEntries[index];
            var source = await getDirectoryAt(job.handle, entry.actualPathSegments);
            var destinationParent = await existingDirectoryAt(job.handle, entry.expectedPathSegments.slice(0, -1));
            var destination = destinationParent && await existingDirectoryAt(destinationParent, [entry.renameTo]);
            var entryConflicts = [];
            if (destination) {
                if (typeof source.isSameEntry !== 'function') {
                    throw new Error('Il browser non può verificare in sicurezza se due cartelle coincidono. Rinomina manualmente e riprova.');
                }
                if (!await source.isSameEntry(destination)) {
                    mergeTargets.push(pathText(entry.actualPathSegments) + ' → ' + pathText(entry.expectedPathSegments));
                    await FileSystemOps.collectMergeConflicts(source, destination, entry.actualPathSegments, entryConflicts);
                    conflicts.push.apply(conflicts, entryConflicts);
                }
            } else {
                copyFallbackTargets.push(pathText(entry.actualPathSegments));
            }
            plans.push({ entry: entry, conflicts: entryConflicts });
        }
        return {
            plans: plans,
            conflicts: conflicts,
            mergeTargets: mergeTargets,
            copyFallbackTargets: copyFallbackTargets
        };
    }

    async function ensureMissingDirectories(job, auditRows, tracker, capabilities) {
        var uniquePaths = Object.create(null);
        job.comparison.missing.forEach(function (entry) {
            var path = entry.fixPathSegments || entry.pathSegments;
            if (path && path.length) uniquePaths[path.join('\u0000')] = path;
        });
        var paths = Object.keys(uniquePaths).map(function (key) { return uniquePaths[key]; });
        paths.sort(function (left, right) { return left.length - right.length; });
        for (var index = 0; index < paths.length; index += 1) {
            var path = paths[index];
            if (tracker) {
                tracker.phase = 'Creazione cartelle mancanti';
                tracker.currentPath = job.name + '\\' + pathText(path);
                tracker.status = 'Creazione ' + (index + 1) + '/' + paths.length + ': ' + pathText(path);
            }
            try {
                await FileSystemOps.ensureDirectoryPath(job.handle, path, capabilities);
            } catch (error) {
                addAudit(auditRows, 'Creazione cartella', 'errore', '', path, errorDetail(error, 'Creazione non riuscita.'));
                throw error;
            }
        }
    }

    function isReportableAudit(row) {
        return Boolean(row) && (row.azione === 'Ricevuta operazione'
            || ['errore', 'saltato', 'parziale', 'avviso'].indexOf(row.esito) !== -1);
    }

    function addOperationReceipt(rows, job, result, detail) {
        addAudit(rows, 'Ricevuta operazione', result.failed ? 'errore' : result.partial ? 'parziale' : 'completato',
            job.name, '', detail || 'Allineamento della commessa concluso e registrato.');
    }

    function makeAuditRows(job) {
        var rows = [];
        rows.commessa = job.name;
        return rows;
    }

    function appendAuditRows(destination, source) {
        source.forEach(function (row) { destination.push(row); });
    }

    function rootRenameSuggestion(job) {
        return job.comparison.renameSuggestions.find(function (entry) {
            return entry.role === 'root';
        }) || null;
    }

    function addRootRenameWarning(job, auditRows) {
        var rootRename = rootRenameSuggestion(job);
        if (!rootRename) return false;
        addAudit(
            auditRows,
            'Rinomina cartella principale',
            'saltato',
            job.name,
            rootRename.renameTo,
            'La rinomina della cartella principale non viene eseguita dal browser. Usa l’utilità dedicata di revisione e rinomina.'
        );
        return true;
    }

    function addContentWarningAudits(job, auditRows) {
        (job.comparison.contentWarnings || []).forEach(function (entry) {
            addAudit(
                auditRows,
                'Verifica contenuti',
                'avviso',
                entry.actualPathSegments || entry.pathSegments,
                '',
                entry.detail || 'Contenuto da verificare.'
            );
        });
    }

    async function getAuditDirectory(jobs) {
        var directory = state.auditDirectoryHandle;
        if (!directory) {
            var job = jobs[0];
            directory = job.parentHandle;
            if (!directory) {
                // Modalità commessa singola: nessun contenitore è stato
                // selezionato, quindi il log di allineamento viene scritto
                // nella root della commessa stessa. Il confronto non tratta
                // mai i file di primo livello come voci, quindi il CSV non
                // può inquinare la verifica successiva.
                directory = job.handle;
            }
            state.auditDirectoryHandle = directory;
        }
        if (!await requestWritePermission(directory)) {
            throw new Error('Permesso di scrittura non concesso sulla cartella del log.');
        }
        return directory;
    }

    function needsJobWritePermission(job) {
        return Boolean(
            job.comparison.missing.length
            || job.comparison.extras.length
            || job.comparison.renameSuggestions.some(function (entry) { return entry.role !== 'root'; })
        );
    }

    function alignmentCapabilitiesFor(job, prepared, nestedNetworkPlan, operationId) {
        var capabilities = FileSystemOps.alignmentCapabilities || null;
        var needsMerge = nestedNetworkPlan.length > 0 || prepared.plans.length > 0;
        var needsCreate = job.comparison.missing.length > 0 || needsMerge;
        function attested(name, guarantee) {
            return capabilities && typeof capabilities[name] === 'function'
                && capabilities[name][guarantee] === true;
        }
        var complete = (!needsMerge || (
            attested('atomicMoveFile', 'guaranteesNoReplace')
            && attested('atomicMoveDirectory', 'guaranteesNoReplace')
        )) && (!needsCreate || (
            attested('createDirectoryExclusive', 'guaranteesNoReplace')
            && attested('verifyDirectoryOwnership', 'guaranteesOwnershipVerification')
        ));
        if (complete) return capabilities;
        var error = new Error('L’allineamento richiede capability atomiche senza sovrascrittura non disponibili in questo ambiente.');
        error.code = 'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE';
        error.operationId = operationId;
        error.sourcePath = [job.name];
        error.destinationPath = [job.name];
        error.completedMoves = [];
        error.sourceDirectoryEmpty = null;
        error.rollback = { attempted: false, succeeded: false, status: 'not-attempted', ownedArtifacts: [] };
        error.remaining = prepared.plans.map(function (plan) { return plan.entry.actualPathSegments; })
            .concat(job.comparison.missing.map(function (entry) { return entry.fixPathSegments || entry.pathSegments; }))
            .concat(nestedNetworkPlan.map(function (item) { return item.sourcePath; }));
        throw error;
    }

    async function prepareAlignmentRuns(jobs, auditDirectory, tracker) {
        var runs = [];
        var failed = false;
        for (var index = 0; index < jobs.length; index += 1) {
            var job = jobs[index];
            var auditRows = makeAuditRows(job);
            if (tracker) {
                tracker.phaseKey = 'preparing';
                tracker.phase = 'Preparazione allineamento';
                tracker.currentJob = job.name;
                tracker.currentPath = job.name;
                tracker.status = 'Preparazione ' + (index + 1) + '/' + jobs.length + ': ' + job.name;
            }
            try {
                if (needsJobWritePermission(job) && !await requestWritePermission(job.handle)) {
                    addAudit(auditRows, 'Allineamento struttura', 'errore', job.name, '', 'Permesso di scrittura non concesso.');
                    addOperationReceipt(auditRows, job, { failed: true }, 'Preparazione fallita: permesso di scrittura non concesso.');
                    await appendCentralAudit(auditDirectory, auditRows);
                    if (tracker) {
                        tracker.processedJobs += 1;
                        tracker.failedJobs += 1;
                    }
                    failed = true;
                    continue;
                }
                var prepared = await prepareRenamePlans(job);
                var nestedNetworkPlan = await planNestedNetworkMerges(job);
                runs.push({
                    job: job,
                    auditRows: auditRows,
                    prepared: prepared,
                    nestedNetworkPlan: nestedNetworkPlan,
                    capabilities: alignmentCapabilitiesFor(
                        job,
                        prepared,
                        nestedNetworkPlan,
                        tracker && tracker.operationContext && tracker.operationContext.id
                    )
                });
            } catch (error) {
                addAudit(
                    auditRows,
                    'Allineamento struttura',
                    'errore',
                    job.name,
                    '',
                    errorDetail(error, 'Preparazione allineamento non riuscita.')
                );
                addOperationReceipt(auditRows, job, { failed: true }, 'Preparazione dell’allineamento fallita.');
                await appendCentralAudit(auditDirectory, auditRows);
                if (tracker) {
                    tracker.processedJobs += 1;
                    tracker.failedJobs += 1;
                }
                failed = true;
            } finally {
                if (tracker) tracker.preparedJobs = index + 1;
            }
        }
        return { runs: runs, failed: failed };
    }

    function needsAlignmentConfirmation(runs) {
        return runs.some(function (run) {
            return run.nestedNetworkPlan.length
                || run.prepared.mergeTargets.length
                || run.prepared.conflicts.length
                || run.prepared.copyFallbackTargets.length;
        });
    }

    function alignmentConfirmationText(runs, batch) {
        var nested = 0;
        var merges = 0;
        var conflicts = 0;
        var fallbacks = 0;
        runs.forEach(function (run) {
            nested += run.nestedNetworkPlan.length;
            merges += run.prepared.mergeTargets.length;
            conflicts += run.prepared.conflicts.length;
            fallbacks += run.prepared.copyFallbackTargets.length;
        });
        var text = batch
            ? 'Verranno allineate ' + runs.length + ' commesse.'
            : 'Verrà allineata la commessa selezionata.';
        if (nested) text += ' Verranno gestite ' + nested + ' cartelle rete annidate.';
        if (merges) text += ' Verranno unite ' + merges + ' cartelle esistenti.';
        if (fallbacks) text += ' Alcune rinomine possono richiedere una fusione sicura dei contenuti.';
        if (conflicts) text += ' I conflitti di file non verranno sovrascritti.';
        return text + '\n\nContinuare?';
    }

    async function applyPreparedRenames(job, prepared, auditRows, tracker, capabilities) {
        prepared.plans.sort(function (left, right) {
            return right.entry.actualPathSegments.length - left.entry.actualPathSegments.length;
        });
        for (var index = 0; index < prepared.plans.length; index += 1) {
            var renamePlan = prepared.plans[index];
            var rename = renamePlan.entry;
            if (tracker) {
                tracker.phase = 'Rinomina cartelle interne';
                tracker.currentPath = job.name + '\\' + pathText(rename.actualPathSegments);
                tracker.status = 'Rinomina ' + (index + 1) + '/' + prepared.plans.length + ': ' + pathText(rename.actualPathSegments);
            }
            try {
                var mergeResult = await FileSystemOps.mergePath(
                    job.handle,
                    rename.actualPathSegments,
                    rename.expectedPathSegments,
                    renamePlan.conflicts.length > 0,
                    capabilities
                );
                if (renamePlan.conflicts.length || !mergeResult.sourceRemoved) {
                    var action = mergeResult.method === 'move'
                        ? 'Rinomina cartella'
                        : 'Fusione e rinomina cartella';
                    addAudit(
                        auditRows,
                        action,
                        'parziale',
                        rename.actualPathSegments,
                        rename.expectedPathSegments,
                        conflictsDetail(renamePlan.conflicts, mergeResult)
                    );
                }
            } catch (error) {
                addAudit(
                    auditRows,
                    'Rinomina cartella',
                    'errore',
                    rename.actualPathSegments,
                    rename.expectedPathSegments,
                    errorDetail(error, 'Rinomina o fusione non riuscita.')
                );
                throw error;
            }
        }
    }

    async function alignOneJob(run, tracker) {
        var job = run.job;
        var auditRows = run.auditRows;
        var mutationStarted = false;
        var contentAudited = false;
        var rootRenamePending = addRootRenameWarning(job, auditRows);

        try {
            var prepared = run.prepared;
            if (run.nestedNetworkPlan.length) {
                mutationStarted = true;
                await applyNestedNetworkMerges(run.nestedNetworkPlan, auditRows, tracker, run.capabilities);
                if (tracker) tracker.status = 'Verifica della struttura dopo la fusione rete...';
                await refreshJob(job, tracker, job.name);
                prepared = await prepareRenamePlans(job);
            }

            if (prepared.plans.length) {
                mutationStarted = true;
                await applyPreparedRenames(job, prepared, auditRows, tracker, run.capabilities);
                if (tracker) tracker.status = 'Verifica della struttura dopo le rinomine...';
                await refreshJob(job, tracker, job.name);
            }

            if (job.comparison.missing.length) {
                mutationStarted = true;
                await ensureMissingDirectories(job, auditRows, tracker, run.capabilities);
                if (tracker) tracker.status = 'Verifica della struttura dopo le creazioni...';
                await refreshJob(job, tracker, job.name);
            }

            if (job.comparison.extras.length) {
                mutationStarted = true;
                var removalReport = await removeEmptyExtras(job, tracker);
                auditRemovalReport(auditRows, removalReport);
                if (tracker) {
                    tracker.phase = 'Verifica rimozioni';
                    tracker.status = 'Verifica finale dopo la rimozione delle cartelle extra vuote...';
                }
                await refreshJob(job, tracker, job.name);
            }

            addContentWarningAudits(job, auditRows);
            contentAudited = true;
            return {
                failed: false,
                partial: rootRenamePending || !job.comparison.metrics.compliant
            };
        } catch (error) {
            if (tracker) {
                tracker.errorName = error.name || 'Error';
                tracker.errorCode = error.code || '';
                tracker.errorMessage = error.message || String(error);
                if (error.scanPath) tracker.currentPath = error.scanPath;
                tracker.status = 'Errore su ' + job.name + ': ' + errorText(error, 'allineamento non riuscito.');
            }
            addAudit(
                auditRows,
                'Allineamento struttura',
                'errore',
                job.name,
                '',
                errorDetail(error, 'Allineamento non riuscito.')
            );
            if (mutationStarted) {
                try { await refreshJob(job, tracker, job.name); } catch (refreshError) {}
            }
            return { failed: true, partial: true };
        } finally {
            if (!contentAudited) addContentWarningAudits(job, auditRows);
        }
    }

    async function appendCentralAudit(directoryHandle, rows) {
        return AuditLog.appendAuditLog(directoryHandle, rows.filter(isReportableAudit));
    }

    async function alignJobs(jobs, button, batch) {
        var message = byId('analyzer-message');
        var allAuditRows = [];
        var auditDirectory = null;
        var outcome = { type: 'error', text: 'Allineamento non riuscito.' };
        var tracker = null;
        var trackerError = null;
        var operation;
        var auditFilename = '';
        var alternateButton = button === byId('align-folders')
            ? byId('align-all-folders') : byId('align-folders');
        var alternateDisabledBefore = alternateButton.disabled;
        if (!jobs.length) return;
        try { operation = beginOperation('alignment', jobs); }
        catch (busyError) { showMessage(message, 'warning', busyError.message); return; }
        tracker = startAlignmentTracker(jobs, batch);
        tracker.operationContext = operation;

        setBusy(button, true, batch ? 'Allineamento in corso...' : 'Allineamento...');
        alternateButton.disabled = true;
        clearMessage(message);

        try {
            auditDirectory = await getAuditDirectory(jobs);
            tracker.phaseKey = 'preparing';
            tracker.phase = 'Preparazione allineamento';
            tracker.status = 'Controllo delle operazioni da eseguire su ' + jobs.length + ' commesse...';
            var preparation = await prepareAlignmentRuns(jobs, auditDirectory, tracker);
            var runs = preparation.runs;
            tracker.runnableJobs = jobs.length;
            if (preparation.failed) {
                tracker.phaseKey = 'logging';
                tracker.phase = 'Registrazione arresto preflight';
                for (var preparedIndex = 0; preparedIndex < runs.length; preparedIndex += 1) {
                    addAudit(
                        runs[preparedIndex].auditRows,
                        'Ricevuta operazione',
                        'annullato',
                        runs[preparedIndex].job.name,
                        '',
                        'Batch interrotto dal preflight globale: commessa preparata ma non eseguita. Nessuna modifica applicata.'
                    );
                    tracker.currentJob = runs[preparedIndex].job.name;
                    tracker.currentPath = runs[preparedIndex].job.name;
                    tracker.status = 'Salvataggio arresto preflight per ' + runs[preparedIndex].job.name + '...';
                    renderAlignmentProgress(tracker);
                    auditFilename = await appendCentralAudit(auditDirectory, runs[preparedIndex].auditRows);
                }
                outcome = {
                    type: 'error',
                    text: 'Allineamento interrotto dal preflight globale. Nessuna modifica eseguita. Fallite '
                        + tracker.failedJobs + ', rimanenti ' + (jobs.length - tracker.processedJobs) + '.'
                };
                return;
            }
            tracker.phaseKey = 'confirming';
            tracker.phase = 'Conferma operazioni';
            tracker.status = runs.length
                ? 'Preparazione completata. In attesa della conferma prima delle modifiche.'
                : 'Nessuna commessa dispone dei permessi necessari per l\'allineamento.';
            renderAlignmentProgress(tracker);
            if (runs.length && (batch || needsAlignmentConfirmation(runs))
                    && !window.confirm(alignmentConfirmationText(runs, batch))) {
                outcome = { type: 'info', text: 'Allineamento annullato prima di modificare le cartelle.' };
                return;
            }

            var results = [];
            tracker.phaseKey = 'aligning';
            tracker.alignmentStartedAt = Date.now();
            for (var index = 0; index < runs.length; index += 1) {
                if (operationCancelRequested(operation)) break;
                tracker.currentJob = runs[index].job.name;
                tracker.currentPath = runs[index].job.name;
                tracker.phase = 'Allineamento commessa';
                tracker.status = 'Commessa ' + (index + 1) + '/' + runs.length + ': ' + runs[index].job.name;
                renderAlignmentProgress(tracker);
                var result = await alignOneJob(runs[index], tracker);
                addOperationReceipt(runs[index].auditRows, runs[index].job, result);
                tracker.phaseKey = 'logging';
                tracker.phase = 'Registrazione ricevuta commessa';
                tracker.status = 'Salvataggio durevole della ricevuta per ' + runs[index].job.name + '...';
                renderAlignmentProgress(tracker);
                var receiptFilename = await appendCentralAudit(auditDirectory, runs[index].auditRows);
                auditFilename = receiptFilename;
                results.push(result);
                tracker.processedJobs += 1;
                if (result.failed) tracker.failedJobs += 1;
                else tracker.completedJobs += 1;
                tracker.status = 'Completate ' + tracker.completedJobs + ' di ' + runs.length + ' commesse.';
                renderAlignmentProgress(tracker);
                tracker.phaseKey = 'aligning';
            }

            if (operationCancelRequested(operation)) {
                var cancellationRows = makeAuditRows({ name: 'Operazione batch' });
                addAudit(cancellationRows, 'Ricevuta operazione', 'annullato', '', '',
                    'Annullamento sicuro tra commesse. Completate: ' + tracker.completedJobs
                    + '; fallite: ' + tracker.failedJobs + '; rimanenti: ' + (jobs.length - tracker.processedJobs) + '.');
                await appendCentralAudit(auditDirectory, cancellationRows);
                outcome = { type: 'info', text: 'Allineamento annullato tra commesse. Completate '
                    + tracker.completedJobs + ', fallite ' + tracker.failedJobs + ', rimanenti '
                    + (jobs.length - tracker.processedJobs) + '. Ricevuta salvata.' };
            }

            renderJobs();
            renderAnalysis();
            var failed = results.filter(function (result) { return result.failed; }).length;
            var partial = results.filter(function (result) { return result.partial; }).length;
            var completed = results.length - failed;
            var prefix = batch
                ? 'Allineamento concluso per ' + completed + ' commesse.'
                : 'Allineamento concluso.';
            if (operationCancelRequested(operation)) {
                // L'esito di annullamento e la relativa ricevuta sono già stati definiti.
            } else if (failed || partial || runs.length !== jobs.length) {
                outcome = {
                    type: 'warning',
                    text: prefix + ' Restano anomalie, contenuti da verificare o rinomine della cartella principale da eseguire con l’utilità dedicata.'
                };
            } else {
                outcome = { type: 'success', text: prefix };
            }
            if (auditFilename) outcome.text += ' Log centrale aggiornato: ' + auditFilename + '.';
        } catch (error) {
            trackerError = error;
            outcome = error && error.name === 'AbortError'
                ? { type: 'info', text: 'Operazione annullata.' }
                : { type: 'error', text: errorText(error, 'Allineamento non riuscito.') };
        } finally {
            if (auditDirectory && allAuditRows.length) {
                tracker.phaseKey = 'logging';
                tracker.phase = 'Aggiornamento log centrale';
                tracker.currentPath = auditDirectory.name || tracker.currentPath;
                tracker.status = 'Scrittura del log centrale in corso...';
                renderAlignmentProgress(tracker);
                try {
                    auditFilename = await appendCentralAudit(auditDirectory, allAuditRows);
                    outcome.text += ' Log centrale aggiornato: ' + auditFilename + '.';
                } catch (auditError) {
                    outcome.type = outcome.type === 'success' ? 'warning' : outcome.type;
                    outcome.text += ' Non è stato possibile aggiornare il log centrale: '
                        + errorText(auditError, 'errore di scrittura.') + '.';
                }
            }
            var trackerOutcome = outcome.type === 'success'
                ? 'completato'
                : outcome.type === 'warning'
                    ? 'completato con avvisi'
                    : outcome.type === 'info'
                        ? 'annullato'
                        : 'errore';
            finishAlignmentTracker(tracker, trackerOutcome, outcome.text, trackerError);
            setBusy(button, false);
            renderJobs();
            renderAnalysis();
            if (!state.activeJob || state.activeJob.error) {
                // renderAnalysis non ripristina il pulsante alternativo quando
                // esce subito: ripristino lo stato precedente in quel caso.
                alternateButton.disabled = alternateDisabledBefore;
            }
            showMessage(message, outcome.type, outcome.text);
            endOperation(operation);
        }
    }

    async function alignMissingFolders() {
        if (!state.activeJob || state.activeJob.error) return;
        return alignJobs([state.activeJob], byId('align-folders'), false);
    }

    async function analyzePendingJobs(triggerButton, askConfirmation) {
        var pendingJobs = state.jobs.filter(function (job) {
            return !job.error && !job.comparison;
        });
        if (!pendingJobs.length) {
            showMessage(byId('analyzer-message'), 'info', 'Tutte le commesse disponibili sono già state analizzate.');
            return true;
        }
        if (askConfirmation && !window.confirm(
            'Verranno analizzate ' + pendingJobs.length
            + ' commesse in sola lettura. Nessuna cartella o file verrà modificato. L’operazione può richiedere diversi minuti sulla rete.\n\nContinuare?'
        )) return false;

        var message = byId('analyzer-message');
        var operation;
        try { operation = beginOperation('analysis', pendingJobs); }
        catch (busyError) { showMessage(message, 'warning', busyError.message); return false; }
        var tracker = startScanTracker('Analisi completa in sola lettura');
        tracker.operationContext = operation;
        tracker.totalJobs = pendingJobs.length;
        tracker.workStartedAt = Date.now();
        setBusy(triggerButton, true, 'Analisi completa…');
        clearMessage(message);
        try {
            if (state.auditDirectoryHandle) await setScanHandle(tracker, state.auditDirectoryHandle);
            await mapWithConcurrency(pendingJobs, 3, async function (job) {
                if (operationCancelRequested(operation)) return { cancelled: true };
                job.loading = true;
                tracker.currentJob = job.name;
                tracker.currentPath = job.parentHandle ? job.parentHandle.name + '\\' + job.name : job.name;
                tracker.status = 'Analisi commessa ' + job.name + '.';
                renderScanProgress(tracker);
                try {
                    await refreshJob(
                        job,
                        tracker,
                        job.parentHandle ? job.parentHandle.name + '\\' + job.name : job.name
                    );
                    job.pending = false;
                } catch (error) {
                    job.error = error;
                    tracker.failedJobs += 1;
                } finally {
                    job.loading = false;
                    tracker.processedJobs += 1;
                    if (!job.error) tracker.completedJobs += 1;
                    renderScanProgress(tracker);
                }
            });
            var failedScans = pendingJobs.filter(function (job) { return job.error; }).length;
            var cancelled = operationCancelRequested(operation);
            var remaining = pendingJobs.length - tracker.processedJobs;
            finishScanTracker(
                tracker,
                cancelled ? 'annullata o rifiutata' : failedScans ? 'errore' : 'completata',
                cancelled
                    ? 'Analisi annullata tra commesse: completate ' + tracker.completedJobs + ', fallite '
                        + tracker.failedJobs + ', rimanenti ' + remaining + '. Nessun contenuto è stato modificato.'
                    : failedScans
                    ? 'Analisi in sola lettura terminata con ' + failedScans + ' commesse non leggibili. Nessun contenuto è stato modificato.'
                    : 'Analisi in sola lettura completata: tutte le ' + state.jobs.length + ' commesse sono state controllate senza modifiche.'
            );
            renderJobs();
            renderAnalysis();
            showMessage(
                message,
                cancelled || failedScans ? 'warning' : 'success',
                cancelled
                    ? 'Analisi annullata in sicurezza. Completate ' + tracker.completedJobs
                        + ', fallite ' + tracker.failedJobs + ', rimanenti ' + remaining + '.'
                    : failedScans
                    ? 'Analisi completata con ' + failedScans + ' commesse non leggibili. Nessun contenuto è stato modificato.'
                    : 'Analisi completa terminata. Nessuna cartella o file è stato modificato.'
            );
            return !cancelled;
        } catch (error) {
            var text = selectionFailureText(error, 'il contenitore delle commesse');
            finishScanTracker(tracker, 'errore', text, error);
            showMessage(message, 'error', text + ' Nessun contenuto è stato modificato.');
            return false;
        } finally {
            setBusy(triggerButton, false);
            endOperation(operation);
        }
    }

    async function analyzeAllFolders() {
        return analyzePendingJobs(byId('analyze-all-folders'), true);
    }

    async function alignAllFolders() {
        var pendingJobs = state.jobs.filter(function (job) {
            return !job.error && !job.comparison;
        });
        if (pendingJobs.length) {
            if (!window.confirm(
                'Prima dell’allineamento devono essere analizzate ' + pendingJobs.length
                + ' commesse. Subito dopo, Allinea tutte potrà modificare le strutture non conformi.\n\nContinuare con analisi e allineamento?'
            )) return;
            if (!await analyzePendingJobs(byId('align-all-folders'), false)) return;
        }

        var jobs = state.jobs.filter(function (job) {
            return !job.error && hasAlignmentActions(job);
        });
        if (!jobs.length) {
            showMessage(byId('analyzer-message'), 'info', 'Nessuna commessa analizzata richiede un allineamento.');
            return;
        }
        return alignJobs(jobs, byId('align-all-folders'), true);
    }

    function downloadBlob(blob, filename) {
        var url = URL.createObjectURL(blob);
        var anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function exportReport() {
        if (!state.activeJob || state.activeJob.error) return;
        var payload = {
            generatedAt: new Date().toISOString(),
            job: state.activeJob.name,
            template: state.template.displayName,
            metrics: state.activeJob.comparison.metrics,
            entries: state.activeJob.comparison.entries
        };
        downloadBlob(
            new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }),
            'Report_' + state.activeJob.name.replace(/[^a-z0-9_-]+/gi, '_') + '.json'
        );
    }

    function applyTheme(theme) {
        theme = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.dataset.theme = theme;
        var dark = theme === 'dark';
        byId('theme-toggle').setAttribute('aria-pressed', String(dark));
        byId('theme-toggle').textContent = dark ? 'Modalità chiara' : 'Modalità scura';
        try { localStorage.setItem('folder-analyzer-theme', theme); } catch (error) {}
    }

    function bindDropZone(element, kind) {
        element.classList.add('drop-zone');
        ['dragenter', 'dragover'].forEach(function (eventName) {
            element.addEventListener(eventName, function (event) {
                event.preventDefault();
                element.classList.add('drag-over');
            });
        });
        ['dragleave', 'drop'].forEach(function (eventName) {
            element.addEventListener(eventName, function () { element.classList.remove('drag-over'); });
        });
        element.addEventListener('drop', async function (event) {
            event.preventDefault();
            if (element.dataset.dropBusy === 'true') return;
            element.dataset.dropBusy = 'true';
            try {
                var item = event.dataTransfer.items && event.dataTransfer.items[0];
                if (!item || typeof item.getAsFileSystemHandle !== 'function') {
                    showMessage(byId('analyzer-message'), 'warning', 'Il trascinamento delle cartelle non è supportato da questo browser. Usa il pulsante di selezione.');
                    return;
                }
                var handle = await item.getAsFileSystemHandle();
                if (handle && handle.kind === 'file' && /\.lnk$/i.test(handle.name || '')) {
                    throw new Error('Il collegamento .lnk non può essere risolto dal browser. Aprilo in Esplora file e trascina la cartella di destinazione, oppure seleziona la cartella tramite la sua unità di rete mappata.');
                }
                if (!handle || handle.kind !== 'directory') throw new Error('Trascina una cartella, non un file.');
                if (kind === 'template') await chooseTemplate(element.querySelector('button'), handle);
                else await chooseTarget(handle);
            } catch (error) {
                showMessage(byId('analyzer-message'), 'error', errorText(error, 'Non è stato possibile leggere l’elemento trascinato.'));
            } finally {
                element.dataset.dropBusy = 'false';
            }
        });
    }

    function bindEvents() {
        byId('select-template').addEventListener('click', function () { chooseTemplate(byId('select-template')); });
        byId('select-target').addEventListener('click', function () { chooseTarget(); });
        byId('analyze-all-folders').addEventListener('click', analyzeAllFolders);
        byId('align-folders').addEventListener('click', alignMissingFolders);
        byId('align-all-folders').addEventListener('click', alignAllFolders);
        byId('cancel-operation').addEventListener('click', requestOperationCancel);
        byId('export-report').addEventListener('click', exportReport);
        byId('theme-toggle').addEventListener('click', function () {
            applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
        });
        document.querySelectorAll('.filter-button').forEach(function (button) {
            button.addEventListener('click', function () {
                state.analysisFilter = button.dataset.filter;
                document.querySelectorAll('.filter-button').forEach(function (candidate) {
                    var active = candidate === button;
                    candidate.classList.toggle('active', active);
                    candidate.setAttribute('aria-pressed', String(active));
                });
                renderAnalysis();
            });
        });
        bindDropZone(byId('select-template').closest('.selection-card'), 'template');
        bindDropZone(byId('select-target').closest('.selection-card'), 'target');
    }

    function initialize() {
        if (!Core || !FileSystemOps || !AuditLog) {
            document.body.textContent = 'Errore: componenti locali mancanti. Ripristinare core.js, filesystem-ops.js e audit-log.js.';
            return;
        }
        bindEvents();
        var savedTheme = 'light';
        try { savedTheme = localStorage.getItem('folder-analyzer-theme') === 'dark' ? 'dark' : 'light'; } catch (error) {}
        applyTheme(savedTheme);
        updateTemplateStatus();
        if (!hasDirectoryPicker()) {
            showMessage(byId('analyzer-message'), 'warning', 'Per analizzare e allineare le cartelle usa una versione recente di Chrome o Edge.');
            byId('select-template').disabled = true;
            byId('select-target').disabled = true;
        }
    }

    initialize();
}());
