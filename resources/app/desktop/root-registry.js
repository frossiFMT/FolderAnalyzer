'use strict';

const path = require('node:path');
const { randomBytes } = require('node:crypto');

function registryError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
}
const ROLES = new Set(['template', 'target']);
function validRole(role) { if (!ROLES.has(role)) throw registryError('INVALID_SELECTION_ROLE'); return role; }

class RootRegistry {
    #entries = new Map();
    #generations = new Map();
    #canonicalize;
    #releaseRoot;

    constructor({ canonicalize = value => path.resolve(String(value)), releaseRoot = async () => {} } = {}) {
        this.#canonicalize = canonicalize;
        this.#releaseRoot = releaseRoot;
    }

    async register({ rootPath, nativeToken, windowId, senderId, role }) {
        try {
            role = validRole(role);
            const owner = this.#owner(windowId, senderId);
            await this.#remove(entry => this.#owner(entry.windowId, entry.senderId) === owner && entry.role === role);
            const generationKey = this.#generationKey(owner, role);
            const generation = this.#generations.get(generationKey) || 0;
            const selectionId = randomBytes(24).toString('base64url');
            const canonicalPath = this.#canonicalize(rootPath);
            const displayName = this.#displayName(canonicalPath);
            this.#entries.set(selectionId, Object.freeze({
                rootPath: canonicalPath, nativeToken, displayName,
                windowId: String(windowId), senderId: String(senderId), generation, role
            }));
            return Object.freeze({ selectionId, displayName, role });
        } catch (error) {
            await this.#releaseRoot(nativeToken).catch(() => {});
            throw error;
        }
    }

    resolveInternal(selectionId, { windowId, senderId, role } = {}) {
        const entry = this.#entries.get(String(selectionId));
        if (!entry) throw registryError('INVALID_SELECTION');
        if (entry.windowId !== String(windowId) || entry.senderId !== String(senderId)) {
            throw registryError('SELECTION_OWNER_MISMATCH');
        }
        if (role !== undefined && entry.role !== validRole(role)) throw registryError('SELECTION_ROLE_MISMATCH');
        const generation = this.#generations.get(this.#generationKey(this.#owner(windowId, senderId), entry.role)) || 0;
        if (entry.generation !== generation) throw registryError('STALE_SELECTION');
        return Object.freeze({ ...entry });
    }

    /** Removes one selection and releases its native root (used before renaming that folder). */
    async detach(selectionId, owner = {}) {
        this.resolveInternal(selectionId, owner);
        const target = this.#entries.get(String(selectionId));
        await this.#remove(entry => entry === target);
    }

    async invalidateOwner({ windowId, senderId }) {
        const owner = this.#owner(windowId, senderId);
        for (const role of ROLES) { const key=this.#generationKey(owner,role); this.#generations.set(key,(this.#generations.get(key)||0)+1); }
        await this.#remove(entry => this.#owner(entry.windowId, entry.senderId) === owner);
    }

    async invalidateWindow(windowId) {
        const id = String(windowId);
        for (const entry of [...this.#entries.values()].filter(entry => entry.windowId === id)) { const key=this.#generationKey(this.#owner(entry.windowId,entry.senderId),entry.role); this.#generations.set(key,(this.#generations.get(key)||0)+1); }
        await this.#remove(entry => entry.windowId === id);
    }

    async invalidateAll() {
        await this.#remove(() => true);
        this.#generations.clear();
    }

    async #remove(predicate) {
        const removed = [];
        for (const [selectionId, entry] of this.#entries) if (predicate(entry)) { this.#entries.delete(selectionId); removed.push(entry.nativeToken); }
        await Promise.all(removed.map(token => this.#releaseRoot(token)));
    }

    #owner(windowId, senderId) { return `${String(windowId)}\0${String(senderId)}`; }
    #generationKey(owner, role) { return `${owner}\0${role}`; }

    #displayName(canonicalPath) {
        const withoutTrailingSeparators = String(canonicalPath).replace(/[\\/]+$/, '');
        let name = path.basename(withoutTrailingSeparators);
        name = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ').trim();
        return name ? name.slice(0, 80) : 'Radice selezionata';
    }
}

module.exports = { RootRegistry };
