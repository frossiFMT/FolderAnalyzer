'use strict';

const { scanSelection } = require('./scanner');
const { entriesToTree, publicJob } = require('./comparison-adapter');
const crypto = require('node:crypto');

function coded(code) { const error = new Error(code); error.code = code; return error; }
function immutable(value) {
    const copy = structuredClone(value);
    const walk = item => { if (item && typeof item === 'object') { for (const child of Object.values(item)) walk(child); Object.freeze(item); } return item; };
    return walk(copy);
}

class RealAnalysisEngine {
    constructor({ registry, adapter, Core, scanner = scanSelection, limits = {}, ignoreStore = null }) {
        if (!registry || !adapter || !Core || typeof Core.compareJob !== 'function') throw coded('INVALID_ANALYSIS_ENGINE');
        this.registry = registry; this.adapter = adapter; this.Core = Core; this.scanner = scanner;
        this.ignoreStore = ignoreStore;
        this.limits = Object.freeze({ maxEntries: 1000000, maxDepth: 64, maxBatch: 512, ...limits });
    }

    /**
     * Drop any 'extra' entry (and its whole subtree, since appendExtraTree in core.js emits
     * one entry per descendant) that the user has explicitly marked as "fine as is" for this
     * job via the ignore store. Every derived field (matches/missing/extras/renameSuggestions/
     * contentWarnings/metrics) mirrors core.js's own compareJob construction so an ignored
     * extra disappears from the anomaly table AND stops counting against conformità -- not
     * just hidden from view.
     */
    #applyIgnoreList(jobId, compared) {
        if (!this.ignoreStore) return compared;
        const entries = compared.entries.filter((entry) => {
            const relative = (entry.actualPathSegments || []).join('\\');
            if (entry.status === 'extra') return !this.ignoreStore.isIgnored(jobId, relative);
            // "Accetta": a content warning the user reviewed and accepted as-is.
            if (entry.status === 'content-warning') return !this.ignoreStore.isIgnored(jobId, relative, 'content-warning');
            // A missing folder the user chose not to create (keyed by its template path, which,
            // unlike fixPathSegments, doesn't change when a parent gets renamed): dropped from the
            // report AND from the alignment plan, so "Allinea" won't create it either.
            if (entry.status === 'missing') return !this.ignoreStore.isIgnored(jobId, (entry.expectedPathSegments || []).join('\\'), 'missing');
            // A proposed rename the user chose to leave as is ('.' = the job folder itself).
            if (entry.status === 'rename-suggested') return !this.ignoreStore.isIgnored(jobId, relative || '.', 'rename');
            return true;
        });
        if (entries.length === compared.entries.length) return compared;
        return {
            code: compared.code,
            rootName: compared.rootName,
            entries,
            matches: entries.filter((entry) => entry.status === 'match'),
            missing: entries.filter((entry) => entry.status === 'missing'),
            extras: entries.filter((entry) => entry.status === 'extra'),
            renameSuggestions: entries.filter((entry) => entry.status === 'rename-suggested'),
            contentWarnings: entries.filter((entry) => entry.status === 'content-warning'),
            metrics: this.Core.calculateMetrics(entries)
        };
    }

    async analyze(context, hooks = {}) {
        const progress = typeof hooks.progress === 'function' ? hooks.progress : () => {};
        const cancelled = typeof hooks.isCancelled === 'function' ? hooks.isCancelled : () => false;
        if (this.ignoreStore) await this.ignoreStore.load();
        progress({ phase: 'discover', total: null, active: null, completed: 0, failed: 0, remaining: null, activity: 'Lettura delle cartelle' });
        // The scan phase is the one most likely to be slow (a network/SMB share can take
        // several seconds per directory read), and previously reported nothing at all between
        // the single static message above and the entries coming back -- the progress bar (and
        // ipc-controller's ETA/current-item fields) sat frozen for the whole scan. Both roots
        // are scanned concurrently via Promise.all below, so a shared counter (not one per
        // root) gives a single, steadily-climbing "completed" figure; 'active' carries the
        // literal entry path just scanned, mirroring the ipc-controller legacy scan pattern
        // this mirrors ('total: null, active: entry.path, activity: "Scansione..."').
        const scanCounts = { template: 0, target: 0 };
        const reportScan = (label, entryPath) => {
            scanCounts[label]++;
            progress({ phase: 'discover', total: null, active: entryPath, completed: scanCounts.template + scanCounts.target, failed: 0, remaining: null, activity: (label === 'template' ? 'Lettura del template: ' : 'Lettura della cartella commesse: ') + entryPath });
        };
        const mode = this.#mode(context.mode, context.target.displayName);
        // In a container (e.g. a whole archive) only the job folders are read: top-level folders
        // whose name is not "Cdddd ..." or "ddddd ..." (core.js parseJobRootName) are listed
        // but never entered, so they cost one directory read instead of their whole subtree.
        const onlyJobFolders = mode === 'container'
            ? ({ path: entryPath, depth }) => depth > 0 || !!this.Core.parseJobRootName(entryPath)
            : null;
        const [templateEntries, targetEntries] = await Promise.all([
            this.#scan(context.template, context.owner, (entryPath) => reportScan('template', entryPath)),
            this.#scan(context.target, context.owner, (entryPath) => reportScan('target', entryPath), onlyJobFolders)
        ]);
        const templateTree = entriesToTree(templateEntries);
        const targetTree = entriesToTree(targetEntries);
        const roles = this.Core.resolveTemplateRoles(templateTree);
        if (!roles.valid) throw Object.assign(new Error(roles.errors.join(' ')), { code: 'INVALID_TEMPLATE' });
        const jobs = this.#jobs(mode, context.target.displayName, targetTree);
        progress({ phase: 'analyze', total: jobs.length, active: null, completed: 0, failed: 0, remaining: jobs.length, activity: 'Confronto delle commesse' });
        const results = [], privateJobs = [];
        for (const job of jobs) {
            if (cancelled()) break;
            progress({ phase: 'analyze', total: jobs.length, active: job.name, completed: results.length, failed: 0, remaining: jobs.length - results.length, activity: `Analisi di ${job.name}` });
            const jobId = this.#jobId(job.name);
            const compared = this.#applyIgnoreList(jobId, this.Core.compareJob(templateTree, job.tree, job.name));
            let alignmentUnavailable = false;
            try {
                // Identity resolution is one native round-trip per node in this job's tree --
                // on a network share that's the second slow, previously-silent stretch (after
                // the scan above). 'completed'/'total' here stay the outer per-job counters
                // (unchanged, so the overall job count/ETA math in ipc-controller keeps
                // working); only 'active' and 'activity' move within a single job, giving a
                // visible sign of life while a large job's tree is being walked.
                let identityCount = 0;
                const targetTree = await this.#identityTree(job.tree, context.target.nativeToken, job.prefix, (relative) => {
                    identityCount++;
                    progress({ phase: 'analyze', total: jobs.length, active: relative ? `${job.name}\\${relative}` : job.name, completed: results.length, failed: 0, remaining: jobs.length - results.length, activity: `Verifica identità di ${job.name} (${identityCount})` });
                });
                privateJobs.push({ jobId, displayName: job.name, targetTree, comparison: { version: 1, entries: compared.entries } });
            } catch (identityError) {
                // The read-only comparison above never depends on directory identities;
                // only the later alignment step does. A native identity-lookup fault here
                // (queryIdentity failing for some node in this job's tree) must not abort
                // analysis for the whole selection, nor discard jobs already completed:
                // report this job's comparison as usual and simply leave it out of the
                // alignment plan, so the read-only analysis still completes for every job
                // even when one job's identity check misbehaves.
                alignmentUnavailable = true;
            }
            results.push({ ...publicJob(compared), jobId, alignmentUnavailable });
        }
        const status = results.length === jobs.length ? 'completed' : 'cancelled';
        const summary = results.reduce((sum, job) => {
            for (const key of ['match', 'missing', 'extra', 'renameSuggested', 'contentWarnings', 'total']) sum[key] += job.metrics[key];
            return sum;
        }, { match: 0, missing: 0, extra: 0, renameSuggested: 0, contentWarnings: 0, total: 0 });
        summary.jobs = results.length; summary.compliant = results.every(job => job.metrics.compliant);
        const publicReport = { status, total: jobs.length, completed: results.length, failed: 0, remaining: jobs.length - results.length, mode, jobs: results, summary };
        const privateArtifact = { version: 1, provenance: { analysisId: context.provenance.analysisId, ownerId: context.provenance.ownerId, templateGeneration: context.template.generation, targetGeneration: context.target.generation, mode: mode === 'single' ? 'single-job' : 'container' }, jobs: privateJobs };
        return immutable({ publicReport, privateArtifact });
    }

    async #scan(root, owner, onEntry, shouldDescend) {
        const entries = [];
        const privateRegistry = { resolveInternal: () => root };
        const options = shouldDescend ? { ...this.limits, shouldDescend } : this.limits;
        for await (const entry of this.scanner(privateRegistry, this.adapter, root.selectionId, owner, options)) { entries.push(entry); if (onEntry) onEntry(entry.path); }
        return entries;
    }
    #mode(requested, rootName) {
        if (!['single', 'container', 'auto'].includes(requested)) throw coded('INVALID_ANALYSIS_MODE');
        if (requested !== 'auto') return requested;
        return this.Core.parseJobRootName(rootName) ? 'single' : 'container';
    }
    #jobs(mode, rootName, targetTree) {
        if (mode === 'single') {
            if (!this.Core.parseJobRootName(rootName)) throw coded('INVALID_SINGLE_JOB_ROOT');
            return [{ name: rootName, tree: targetTree, prefix: '' }];
        }
        const names = Object.keys(targetTree.children).filter(name => this.Core.parseJobRootName(name)).sort((a, b) => a.localeCompare(b));
        if (!names.length) throw coded('NO_JOBS_FOUND');
        return names.map(name => ({ name, tree: targetTree.children[name], prefix: name }));
    }
    #jobId(name) { return `j-${crypto.createHash('sha256').update(name).digest('hex').slice(0, 24)}`; }
    async #identityTree(tree, token, prefix, onNode) {
        const visit = async (node, relative) => {
            const actual = await this.adapter.operation('queryIdentity', token, relative ? { path: relative } : {});
            if (onNode) onNode(relative);
            const children = Object.create(null);
            for (const name of Object.keys(node.children).sort((a, b) => a.localeCompare(b, 'en-US'))) children[name] = await visit(node.children[name], relative ? `${relative}\\${name}` : name);
            return { children, containedFiles: node.containedFiles.slice().sort((a, b) => a.localeCompare(b, 'en-US')), identity: actual.identity };
        };
        return visit(tree, prefix);
    }
}

module.exports = { RealAnalysisEngine, immutable };
