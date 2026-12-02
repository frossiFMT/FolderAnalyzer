(function (root, factory) {
    'use strict';

    var api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.FolderAnalyzerAuditLog = api;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var HEADERS = [
        'timestamp',
        'commessa',
        'azione',
        'esito',
        'percorso_origine',
        'percorso_destinazione',
        'dettaglio'
    ];
    var PERMANENT_AUDIT_FILENAME = 'Log_allineamento.csv';
    var AUDIT_LOCK_NAME = 'folder-analyzer:audit:' + PERMANENT_AUDIT_FILENAME;

    function pad(value) {
        return String(value).padStart(2, '0');
    }

    function auditFilename(date) {
        var value = date instanceof Date ? date : new Date(date || Date.now());
        return 'Log_allineamento_' + value.getFullYear() + '-'
            + pad(value.getMonth() + 1) + '-'
            + pad(value.getDate()) + '_'
            + pad(value.getHours()) + '-'
            + pad(value.getMinutes()) + '-'
            + pad(value.getSeconds()) + '.csv';
    }

    function filenameWithSuffix(filename, index) {
        if (!index) return filename;
        return filename.replace(/\.csv$/i, '_' + index + '.csv');
    }

    function fieldValue(value) {
        if (Array.isArray(value)) return value.join('\\');
        return value == null ? '' : String(value);
    }

    function escapeCsv(value) {
        var text = fieldValue(value).replace(/\r?\n/g, '\r\n');
        if (/^[\u0000-\u0020]*[=+\-@]/.test(text)) text = "'" + text;
        if (/[;"\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
        return text;
    }

    function formatAuditRows(rows) {
        var body = (rows || []).map(function (row) {
            row = row || {};
            return [
                row.timestamp,
                row.commessa,
                row.azione,
                row.esito,
                row.percorso_origine,
                row.percorso_destinazione,
                row.dettaglio
            ].map(escapeCsv).join(';');
        });
        return body.length ? body.join('\r\n') + '\r\n' : '';
    }

    function formatAuditCsv(rows) {
        return '\ufeff' + HEADERS.join(';') + '\r\n' + formatAuditRows(rows);
    }

    function isNotFound(error) {
        return error && error.name === 'NotFoundError';
    }

    function hasExpectedHeader(text) {
        var firstLine = String(text == null ? '' : text)
            .replace(/^\ufeff/, '')
            .split(/\r?\n/, 1)[0];
        return firstLine === HEADERS.join(';');
    }

    async function uniqueAuditFilename(directoryHandle, date) {
        var base = auditFilename(date);
        for (var index = 0; index < 10000; index += 1) {
            var candidate = filenameWithSuffix(base, index);
            try {
                await directoryHandle.getFileHandle(candidate, { create: false });
            } catch (error) {
                if (isNotFound(error)) return candidate;
                throw error;
            }
        }
        throw new Error('Non è stato possibile scegliere un nome univoco per il log di allineamento.');
    }

    async function writeAuditLog(directoryHandle, rows, date) {
        var filename = await uniqueAuditFilename(directoryHandle, date);
        var fileHandle = await directoryHandle.getFileHandle(filename, { create: true });
        var writable = await fileHandle.createWritable();
        try {
            await writable.write(formatAuditCsv(rows));
            await writable.close();
        } catch (error) {
            try {
                if (writable && typeof writable.abort === 'function') await writable.abort();
            } catch (abortError) {}
            throw error;
        }
        return filename;
    }

    /**
     * Append to the sole audit file stored in the selected Master/container.
     * The header is written once; later runs append rows without duplicating it.
     */
    async function appendAuditLogNow(directoryHandle, rows) {
        var fileHandle = await directoryHandle.getFileHandle(PERMANENT_AUDIT_FILENAME, { create: true });
        var existing = await fileHandle.getFile();
        var hasExistingContent = existing && existing.size > 0;
        var existingText = '';
        if (hasExistingContent) {
            if (typeof existing.text !== 'function') {
                throw new Error('Il browser non consente di verificare il log esistente in sicurezza.');
            }
            existingText = await existing.text();
            if (!hasExpectedHeader(existingText)) {
                throw new Error('Il log centrale esistente ha un’intestazione incompatibile e non è stato modificato.');
            }
        }
        var writable = await fileHandle.createWritable({ keepExistingData: true });
        try {
            if (hasExistingContent && typeof writable.seek === 'function') {
                await writable.seek(existing.size);
                await writable.write(formatAuditRows(rows));
            } else if (hasExistingContent) {
                // Browser fallback for writable streams without seek(). The
                // log is deliberately a small, human-readable CSV, so safely
                // rewriting its existing text is preferable to losing it.
                await writable.write(existingText + formatAuditRows(rows));
            } else {
                await writable.write(formatAuditCsv(rows));
            }
            await writable.close();
        } catch (error) {
            try {
                if (writable && typeof writable.abort === 'function') await writable.abort();
            } catch (abortError) {}
            throw error;
        }
        return PERMANENT_AUDIT_FILENAME;
    }

    function auditLockError(message, cause) {
        var error = new Error(message);
        error.code = 'AUDIT_CONCURRENCY_LOCK_UNAVAILABLE';
        if (cause !== undefined) error.cause = cause;
        return error;
    }

    function browserLockManager() {
        return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
    }

    function createAppender(options) {
        options = options || {};
        var appendQueue = Promise.resolve();

        return function appendAuditLog(directoryHandle, rows) {
            var operation = appendQueue.then(async function () {
                var lockManager = Object.prototype.hasOwnProperty.call(options, 'lockManager')
                    ? options.lockManager
                    : browserLockManager();
                if (!lockManager || typeof lockManager.request !== 'function') {
                    throw auditLockError(
                        'Il blocco di concorrenza del registro non è disponibile; il log non è stato modificato.'
                    );
                }
                var lockAcquired = false;
                try {
                    return await lockManager.request(AUDIT_LOCK_NAME, { mode: 'exclusive' }, function () {
                        lockAcquired = true;
                        return appendAuditLogNow(directoryHandle, rows);
                    });
                } catch (error) {
                    if (lockAcquired) throw error;
                    if (error && error.code === 'AUDIT_CONCURRENCY_LOCK_UNAVAILABLE') throw error;
                    throw auditLockError(
                        'Non è stato possibile acquisire il blocco di concorrenza; il log non è stato modificato.',
                        error
                    );
                }
            });
            appendQueue = operation.catch(function () {});
            return operation;
        };
    }

    function createAuditLog(options) {
        return {
            appendAuditLog: createAppender(options)
        };
    }

    var appendAuditLog = createAppender();

    return {
        HEADERS: HEADERS.slice(),
        PERMANENT_AUDIT_FILENAME: PERMANENT_AUDIT_FILENAME,
        AUDIT_LOCK_NAME: AUDIT_LOCK_NAME,
        auditFilename: auditFilename,
        filenameWithSuffix: filenameWithSuffix,
        escapeCsv: escapeCsv,
        formatAuditRows: formatAuditRows,
        formatAuditCsv: formatAuditCsv,
        uniqueAuditFilename: uniqueAuditFilename,
        writeAuditLog: writeAuditLog,
        appendAuditLog: appendAuditLog,
        createAuditLog: createAuditLog
    };
}));
