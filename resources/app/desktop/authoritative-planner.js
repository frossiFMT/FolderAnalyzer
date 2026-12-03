'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

const LIMITS = Object.freeze({ maxJobs: 1000, maxEntries: 1000000, maxIntentions: 1000000 });
const ACTIONS = new Set(['create-directory', 'move-directory-no-replace', 'move-job-root-no-replace', 'merge-directory-conditional', 'remove-empty-source-conditional']);
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function exact(value, keys, code) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) fail(code);
}
function opaque(value, code) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(value)) fail(code);
    return value;
}
function relativeSegments(value) {
    if (!Array.isArray(value) || value.length === 0) fail('UNSAFE_RELATIVE_PATH');
    return value.map((part) => {
        if (typeof part !== 'string' || !part || part.length > 255 || part === '.' || part === '..' || part.includes('\0') || part.includes(':') || /[\\/<>"|?*]/.test(part) || path.win32.isAbsolute(part) || DEVICE.test(part)) fail('UNSAFE_RELATIVE_PATH');
        return part;
    });
}
function rel(value) { return relativeSegments(value).join('\\'); }
function id(value, code) { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(value)) fail(code); return value; }
function identity(value) {
    if (typeof value !== 'string' || (!/^[A-Za-z0-9_-]{1,96}$/.test(value) && !/^[0-9A-F]{8}:[0-9A-F]{16}$/.test(value))) fail('INVALID_IDENTITY');
    return value;
}
function generation(value) { if (!Number.isSafeInteger(value) || value < 0) fail('STALE_PROVENANCE'); return value; }
function stableId(parts) { return crypto.createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 32); }

function validateTree(node, seen, prefix) {
    exact(node, ['children', 'containedFiles', 'identity'], 'INVALID_TARGET_TREE');
    if (!node.children || typeof node.children !== 'object' || Array.isArray(node.children) || !Array.isArray(node.containedFiles)) fail('INVALID_TARGET_TREE');
    identity(node.identity);
    const folded = new Set();
    for (const name of Object.keys(node.children)) {
        relativeSegments([name]);
        const key = name.toLocaleLowerCase('en-US');
        if (folded.has(key)) fail('AMBIGUOUS_CASE_COLLISION');
        folded.add(key);
        validateTree(node.children[name], seen, prefix.concat(name));
    }
    for (const name of node.containedFiles) relativeSegments([name]);
    seen.set(prefix.join('\\'), node);
}

function comparisonEntry(entry) {
    exact(entry, ['type', 'status', 'role', 'name', 'expectedName', 'actualName', 'pathSegments', 'expectedPathSegments', 'actualPathSegments', 'fixPathSegments', 'renameTo', 'contentRule', 'detail', 'files', 'containedFiles'], 'INVALID_COMPARISON_ENTRY');
    // Only 'extra' entries carry containedFiles (core.js's appendExtraTree): the direct files
    // the "move-files" manual action may move, so they are validated as real path segments.
    if (Object.hasOwn(entry, 'containedFiles')) {
        if (entry.status !== 'extra' || !Array.isArray(entry.containedFiles) || entry.containedFiles.length > 512) fail('INVALID_COMPARISON_ENTRY');
        for (const name of entry.containedFiles) relativeSegments([name]);
    }
    const contentWarning = entry.status === 'content-warning';
    if (contentWarning) {
        if (entry.type !== 'content-validation' || entry.role !== 'content' || !['plc-file', 'schema-file', 'hmi-file'].includes(entry.contentRule) || typeof entry.detail !== 'string' || !entry.detail.trim() || entry.detail.length > 1000 || /[\u0000-\u001F\u007F-\u009F]/.test(entry.detail)) fail('INVALID_COMPARISON_ENTRY');
        // Every current, non-conforming file in this folder (see core.js's makeContentWarning),
        // each with an optional editable rename suggestion -- powers the in-app "rename file"
        // manual action (ipc-controller.js's CHANNELS.manualAction, 'rename-file'). Re-validated
        // here with the same rigor as every other field on this entry, since this whole artifact
        // is about to drive a live filesystem mutation.
        if (!Array.isArray(entry.files) || entry.files.length > 500) fail('INVALID_COMPARISON_ENTRY');
        for (const file of entry.files) {
            if (!file || typeof file !== 'object' || Array.isArray(file) || Object.keys(file).some((key) => !['name', 'suggested'].includes(key))) fail('INVALID_COMPARISON_ENTRY');
            relativeSegments([file.name]);
            if (file.suggested !== null) {
                if (typeof file.suggested !== 'string') fail('INVALID_COMPARISON_ENTRY');
                relativeSegments([file.suggested]);
            }
        }
    } else if (entry.type !== 'directory' || !['match', 'missing', 'extra', 'rename-suggested'].includes(entry.status) || Object.hasOwn(entry, 'detail') || Object.hasOwn(entry, 'files')) {
        fail('INVALID_COMPARISON_ENTRY');
    }
    for (const key of ['pathSegments', 'expectedPathSegments', 'actualPathSegments', 'fixPathSegments']) {
        if (entry[key] !== null && entry[key] !== undefined && (!Array.isArray(entry[key]) || (entry[key].length && !relativeSegments(entry[key])))) fail('INVALID_COMPARISON_ENTRY');
    }
    return structuredClone(entry);
}

