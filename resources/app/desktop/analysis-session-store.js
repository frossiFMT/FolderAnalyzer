'use strict';

function coded(code) { const error = new Error(code); error.code = code; return error; }
function immutable(value) {
    const copy = structuredClone(value);
    const freeze = item => { if (item && typeof item === 'object') { for (const child of Object.values(item)) freeze(child); Object.freeze(item); } return item; };
    return freeze(copy);
}
function ownerKey(owner) {
    if (!owner || owner.windowId === undefined || owner.senderId === undefined) throw coded('INVALID_SESSION_OWNER');
    return `${String(owner.windowId)}\0${String(owner.senderId)}`;
}

class AnalysisSessionStore {
    #latest = new Map();
    set(owner, session) { const key = ownerKey(owner); const value = immutable(session); this.#latest.set(key, value); return value; }
    get(owner) { const value = this.#latest.get(ownerKey(owner)); if (!value) throw coded('NO_ANALYSIS_SESSION'); return value; }
    invalidateOwner(owner) { return this.#latest.delete(ownerKey(owner)); }
    invalidateWindow(windowId) { let count = 0; for (const [key, value] of this.#latest) if (value.owner.windowId === String(windowId)) { this.#latest.delete(key); count++; } return count; }
    invalidateAll() { const count = this.#latest.size; this.#latest.clear(); return count; }
    get size() { return this.#latest.size; }
}

module.exports = { AnalysisSessionStore, immutable };
