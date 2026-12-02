'use strict';

const crypto = require('node:crypto');
const { RecoveryStore } = require('./recovery-store');

const ACTIONS = new Set(['create-directory', 'move-directory-no-replace', 'move-job-root-no-replace', 'merge-directory-conditional', 'remove-empty-source-conditional']);
const ID = /^[A-Za-z0-9_-]{1,96}$/;
const SEGMENT = /^(?!\.{1,2}$)(?!con(?:\.|$)|prn(?:\.|$)|aux(?:\.|$)|nul(?:\.|$)|com[1-9](?:\.|$)|lpt[1-9](?:\.|$))[^\\/:<>"|?*\0]{1,255}$/i;
function coded(code) { const error = new Error(code); error.code = code; return error; }
function code(error) { return error && (error.semanticCode || error.code); }
function frozen(value) { if (value && typeof value === 'object') { if (!Object.isFrozen(value)) return false; return Object.values(value).every(frozen); } return true; }
function relative(value) { if (typeof value !== 'string' || !value || value.split('\\').some((part) => !SEGMENT.test(part))) throw coded('INVALID_PRIVATE_PLAN'); return value; }
function prefix(root, child) { return root ? `${root}\\${child}` : child; }
function sameIdentity(actual, expected) { return actual && actual.identity === expected; }
function stableSuffix(value) { return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16); }
function childId(operationId, value) { return `s-${stableSuffix(operationId + '\0' + value)}`; }

function validatePlan(plan) {
    if (!frozen(plan) || !plan || plan.version !== 1 || !plan.provenance || !Array.isArray(plan.jobs)) throw coded('INVALID_PRIVATE_PLAN');
    if (!ID.test(plan.provenance.ownerId) || !Number.isSafeInteger(plan.provenance.targetGeneration) || plan.provenance.targetGeneration < 0) throw coded('INVALID_PRIVATE_PLAN');
    for (const job of plan.jobs) {
        if (!ID.test(job.jobId) || !Array.isArray(job.intentions) || !Array.isArray(job.manual) || typeof job.noChanges !== 'boolean') throw coded('INVALID_PRIVATE_PLAN');
        for (const item of job.intentions) {
            if (!item || !ACTIONS.has(item.action) || !ID.test(item.preconditionId) || !item.evidence) throw coded('INVALID_PRIVATE_PLAN');
            if (item.source !== undefined) relative(item.source);
            if (item.target !== undefined) relative(item.target);
        }
    }
    return plan;
}

class AuthoritativeCompiler {
    constructor({ adapter, resolveTarget, probeCapability, recoveryStore = RecoveryStore, maxMergeEntries = 10000 }) {
        if (!adapter || typeof adapter.operation !== 'function' || typeof adapter.readDirectory !== 'function' || typeof resolveTarget !== 'function' || typeof probeCapability !== 'function') throw coded('INVALID_COMPILER_DEPENDENCY');
        this.adapter = adapter; this.resolveTarget = resolveTarget; this.probeCapability = probeCapability; this.RecoveryStore = recoveryStore; this.maxMergeEntries = Math.min(maxMergeEntries, 10000);
    }

    async compilePrivatePlan(plan, binding) {
        validatePlan(plan);
        if (!binding || !ID.test(binding.targetSelectionId) || !Array.isArray(binding.jobs) || typeof binding.auditPath !== 'string') throw coded('INVALID_PRIVATE_BINDING');
        relative(binding.auditPath);
        const resolved = await this.resolveTarget(binding.targetSelectionId, plan.provenance.ownerId);
        if (!resolved || typeof resolved.nativeToken !== 'string' || resolved.generation !== plan.provenance.targetGeneration) throw coded('STALE_PROVENANCE');
        const byJob = new Map(binding.jobs.map((item) => {
            if (!item || !ID.test(item.jobId) || !ID.test(item.operationId) || (item.relativeRoot !== '' && (relative(item.relativeRoot), false))) throw coded('INVALID_PRIVATE_BINDING');
            return [item.jobId, Object.freeze({ operationId: item.operationId, relativeRoot: item.relativeRoot })];
        }));
        if (byJob.size !== plan.jobs.length || plan.jobs.some((job) => !byJob.has(job.jobId))) throw coded('INVALID_PRIVATE_BINDING');
        await this.probeCapability(resolved.nativeToken);
        const context = Object.freeze({ rootToken: resolved.nativeToken, auditPath: binding.auditPath, byJob });
        return Object.freeze({ run: (options = {}) => this.run(plan, context, options) });
    }