function planPrivateAnalysis(artifact, limits = {}) {
    exact(artifact, ['version', 'provenance', 'jobs'], 'INVALID_PRIVATE_ARTIFACT');
    if (artifact.version !== 1 || !Array.isArray(artifact.jobs)) fail('INVALID_PRIVATE_ARTIFACT');
    exact(artifact.provenance, ['analysisId', 'ownerId', 'templateGeneration', 'targetGeneration', 'mode'], 'INVALID_PROVENANCE');
    const provenance = {
        analysisId: opaque(artifact.provenance.analysisId, 'INVALID_ANALYSIS_ID'),
        ownerId: opaque(artifact.provenance.ownerId, 'INVALID_OWNER'),
        templateGeneration: generation(artifact.provenance.templateGeneration),
        targetGeneration: generation(artifact.provenance.targetGeneration),
        mode: ['single-job', 'container'].includes(artifact.provenance.mode) ? artifact.provenance.mode : fail('INVALID_MODE')
    };
    const cap = (name) => {
        const value = limits[name] === undefined ? LIMITS[name] : Math.min(limits[name], LIMITS[name]);
        if (!Number.isSafeInteger(value) || value < 1) fail('INVALID_PLAN_LIMIT');
        return value;
    };
    const maxJobs = cap('maxJobs'), maxEntries = cap('maxEntries'), maxIntentions = cap('maxIntentions');
    if (artifact.jobs.length > maxJobs) fail('PLAN_JOB_LIMIT');
    let entryCount = 0, intentionCount = 0;
    const jobs = artifact.jobs.map((job) => {
        exact(job, ['jobId', 'displayName', 'targetTree', 'comparison'], 'INVALID_ARTIFACT_JOB');
        id(job.jobId, 'INVALID_JOB_ID');
        if (typeof job.displayName !== 'string' || !job.displayName || job.displayName.length > 160 || /[\0\r\n]/.test(job.displayName)) fail('INVALID_JOB_NAME');
        exact(job.comparison, ['version', 'entries'], 'INVALID_COMPARISON');
        if (job.comparison.version !== 1 || !Array.isArray(job.comparison.entries)) fail('INVALID_COMPARISON');
        const nodes = new Map(); validateTree(job.targetTree, nodes, []);
        const entries = job.comparison.entries.map(comparisonEntry);
        entryCount += entries.length; if (entryCount > maxEntries) fail('PLAN_ENTRY_LIMIT');
        // Creations and moves are collected separately and emitted creations-first (see the
        // concatenation after the loop). A missing directory's target is built from
        // fixPathSegments, i.e. from the CURRENT names of its already-existing ancestors --
        // including an ancestor that is itself about to be renamed (e.g. "C0xxx-00 Rete" ->
        // "C0187-00 Rete", or a subjob name differing only in spacing). core.js emits that
        // ancestor's rename entry before its descendants' missing entries, so executing in
        // entry order would rename the ancestor first and then try to create the child under
        // a name that no longer exists. Creating everything first, while every ancestor still
        // has its current name, and only then renaming/merging carries the new folders along.
        const creations = [], moves = [], manual = [];
        let rootRename = null;
        for (const entry of entries) {
            if (entry.status === 'match') continue;
            if (entry.status === 'content-warning' || entry.status === 'extra') {
                manual.push(Object.freeze({ reason: entry.status, relative: entry.pathSegments && entry.pathSegments.length ? rel(entry.pathSegments) : null }));
                continue;
            }
            if (entry.status === 'rename-suggested' && entry.role === 'root') {
                rootRename = entry;
                continue;
            }
            // A machine folder recognized only via the no-hyphen fallback in
            // core.js's parseSubjobName (role:'subjob-manual-rename', e.g. "C018701 ..."
            // instead of "C0187-01 ...") never gets an automatic move intention, unlike an
            // ordinary subjob rename (mis-cased/mis-spaced but already hyphenated) a few
            // lines below. It always lands in `manual` so it surfaces as something to
            // confirm, not something Allinea silently renames on the live server.
            if (entry.status === 'rename-suggested' && entry.role === 'subjob-manual-rename') {
                manual.push(Object.freeze({ reason: 'machine-folder-rename', relative: entry.actualPathSegments && entry.actualPathSegments.length ? rel(entry.actualPathSegments) : null }));
                continue;
            }
            if (entry.status === 'missing') {
                const target = rel(entry.fixPathSegments || entry.expectedPathSegments);
                // Missing directories are always created automatically, even when an unrelated
                // "extra" folder happens to sit in the same parent directory: extra folders are
                // reported separately (reason 'extra') for manual review/rename/deletion, and are
                // never treated as a reason to withhold creating the missing directory itself.
                // Every missing directory gets its own create-directory intention, including ones
                // nested inside another missing directory: create-directory only makes a single
                // level (no-replace, non-recursive), so a nested entry can never be left to be
                // created "for free" by its ancestor's own creation. Entries are appended in
                // parent-before-child order (see appendMissingTree in core.js), so intentions
                // execute in that same order and each parent already exists by the time its
                // child's create-directory step runs.
                creations.push({ action: 'create-directory', target, preconditionId: stableId([job.jobId, 'absent', target]), evidence: { expected: 'absent', comparisonVersion: 1 } });
                continue;
            }
            if (entry.status === 'rename-suggested') {
                const source = rel(entry.actualPathSegments), target = rel(entry.expectedPathSegments);
                const sourceNode = nodes.get(source); if (!sourceNode) fail('MISSING_IDENTITY_EVIDENCE');
                if (nodes.has(target)) {
                    moves.push({ action: 'merge-directory-conditional', source, target, preconditionId: stableId([job.jobId, sourceNode.identity, source, target]), evidence: { sourceIdentity: sourceNode.identity, destinationIdentity: nodes.get(target).identity, comparisonVersion: 1 } });
                    moves.push({ action: 'remove-empty-source-conditional', source, preconditionId: stableId([job.jobId, sourceNode.identity, source, 'empty']), evidence: { sourceIdentity: sourceNode.identity, expected: 'empty', comparisonVersion: 1 } });
                } else {
                    moves.push({ action: 'move-directory-no-replace', source, target, preconditionId: stableId([job.jobId, sourceNode.identity, source, target]), evidence: { sourceIdentity: sourceNode.identity, destinationExpected: 'absent', comparisonVersion: 1 } });
                }
            }
        }
        const intentions = creations.concat(moves);
        if (rootRename) {
            if (provenance.mode === 'container' && intentions.length === 0 && typeof rootRename.renameTo === 'string') {
                const target = relativeSegments([rootRename.renameTo])[0];
                if (job.displayName === target) {
                    manual.push(Object.freeze({ reason: 'root-rename', relative: null }));
                } else {
                intentions.push({ action: 'move-job-root-no-replace', source: job.displayName, target, preconditionId: stableId([job.jobId, job.targetTree.identity, job.displayName, target]), evidence: { sourceIdentity: job.targetTree.identity, destinationExpected: 'absent', comparisonVersion: 1 } });
                }
            } else {
                manual.push(Object.freeze({ reason: 'root-rename', relative: null }));
            }
        }
        intentionCount += intentions.length; if (intentionCount > maxIntentions) fail('PLAN_INTENTION_LIMIT');
        for (const intention of intentions) if (!ACTIONS.has(intention.action)) fail('INVALID_INTENTION');
        return { jobId: job.jobId, displayName: job.displayName, intentions, manual, noChanges: intentions.length === 0 && manual.length === 0 };
    });
    return deepFreeze(structuredClone({ version: 1, provenance, jobs }));
}

function deepFreeze(value) { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const child of Object.values(value)) deepFreeze(child); } return value; }

module.exports = { planPrivateAnalysis, LIMITS, ACTIONS };
