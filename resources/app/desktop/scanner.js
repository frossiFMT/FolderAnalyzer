'use strict';

const path = require('node:path');
const fsp = require('node:fs/promises');

const LIMITS = Object.freeze({ maxEntries: 1000000, maxDepth: 64, maxBatch: 512 });

// File di servizio che non fanno parte della struttura da analizzare (es. il documento
// "Regole di nomenclatura", anche nella forma senza "di": "Regole Nomenclatura.txt").
// Il confronto ignora maiuscole, estensione, spazi, '_' , '-' e '.'.
const EXCLUDED_NAMES = Object.freeze(['regoledinomenclatura', 'regolenomenclatura']);

function isExcluded(name) {
    const base = String(name).replace(/\.[^.]*$/, '');
    const normalized = base.toLocaleLowerCase('it-IT').replace(/[\s_.\-]+/g, '');
    return EXCLUDED_NAMES.includes(normalized);
}

function scanError(code) {
    const error = new Error(code); error.code = code; return error;
}

// The native helper refuses to list a directory with more than 512 entries (hard limit inside
// the binary, DIRECTORY_ENTRY_LIMIT_512). For those directories only, the listing is read here
// with Node -- read-only, path resolved with path.win32 and kept inside the selected root, the
// directory itself must not be a reparse point, and every symlink/junction child is reported
// as reparse (the walk below then rejects it, exactly as with the native listing).
async function readLargeDirectory(rootPath, relative) {
    if (typeof rootPath !== 'string' || !rootPath) throw scanError('DIRECTORY_ENTRY_LIMIT_512');
    const base = path.win32.resolve(rootPath).replace(/\\+$/, '');
    const dir = relative ? path.win32.resolve(base, relative) : base;
    const lower = value => value.toLocaleLowerCase('en-US');
    if (dir !== base && !lower(dir).startsWith(lower(base) + '\\')) throw scanError('UNSAFE_NATIVE_DIRECTORY_ENTRY');
    if ((await fsp.lstat(dir)).isSymbolicLink()) throw scanError('REPARSE_POINT_REJECTED');
    const dirents = await fsp.readdir(dir, { withFileTypes: true });
    return dirents.map(d => ({ name: d.name, type: d.isDirectory() ? 'directory' : 'file', reparse: d.isSymbolicLink(), attributes: 0 }));
}

async function* scanSelection(registry, adapter, selectionId, owner, options = {}) {
    const maxEntries = Math.min(options.maxEntries ?? LIMITS.maxEntries, LIMITS.maxEntries);
    const maxDepth = Math.min(options.maxDepth ?? LIMITS.maxDepth, LIMITS.maxDepth);
    const maxBatch = Math.min(options.maxBatch ?? LIMITS.maxBatch, LIMITS.maxBatch);
    const stats = options.stats || {};
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 ||
        !Number.isSafeInteger(maxDepth) || maxDepth < 0 ||
        !Number.isSafeInteger(maxBatch) || maxBatch < 1) throw scanError('INVALID_SCAN_LIMIT');
    if (!adapter || typeof adapter.readDirectory !== 'function') throw scanError('NATIVE_ENUMERATION_UNAVAILABLE');
    const root = registry.resolveInternal(selectionId, owner);
    let count = 0;
    stats.maxBuffered = 0; stats.inFlight = 0; stats.maxInFlight = 0; stats.maxOpenHandles = 0;
    const read = async relative => {
        stats.inFlight++;
        stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
        try {
            let response;
            try { response = await adapter.readDirectory(root.nativeToken, relative, maxBatch); }
            catch (error) {
                if (!error || error.code !== 'DIRECTORY_ENTRY_LIMIT_512') throw error;
                const entries = await readLargeDirectory(root.rootPath, relative);
                stats.largeDirectories = (stats.largeDirectories || 0) + 1;
                response = { entries, openHandles: 1 };
            }
            if (!response || !Array.isArray(response.entries) || !Number.isSafeInteger(response.openHandles)) {
                throw scanError('INVALID_NATIVE_DIRECTORY_RESPONSE');
            }
            stats.maxOpenHandles = Math.max(stats.maxOpenHandles, response.openHandles);
            stats.maxBuffered = Math.max(stats.maxBuffered, response.entries.length);
            return response.entries;
        } finally { stats.inFlight--; }
    };
    const walk = async function* (relative, depth) {
        if (depth > maxDepth) throw scanError('SCAN_DEPTH_LIMIT');
        const entries = await read(relative);
        for (const entry of entries) {
            if (++count > maxEntries) throw scanError('SCAN_ENTRY_LIMIT');
            validateEntry(entry);
            if (isExcluded(entry.name)) continue;
            if (entry.reparse) throw scanError('REPARSE_POINT_REJECTED');
            const childRelative = relative ? path.win32.join(relative, entry.name) : entry.name;
            const kind = entry.type;
            const item = Object.freeze({ path: childRelative, kind });
            yield item;
            if (kind === 'directory') {
                // Optional filter (analysis-engine.js, container mode): the directory is still
                // reported, but its content is not read.
                if (typeof options.shouldDescend === 'function' && !options.shouldDescend(Object.freeze({ path: childRelative, depth }))) continue;
                if (depth >= maxDepth) throw scanError('SCAN_DEPTH_LIMIT');
                if (typeof options.beforeDescend === 'function') await options.beforeDescend(Object.freeze({ path: childRelative }));
                yield* walk(childRelative, depth + 1);
            }
        }
    };
    yield* walk('', 0);
}

function validateEntry(entry) {
    if (!entry || typeof entry.name !== 'string' || !['file', 'directory'].includes(entry.type) ||
        typeof entry.reparse !== 'boolean' || !Number.isSafeInteger(entry.attributes) ||
        !entry.name || entry.name === '.' || entry.name === '..' || /[\\/:\0]/.test(entry.name) ||
        path.win32.isAbsolute(entry.name)) throw scanError('UNSAFE_NATIVE_DIRECTORY_ENTRY');
}

module.exports = { scanSelection, LIMITS, isExcluded };