    async identity(root, path) { return this.adapter.operation('queryIdentity', root, { path }); }
    async absent(root, path) { try { await this.identity(root, path); return false; } catch (error) { if (code(error) === 'NOT_FOUND') return true; throw error; } }

    async move(root, from, to, expected) {
        let source;
        try { source = await this.identity(root, from); } catch (error) {
            if (code(error) !== 'NOT_FOUND') throw error;
            const destination = await this.identity(root, to);
            if (!sameIdentity(destination, expected)) throw coded('DESTINATION_IDENTITY_MISMATCH');
            return;
        }
        if (!sameIdentity(source, expected)) throw coded('SOURCE_IDENTITY_MISMATCH');
        try { await this.adapter.operation('moveNoReplace', root, { from, to }); }
        catch (error) {
            if (code(error) === 'DESTINATION_EXISTS') throw error;
            const sourceMissing = await this.absent(root, from);
            if (!sourceMissing) throw error;
            const destination = await this.identity(root, to);
            if (!sameIdentity(destination, expected)) throw coded('DESTINATION_IDENTITY_MISMATCH');
        }
    }

    async merge(root, source, target, store, operationId, stats) {
        const sourceEntries = (await this.adapter.readDirectory(root, source, 512)).entries.slice().sort((a, b) => a.name.localeCompare(b.name, 'en-US'));
        stats.entries += sourceEntries.length; if (stats.entries > this.maxMergeEntries) throw coded('MERGE_ENTRY_LIMIT');
        const targetEntries = new Map((await this.adapter.readDirectory(root, target, 512)).entries.map((entry) => [entry.name.toLocaleLowerCase('en-US'), entry]));
        for (const entry of sourceEntries) {
            if (!SEGMENT.test(entry.name) || entry.reparse) throw coded('UNSAFE_LIVE_ENTRY');
            const from = prefix(source, entry.name), to = prefix(target, entry.name), existing = targetEntries.get(entry.name.toLocaleLowerCase('en-US'));
            if (!existing) {
                const expected = (await this.identity(root, from)).identity;
                try { await this.move(root, from, to, expected); }
                catch (error) { if (code(error) !== 'DESTINATION_EXISTS') throw error; await store.receipt(childId(operationId, `conflict:${from}`), 'conflict', { code: 'DESTINATION_EXISTS', relative: to }); stats.conflicts++; }
            } else if (entry.type === 'directory' && existing.type === 'directory' && !existing.reparse) {
                await this.merge(root, from, to, store, operationId, stats);
                const remaining = await this.adapter.readDirectory(root, from, 512);
                if (remaining.entries.length === 0) { const identity = (await this.identity(root, from)).identity; await this.adapter.operation('removeEmptyDirectory', root, { path: from, expectedIdentity: identity }); }
            } else {
                await store.receipt(childId(operationId, `conflict:${from}`), 'conflict', { code: 'ENTRY_COLLISION', relative: to }); stats.conflicts++;
            }
        }
    }

