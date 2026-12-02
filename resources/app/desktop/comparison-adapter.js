'use strict';

const path = require('node:path');

function coded(code) { const error = new Error(code); error.code = code; return error; }
function node() { return { children: Object.create(null), containedFiles: [] }; }

function entriesToTree(entries) {
    const root = node();
    for (const entry of entries) {
        if (!entry || typeof entry.path !== 'string' || !['file', 'directory'].includes(entry.kind)) {
            throw coded('INVALID_SCAN_ENTRY');
        }
        const parts = entry.path.split(/[\\/]/);
        if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || /[:\0]/.test(part))) {
            throw coded('INVALID_SCAN_ENTRY');
        }
        let current = root;
        for (let index = 0; index < parts.length - 1; index++) {
            const part = parts[index];
            if (current.containedFiles.includes(part)) throw coded('SCAN_TREE_COLLISION');
            current = current.children[part] || (current.children[part] = node());
        }
        const leaf = parts.at(-1);
        if (entry.kind === 'directory') {
            if (current.containedFiles.includes(leaf)) throw coded('SCAN_TREE_COLLISION');
            current.children[leaf] ||= node();
        } else {
            if (current.children[leaf]) throw coded('SCAN_TREE_COLLISION');
            if (!current.containedFiles.includes(leaf)) current.containedFiles.push(leaf);
        }
    }
    return root;
}

function publicJob(result) {
    return {
        code: result.code,
        rootName: result.rootName,
        entries: result.entries,
        matches: result.matches,
        missing: result.missing,
        extras: result.extras,
        renameSuggestions: result.renameSuggestions,
        contentWarnings: result.contentWarnings,
        metrics: result.metrics
    };
}

module.exports = { entriesToTree, publicJob };
