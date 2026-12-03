'use strict';

const fs = require('node:fs/promises');

/**
 * Persists a per-job whitelist of "extra" folders the user has explicitly marked as
 * "fine as is, stop flagging it". Scoped by jobId (same hash-of-display-name id used
 * throughout the app) plus the entry's relative path (lowercased for case-insensitive
 * Windows folder-name matching). Backed by a single small JSON file in userData, mirroring
 * the diagnostics.log convention already used elsewhere in this app: best-effort, never
 * blocking the app if the disk write fails.
 *
 * File shape:
 * { "version": 1, "items": { "<jobId>::<relative-lowercased>": { jobId, jobDisplayName,
 *   relative, addedAt }, ... } }
 */
class IgnoreStore {
    constructor(filePath) {
        this.filePath = filePath;
        this.items = new Map();
        this.loaded = false;
        this.loadPromise = null;
    }

    // Kinds of ignored correction, each in its own key namespace:
    //  - 'extra'           an extra folder (and, by prefix, everything inside it); keeps the
    //                      original key format so existing files stay valid;
    //  - 'content-warning' an accepted "Contenuto file da verificare" (exact folder only);
    //  - 'missing'         a missing folder the user doesn't want created (and, by prefix, the
    //                      missing folders below it), keyed by its expected (template) path;
    //  - 'rename'          a proposed rename the user doesn't want (exact folder only), keyed by
    //                      the folder's current path; IgnoreStore.ROOT ('.') = the job folder.
    static KINDS = Object.freeze(['extra', 'content-warning', 'missing', 'rename']);
    static ROOT = '.';
    static normalizeKind(kind) { return IgnoreStore.KINDS.includes(kind) ? kind : 'extra'; }
    static key(jobId, relative, kind = 'extra') {
        const prefix = { extra: '', 'content-warning': 'cw::', missing: 'mi::', rename: 'rn::' }[IgnoreStore.normalizeKind(kind)];
        return `${jobId}::${prefix}${String(relative).toLocaleLowerCase('en-US')}`;
    }

    async load() {
        if (this.loaded) return;
        if (!this.loadPromise) {
            this.loadPromise = (async () => {
                try {
                    const raw = await fs.readFile(this.filePath, 'utf8');
                    const parsed = JSON.parse(raw);
                    if (parsed && parsed.version === 1 && parsed.items && typeof parsed.items === 'object') {
                        for (const [key, value] of Object.entries(parsed.items)) {
                            if (value && typeof value.jobId === 'string' && typeof value.relative === 'string') {
                                this.items.set(key, {
                                    jobId: value.jobId,
                                    jobDisplayName: typeof value.jobDisplayName === 'string' ? value.jobDisplayName : value.jobId,
                                    relative: value.relative,
                                    kind: IgnoreStore.normalizeKind(value.kind),
                                    addedAt: typeof value.addedAt === 'string' ? value.addedAt : new Date().toISOString()
                                });
                            }
                        }
                    }
                } catch {
                    // Missing or unreadable file: start with an empty whitelist. Never blocks the app.
                }
                this.loaded = true;
            })();
        }
        return this.loadPromise;
    }

    async #persist() {
        try {
            const items = Object.create(null);
            for (const [key, value] of this.items) items[key] = value;
            await fs.writeFile(this.filePath, JSON.stringify({ version: 1, items }, null, 2), 'utf8');
        } catch {
            // Best-effort: an in-memory ignore is still honoured for the rest of this run
            // even if the write to disk fails (e.g. disk full, permissions).
        }
    }

    /**
     * True if this relative path is on the ignore list for this job and kind. 'extra' and
     * 'missing' also match when an ancestor folder of the same kind is ignored (ignoring a
     * folder covers its whole subtree); 'content-warning' and 'rename' match only exactly.
     */
    isIgnored(jobId, relative, kind = 'extra') {
        kind = IgnoreStore.normalizeKind(kind);
        const lowered = String(relative).toLocaleLowerCase('en-US');
        if (this.items.has(IgnoreStore.key(jobId, lowered, kind))) return true;
        if (kind === 'content-warning' || kind === 'rename') return false;
        for (const entry of this.items.values()) {
            if (entry.jobId !== jobId || entry.kind !== kind) continue;
            const prefix = entry.relative.toLocaleLowerCase('en-US');
            if (lowered === prefix || lowered.startsWith(prefix + '\\')) return true;
        }
        return false;
    }

    list(jobId) {
        return [...this.items.values()].filter((entry) => entry.jobId === jobId)
            .sort((a, b) => a.relative.localeCompare(b.relative, 'en-US'));
    }

    async add(jobId, jobDisplayName, relative, kind = 'extra') {
        await this.load();
        kind = IgnoreStore.normalizeKind(kind);
        this.items.set(IgnoreStore.key(jobId, relative, kind), {
            jobId, jobDisplayName, relative, kind, addedAt: new Date().toISOString()
        });
        await this.#persist();
        return this.list(jobId);
    }

    async remove(jobId, relative, kind = 'extra') {
        await this.load();
        this.items.delete(IgnoreStore.key(jobId, relative, kind));
        await this.#persist();
        return this.list(jobId);
    }
}

module.exports = { IgnoreStore };