    async executeJob(planJob, binding, context) {
        if (planJob.noChanges || planJob.intentions.length === 0) return { name: planJob.displayName, ok: true, manual: planJob.manual, noChanges: planJob.noChanges, conflicts: 0 };
        const root = context.rootToken, store = new this.RecoveryStore(this.adapter, root), stats = { entries: 0, conflicts: 0 };
        const at = (value) => prefix(binding.relativeRoot, value);
        let currentItem = null;
        try { await store.runOperation({ id: binding.operationId, intent: { version: 1, jobId: planJob.jobId, intentions: planJob.intentions }, auditPath: context.auditPath, auditRow: [planJob.displayName, 'completed'], verifyDestination: async () => false,
            commitDestination: async () => {
                for (const item of planJob.intentions) {
                    const stepId = childId(binding.operationId, item.preconditionId), prior = await store.recover(stepId); if (prior.states.completed) continue;
                    currentItem = { action: item.action, source: item.source, target: item.target, resolvedSource: item.source !== undefined ? at(item.source) : undefined, resolvedTarget: item.target !== undefined ? at(item.target) : undefined, preconditionId: item.preconditionId };
                    if (item.action === 'create-directory') { if (!(await this.absent(root, at(item.target)))) throw coded('DESTINATION_EXISTS'); await this.adapter.operation('createDirectoryNew', root, { path: at(item.target) }); }
                    else if (item.action === 'move-directory-no-replace') await this.move(root, at(item.source), at(item.target), item.evidence.sourceIdentity);
                    else if (item.action === 'move-job-root-no-replace') await this.move(root, item.source, item.target, item.evidence.sourceIdentity);
                    else if (item.action === 'merge-directory-conditional') {
                        if (!sameIdentity(await this.identity(root, at(item.source)), item.evidence.sourceIdentity) || !sameIdentity(await this.identity(root, at(item.target)), item.evidence.destinationIdentity)) throw coded('SOURCE_IDENTITY_MISMATCH');
                        await this.merge(root, at(item.source), at(item.target), store, binding.operationId, stats);
                    }
                    if (item.action !== 'remove-empty-source-conditional') await store.receipt(stepId, 'completed', { preconditionId: item.preconditionId });
                }
            },
            cleanupSource: async () => { for (const item of planJob.intentions) if (item.action === 'remove-empty-source-conditional') { const stepId = childId(binding.operationId, item.preconditionId), prior = await store.recover(stepId); if (prior.states.completed) continue; const source = at(item.source), listing = await this.adapter.readDirectory(root, source, 1); if (listing.entries.length) throw coded('SOURCE_NOT_EMPTY'); const actual = await this.identity(root, source); if (!sameIdentity(actual, item.evidence.sourceIdentity)) throw coded('SOURCE_IDENTITY_MISMATCH'); await this.adapter.operation('removeEmptyDirectory', root, { path: source, expectedIdentity: item.evidence.sourceIdentity }); await store.receipt(stepId, 'completed', { preconditionId: item.preconditionId }); } }
        }); } catch (error) { error.conflicts = stats.conflicts; error.lastAttemptedItem = currentItem; throw error; }
        return { name: planJob.displayName, ok: true, manual: planJob.manual, conflicts: stats.conflicts };
    }

    async run(plan, context, { isCancelled = () => false, progress = () => {} } = {}) {
        const results = []; let completed = 0, failed = 0, conflicts = 0;
        for (const job of plan.jobs) {
            if (isCancelled()) break;
            progress({ total: plan.jobs.length, active: job.displayName, completed, failed, conflicts, remaining: plan.jobs.length - completed - failed, activity: `Allineamento di ${job.displayName}` });
            try { const result = await this.executeJob(job, context.byJob.get(job.jobId), context); results.push(result); completed++; conflicts += result.conflicts; }
            catch (error) { conflicts += error.conflicts || 0; results.push({ name: job.displayName, ok: false, code: code(error) || 'UNKNOWN_ERROR', lastAttemptedItem: error.lastAttemptedItem || null, errorMessage: error && error.message || null }); failed++; }
            progress({ total: plan.jobs.length, active: null, completed, failed, conflicts, remaining: plan.jobs.length - completed - failed, activity: failed ? 'Commessa fallita' : 'Commessa completata' });
        }
        return Object.freeze({ total: plan.jobs.length, completed, failed, conflicts, remaining: plan.jobs.length - completed - failed, status: results.length < plan.jobs.length ? 'cancelled' : failed ? 'failed' : 'completed', active: null, current: null, jobs: Object.freeze(results) });
    }
}

module.exports = { AuthoritativeCompiler, validatePlan };
