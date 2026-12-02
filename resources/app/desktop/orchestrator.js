'use strict';

const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { RecoveryStore } = require('./recovery-store');

const clone = value => value == null ? value : structuredClone(value);
function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const child of Object.values(value)) deepFreeze(child);
    return Object.freeze(value);
}
function snapshotRequest(request) {
    const copy = clone(request || {});
    copy.operationId = copy.operationId || randomUUID();
    copy.mode = copy.mode === 'alignment' ? 'alignment' : 'analysis';
    copy.jobs = Array.isArray(copy.jobs) ? copy.jobs : [];
    copy.rootTokens = [...new Set((copy.rootTokens || []).map(String))];
    return deepFreeze(copy);
}
function nonGated(message) {
    const error = new Error(message); error.code = 'NON_GATED'; return error;
}

class DesktopOrchestrator {
    #cancelled = new Set();
    constructor({ adapter, analyzeJob, alignmentSpec, now = () => performance.now(),
        recoveryStore = (instance, rootToken) => new RecoveryStore(instance, rootToken) }) {
        Object.assign(this, { adapter, analyzeJob, alignmentSpec, now, recoveryStore });
    }
    cancel(operationId) { this.#cancelled.add(String(operationId)); }
    async run(request, onProgress = () => {}) {
        const run = snapshotRequest(request);
        const started = this.now();
        const attestedRoots = new Set();
        const result = { operationId: run.operationId, mode: run.mode, total: run.jobs.length,
            completed: 0, failed: 0, remaining: run.jobs.length, status: 'running', jobs: [] };
        let terminalEmitted = false;
        const emit = (phase, current, activity) => {
            const elapsedMs = Math.max(0, this.now() - started);
            const done = result.completed + result.failed;
            const etaMs = done > 0 && done < result.total ? elapsedMs / done * (result.total - done) : null;
            onProgress(clone(deepFreeze({ operationId: run.operationId, mode: run.mode, phase,
                total: result.total, active: current || null, current: current || null,
                completed: result.completed, failed: result.failed, remaining: result.total - done,
                elapsedMs, currentActivity: activity, etaMs })));
            if (phase === 'finished') terminalEmitted = true;
        };
        try {
            emit('planning', null, 'Pianificazione');
            if (run.mode === 'alignment') {
                if (!run.rootTokens.length || run.jobs.some(job => !run.rootTokens.includes(String(job.root)))) {
                    throw nonGated('alignment_roots_not_fully_attested');
                }
                for (const root of run.rootTokens) {
                    emit('capability-check', null, 'Verifica sicurezza filesystem');
                    await this.adapter.probeRootToken(root);
                    attestedRoots.add(root);
                }
            }
            for (let index = 0; index < run.jobs.length; index += 1) {
                if (this.#cancelled.has(run.operationId)) { result.status = 'cancelled'; break; }
                const internalJob = run.jobs[index];
                const current = internalJob.name;
                emit(run.mode, current, run.mode === 'analysis' ? 'Analisi commessa' : 'Allineamento commessa');
                try {
                    let value;
                    if (run.mode === 'analysis') {
                        value = await this.analyzeJob(clone(internalJob), clone(run));
                    } else {
                        const supplied = await this.alignmentSpec(clone(internalJob), clone(run));
                        const spec = deepFreeze({ ...supplied, rootToken: String(supplied && supplied.rootToken) });
                        if (spec.rootToken !== String(internalJob.root) || !attestedRoots.has(spec.rootToken)) {
                            throw nonGated('alignment_spec_root_not_attested_for_job');
                        }
                        value = await this.recoveryStore(this.adapter, spec.rootToken).runOperation(spec);
                    }
                    result.completed += 1;
                    result.jobs.push({ name: current, ok: true, value });
                    emit(run.mode, current, 'Commessa completata');
                } catch (error) {
                    result.failed += 1;
                    result.jobs.push({ name: current, ok: false, code: error.code || 'JOB_FAILED', message: error.message });
                    emit(run.mode, current, 'Commessa fallita');
                }
                result.remaining = result.total - result.completed - result.failed;
            }
            if (result.status !== 'cancelled') result.status = result.failed ? 'completed-with-errors' : 'completed';
            result.remaining = result.total - result.completed - result.failed;
            emit('finished', null, result.status === 'cancelled' ? 'Operazione annullata' : 'Operazione completata');
            return clone(result);
        } catch (error) {
            result.status = 'failed';
            result.remaining = result.total - result.completed - result.failed;
            if (!terminalEmitted) emit('finished', null, 'Operazione fallita');
            throw error;
        } finally {
            this.#cancelled.delete(run.operationId);
        }
    }
}

module.exports = { DesktopOrchestrator, snapshotRequest };
