(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.FolderAnalyzerFileSystemOps = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    function operationError(code, message, cause, details) {
        var error = new Error(message);
        error.code = code;
        if (cause) error.cause = cause;
        details = details || {};
        error.operationId = details.operationId || null;
        error.sourcePath = Array.isArray(details.sourcePath) ? details.sourcePath.slice() : [];
        error.destinationPath = Array.isArray(details.destinationPath) ? details.destinationPath.slice() : [];
        error.completedMoves = Array.isArray(details.completedMoves) ? details.completedMoves.slice() : [];
        error.sourceDirectoryEmpty = typeof details.sourceDirectoryEmpty === 'boolean'
            ? details.sourceDirectoryEmpty : null;
        var rollback = details.rollback || {};
        error.rollback = {
            attempted: rollback.attempted === true,
            succeeded: rollback.succeeded === true,
            status: rollback.status || 'not-attempted',
            ownedArtifacts: Array.isArray(rollback.ownedArtifacts) ? rollback.ownedArtifacts.slice() : []
        };
        error.remaining = Array.isArray(details.remaining) ? details.remaining.slice() : [];
        return error;
    }

    async function existingDirectory(parent, name) {
        try {
            return await parent.getDirectoryHandle(name, { create: false });
        } catch (error) {
            if (error && error.name === 'NotFoundError') return null;
            throw error;
        }
    }

    function normalizedCaseName(name) {
        var value = String(name == null ? '' : name);
        if (typeof value.normalize === 'function') value = value.normalize('NFC');
        return value.toUpperCase();
    }

    function isCaseOnlyRename(sourceName, destinationName) {
        return sourceName !== destinationName
            && normalizedCaseName(sourceName) === normalizedCaseName(destinationName);
    }

    /**
     * getDirectoryHandle() follows the case-sensitivity of the filesystem.
     * On a normal Windows volume asking for "FRANCIA" can therefore resolve
     * the existing physical entry "Francia". values() is the only reliable
     * way to determine whether the exact destination spelling already exists.
     */
    async function exactDirectoryEntry(parent, name) {
        for await (var entry of parent.values()) {
            if (entry.kind === 'directory' && entry.name === name) return entry;
        }
        return null;
    }

    async function requireExactDirectoryEntry(parent, name) {
        var entry = await exactDirectoryEntry(parent, name);
        if (entry) return entry;
        throw operationError(
            'ATOMIC_MOVE_UNVERIFIED',
            'La rinomina atomica non può essere verificata nella cartella contenitore.'
        );
    }

    /**
     * Rename a directory without ever falling back to copy + delete.
     * This is mandatory for job roots: browser directory enumeration may omit
     * Windows shell objects such as .lnk files, making a copied tree incomplete.
     */
    async function moveDirectoryAtomically(parent, sourceName, destinationName, options) {
        var source = await parent.getDirectoryHandle(sourceName, { create: false });
        if (sourceName === destinationName) return source;
        var destination = await existingDirectory(parent, destinationName);

        // A case-sensitive share can contain both spellings. That is a real
        // conflict, even if the names differ only by case.
        var exactDestination = await exactDirectoryEntry(parent, destinationName);
        if (exactDestination && sourceName !== destinationName) {
            throw operationError(
                'ATOMIC_MOVE_DESTINATION_EXISTS',
                'Esiste già una cartella distinta con il nome di destinazione.',
                null,
                { operationId: options && options.operationId, sourcePath: [sourceName], destinationPath: [destinationName] }
            );
        }

        if (isCaseOnlyRename(sourceName, destinationName) && !exactDestination) {
            destination = null;
        }

        var moveDirectoryWithoutReplace = atomicDirectoryMover(options);
        if (!moveDirectoryWithoutReplace) {
            throw operationError(
                'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE',
                'La rinomina richiede una capability atomica senza sovrascrittura.',
                null,
                { operationId: options && options.operationId, sourcePath: [sourceName], destinationPath: [destinationName] }
            );
        }

        if (destination) {
            if (typeof source.isSameEntry !== 'function') {
                throw operationError(
                    'ATOMIC_MOVE_UNVERIFIABLE',
                    'Il browser non può verificare in sicurezza la cartella principale.'
                );
            }
            if (!await source.isSameEntry(destination)) {
                throw operationError(
                    'ATOMIC_MOVE_DESTINATION_EXISTS',
                    'Esiste già una cartella distinta con il nome di destinazione.',
                    null,
                    { operationId: options && options.operationId, sourcePath: [sourceName], destinationPath: [destinationName] }
                );
            }
        }

        try {
            await moveDirectoryWithoutReplace(source, parent, destinationName);
        } catch (error) {
            var appeared = await exactDirectoryEntry(parent, destinationName);
            throw operationError(
                appeared ? 'ATOMIC_MOVE_DESTINATION_EXISTS' : (error.code || 'ATOMIC_MOVE_FAILED'),
                appeared ? 'La destinazione è apparsa durante la rinomina.' : error.message,
                error,
                { operationId: options && options.operationId, sourcePath: [sourceName], destinationPath: [destinationName] }
            );
        }
        return requireExactDirectoryEntry(parent, destinationName);
    }

    function isMissingEntryError(error) {
        return error && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');
    }

    async function entryKind(directory, name) {
        try {
            await directory.getFileHandle(name, { create: false });
            return 'file';
        } catch (fileError) {
            if (!isMissingEntryError(fileError)) throw fileError;
        }
        try {
            await directory.getDirectoryHandle(name, { create: false });
            return 'directory';
        } catch (directoryError) {
            if (!isMissingEntryError(directoryError)) throw directoryError;
        }
        return null;
    }

    async function hasEntries(directory) {
        for await (var ignored of directory.values()) return true;
        return false;
    }

    async function directoryContents(directory) {
        var contents = { files: 0, directories: 0 };
        for await (var entry of directory.values()) {
            if (entry.kind === 'file') contents.files += 1;
            else if (entry.kind === 'directory') contents.directories += 1;
        }
        return contents;
    }

    /** Collect paths that cannot be merged without replacing existing data. */
    async function collectMergeConflicts(source, destination, prefix, conflicts) {
        conflicts = conflicts || [];
        prefix = prefix || [];
        for await (var entry of source.values()) {
            var destinationKind = await entryKind(destination, entry.name);
            var current = prefix.concat(entry.name);
            if (!destinationKind) continue;
            if (entry.kind !== destinationKind || entry.kind === 'file') {
                conflicts.push(current.join('\\'));
            } else {
                await collectMergeConflicts(
                    entry,
                    await destination.getDirectoryHandle(entry.name, { create: false }),
                    current,
                    conflicts
                );
            }
        }
        return conflicts;
    }

    function mergeProgressError(error, completedMoves, state) {
        if (!error || typeof error !== 'object') error = operationError('MERGE_PARTIAL', String(error));
        if (!error.code) error.code = 'MERGE_PARTIAL';
        error.mergeRecoverable = true;
        error.completedMoves = completedMoves.map(function (item) {
            return { source: item.source.slice(), destination: item.destination.slice() };
        });
        state = state || {};
        error.operationId = state.operationId || error.operationId || null;
        error.sourcePath = (state.sourcePath || error.sourcePath || []).slice();
        error.sourceDirectoryEmpty = typeof state.sourceDirectoryEmpty === 'boolean'
            ? state.sourceDirectoryEmpty
            : (typeof error.sourceDirectoryEmpty === 'boolean' ? error.sourceDirectoryEmpty : null);
        error.destinationPath = (state.destinationPath || error.destinationPath || []).slice();
        var rollback = state.rollback || error.rollback || {};
        error.rollback = {
            attempted: rollback.attempted === true,
            succeeded: rollback.succeeded === true,
            status: rollback.status || 'not-attempted',
            ownedArtifacts: Array.isArray(rollback.ownedArtifacts) ? rollback.ownedArtifacts.slice() : []
        };
        error.remaining = (state.remaining || error.remaining || []).slice();
        return error;
    }

    function atomicFileMover(options) {
        var mover = options && options.atomicMoveFile;
        return typeof mover === 'function' && mover.guaranteesNoReplace === true ? mover : null;
    }

    function atomicDirectoryMover(options) {
        var mover = options && options.atomicMoveDirectory;
        return typeof mover === 'function' && mover.guaranteesNoReplace === true ? mover : null;
    }

    function exclusiveDirectoryCreator(options) {
        var creator = options && options.createDirectoryExclusive;
        return typeof creator === 'function' && creator.guaranteesNoReplace === true ? creator : null;
    }

    function ownershipVerifier(options) {
        var verifier = options && options.verifyDirectoryOwnership;
        return typeof verifier === 'function' && verifier.guaranteesOwnershipVerification === true ? verifier : null;
    }

    async function requiresDirectoryCreation(source, destination, skipConflicts) {
        for await (var entry of source.values()) {
            if (entry.kind !== 'directory') continue;
            var destinationKind = await entryKind(destination, entry.name);
            if (!destinationKind) return true;
            if (destinationKind === 'directory' && await requiresDirectoryCreation(
                entry,
                await destination.getDirectoryHandle(entry.name, { create: false }),
                skipConflicts
            )) return true;
        }
        return false;
    }

    async function createOwnedDirectory(parent, name, options, creationPlan) {
        var creator = exclusiveDirectoryCreator(options);
        if (!creator) {
            throw operationError('ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE', 'La creazione esclusiva della directory non è disponibile.');
        }
        var result = await creator(parent, name);
        if (!result || !result.handle || !result.ownershipToken) {
            if (result && result.handle) {
                creationPlan.directories.push({ parent: parent, name: name, handle: result.handle, ownershipToken: null });
            }
            throw operationError('ALIGNMENT_OWNERSHIP_TOKEN_UNAVAILABLE', 'La creazione non ha restituito un ownership token verificabile.');
        }
        creationPlan.directories.push({
            parent: parent,
            name: name,
            handle: result.handle,
            ownershipToken: result.ownershipToken
        });
        return result.handle;
    }

    async function containsFile(directory) {
        for await (var entry of directory.values()) {
            if (entry.kind === 'file' || await containsFile(entry)) return true;
        }
        return false;
    }

    async function requiresFileMove(source, destination, skipConflicts) {
        for await (var entry of source.values()) {
            var destinationKind = await entryKind(destination, entry.name);
            if (entry.kind === 'file') {
                if (!destinationKind) return true;
                continue;
            }
            if (destinationKind === 'directory') {
                if (await requiresFileMove(
                    entry,
                    await destination.getDirectoryHandle(entry.name, { create: false }),
                    skipConflicts
                )) return true;
            } else if (!destinationKind && await containsFile(entry)) {
                return true;
            }
        }
        return false;
    }

    async function copyDirectoryForMerge(source, destination, skipConflicts, removalPlan, creationPlan, prefix, completedMoves, options) {
        prefix = prefix || [];
        completedMoves = completedMoves || [];
        for await (var entry of source.values()) {
            var destinationKind = await entryKind(destination, entry.name);
            if (entry.kind === 'directory') {
                if (destinationKind === 'file') {
                    if (skipConflicts) continue;
                    throw operationError('MERGE_CONFLICT', 'Conflitto con il file "' + entry.name + '".');
                }
                var targetDirectory = destinationKind
                    ? await destination.getDirectoryHandle(entry.name, { create: false })
                    : await createOwnedDirectory(destination, entry.name, options, creationPlan);
                if (!destinationKind) {
                    // createOwnedDirectory records ownership before recursion.
                }
                await copyDirectoryForMerge(
                    entry,
                    targetDirectory,
                    skipConflicts,
                    removalPlan,
                    creationPlan,
                    prefix.concat(entry.name),
                    completedMoves,
                    options
                );
                removalPlan.directories.push({ parent: source, name: entry.name, handle: entry });
            } else {
                if (destinationKind) {
                    if (skipConflicts) continue;
                    throw operationError('MERGE_CONFLICT', 'Conflitto con "' + entry.name + '".');
                }
                var moveWithoutReplace = atomicFileMover(options);
                if (!moveWithoutReplace) {
                    throw mergeProgressError(operationError(
                        'MERGE_ATOMIC_FINALIZATION_UNAVAILABLE',
                        'Il browser non offre una finalizzazione atomica senza sovrascrittura per "' + entry.name + '".'
                    ), completedMoves);
                }
                try {
                    await moveWithoutReplace(entry, destination, entry.name);
                } catch (moveError) {
                    var appeared = await entryKind(destination, entry.name);
                    var error = appeared
                        ? operationError('MERGE_DESTINATION_APPEARED', 'Conflitto: "' + entry.name + '" è apparso durante il merge.', moveError)
                        : moveError;
                    throw mergeProgressError(error, completedMoves);
                }
                completedMoves.push({
                    source: prefix.concat(entry.name),
                    destination: prefix.concat(entry.name)
                });
            }
        }
    }

    /** Undo only entries created by the current copy attempt. */
    async function rollbackCreatedEntries(creationPlan, options) {
        var complete = true;
        for (var directoryIndex = creationPlan.directories.length - 1; directoryIndex >= 0; directoryIndex -= 1) {
            var directoryEntry = creationPlan.directories[directoryIndex];
            try {
                var verifier = ownershipVerifier(options);
                if (!directoryEntry.ownershipToken || !verifier
                        || !await verifier(directoryEntry.parent, directoryEntry.name, directoryEntry.ownershipToken)) {
                    complete = false;
                } else if (!(await hasEntries(directoryEntry.handle))) {
                    await directoryEntry.parent.removeEntry(directoryEntry.name);
                } else {
                    complete = false;
                }
            } catch (error) {
                if (!error || error.name !== 'NotFoundError') complete = false;
            }
        }
        return complete;
    }

    async function applyMergeRemovals(removalPlan) {
        for (var fileIndex = 0; fileIndex < removalPlan.files.length; fileIndex += 1) {
            var fileEntry = removalPlan.files[fileIndex];
            await fileEntry.parent.removeEntry(fileEntry.name);
        }
        for (var directoryIndex = 0; directoryIndex < removalPlan.directories.length; directoryIndex += 1) {
            var directoryEntry = removalPlan.directories[directoryIndex];
            if (!(await hasEntries(directoryEntry.handle))) {
                await directoryEntry.parent.removeEntry(directoryEntry.name);
            }
        }
    }

    /**
     * Copy a complete merge plan before removing any source entry. Conflicting
     * entries remain untouched when skipConflicts is true.
     */
    async function mergeDirectory(source, destination, skipConflicts, options) {
        var removalPlan = { files: [], directories: [] };
        var creationPlan = { files: [], directories: [] };
        var completedMoves = [];
        if (!atomicFileMover(options) && await requiresFileMove(source, destination, Boolean(skipConflicts))) {
            throw mergeProgressError(operationError(
                'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE',
                'Il browser non offre una finalizzazione atomica senza sovrascrittura per questo merge.'
            ), completedMoves, {
                operationId: options && options.operationId,
                sourcePath: options && options.sourcePath,
                destinationPath: options && options.destinationPath
            });
        }
        if (!exclusiveDirectoryCreator(options)
                && await requiresDirectoryCreation(source, destination, Boolean(skipConflicts))) {
            throw mergeProgressError(operationError(
                'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE',
                'Il merge richiede una creazione esclusiva di directory non disponibile.'
            ), completedMoves, {
                operationId: options && options.operationId,
                sourcePath: options && options.sourcePath,
                destinationPath: options && options.destinationPath
            });
        }
        try {
            await copyDirectoryForMerge(
                source,
                destination,
                Boolean(skipConflicts),
                removalPlan,
                creationPlan,
                [],
                completedMoves,
                options
            );
        } catch (error) {
            var rollbackSucceeded = await rollbackCreatedEntries(creationPlan, options);
            if (!rollbackSucceeded) error.rollbackIncomplete = true;
            throw mergeProgressError(error, completedMoves, {
                sourceDirectoryEmpty: !(await hasEntries(source)),
                rollback: {
                    attempted: true,
                    succeeded: rollbackSucceeded,
                    status: creationPlan.directories.some(function (entry) { return !entry.ownershipToken; })
                        ? 'not-attempted-unproven-ownership'
                        : (rollbackSucceeded ? 'completed' : 'not-attempted-unproven-ownership'),
                    ownedArtifacts: creationPlan.directories.map(function (entry) {
                        return { name: entry.name, ownershipTokenPresent: Boolean(entry.ownershipToken) };
                    })
                }
            });
        }
        try {
            await applyMergeRemovals(removalPlan);
        } catch (removalError) {
            if (!removalError.code) removalError.code = 'MERGE_SOURCE_REMOVAL_FAILED';
            throw mergeProgressError(removalError, completedMoves, {
                sourceDirectoryEmpty: !(await hasEntries(source))
            });
        }
        return {
            createdFiles: completedMoves.length,
            createdDirectories: creationPlan.directories.length,
            sourceEmpty: !(await hasEntries(source)),
            completedMoves: completedMoves.map(function (item) {
                return { source: item.source.slice(), destination: item.destination.slice() };
            })
        };
    }

    async function getDirectoryAt(root, segments) {
        var current = root;
        for (var index = 0; index < segments.length; index += 1) {
            current = await current.getDirectoryHandle(segments[index], { create: false });
        }
        return current;
    }

    async function existingDirectoryAt(root, segments) {
        try {
            return await getDirectoryAt(root, segments);
        } catch (error) {
            if (error && error.name === 'NotFoundError') return null;
            throw error;
        }
    }

    /** Create only missing path segments and return the ones created now. */
    async function ensureDirectoryPath(root, segments, options) {
        var creator = exclusiveDirectoryCreator(options);
        var verifier = ownershipVerifier(options);
        var current = root;
        var currentPath = [];
        var created = [];
        var firstMissing = -1;
        for (var index = 0; index < segments.length; index += 1) {
            var name = segments[index];
            currentPath.push(name);
            try {
                current = await current.getDirectoryHandle(name, { create: false });
            } catch (error) {
                if (!error || error.name !== 'NotFoundError') throw error;
                firstMissing = index;
                break;
            }
        }
        if (firstMissing < 0) return { handle: current, created: created };
        if (!creator || !verifier) {
            throw operationError(
                'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE',
                'La creazione richiede una capability esclusiva con verifica di ownership.',
                null,
                { operationId: options && options.operationId, destinationPath: segments, remaining: [segments] }
            );
        }
        var creationPlan = { files: [], directories: [] };
        currentPath = segments.slice(0, firstMissing);
        for (var missingIndex = firstMissing; missingIndex < segments.length; missingIndex += 1) {
            var missingName = segments[missingIndex];
            currentPath.push(missingName);
            try {
                current = await createOwnedDirectory(current, missingName, options, creationPlan);
                created.push(currentPath.slice());
            } catch (createError) {
                throw operationError(
                    createError.code || 'ALIGNMENT_EXCLUSIVE_CREATE_FAILED',
                    createError.message || 'Creazione esclusiva non riuscita.',
                    createError,
                    {
                        operationId: options && options.operationId,
                        destinationPath: segments,
                        rollback: {
                            attempted: false,
                            succeeded: false,
                            status: 'not-attempted-unproven-ownership',
                            ownedArtifacts: creationPlan.directories.map(function (entry) {
                                return { name: entry.name, ownershipTokenPresent: Boolean(entry.ownershipToken) };
                            })
                        },
                        remaining: [segments.slice(missingIndex)]
                    }
                );
            }
        }
        return { handle: current, created: created };
    }

    /** Move when supported, otherwise merge safely into the expected path. */
    async function mergePath(root, actualSegments, expectedSegments, skipConflicts, options) {
        var sourceParent = await getDirectoryAt(root, actualSegments.slice(0, -1));
        var sourceName = actualSegments[actualSegments.length - 1];
        var source = await sourceParent.getDirectoryHandle(sourceName, { create: false });
        var destinationParent;
        try {
            destinationParent = await getDirectoryAt(root, expectedSegments.slice(0, -1));
        } catch (parentError) {
            if (!parentError || parentError.name !== 'NotFoundError') throw parentError;
            throw mergeProgressError(operationError(
                'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE',
                'Il piano richiede directory intermedie che non possono essere create in modo atomico.'
            ), [], {
                operationId: options && options.operationId,
                sourcePath: actualSegments,
                destinationPath: expectedSegments,
                sourceDirectoryEmpty: !(await hasEntries(source)),
                remaining: [expectedSegments]
            });
        }
        var destinationName = expectedSegments[expectedSegments.length - 1];
        var destination = await existingDirectoryAt(destinationParent, [destinationName]);
        var sameEntry = false;
        if (destination) {
            if (typeof source.isSameEntry !== 'function') {
                throw operationError(
                    'MERGE_IDENTITY_UNVERIFIABLE',
                    'Il browser non può verificare in sicurezza se due cartelle coincidono.'
                );
            }
            sameEntry = await source.isSameEntry(destination);
        }
        var moveDirectoryWithoutReplace = atomicDirectoryMover(options);
        if (!destination && moveDirectoryWithoutReplace) {
            try {
                await moveDirectoryWithoutReplace(source, destinationParent, destinationName);
                return {
                    method: 'move',
                    destinationCreated: true,
                    sourceRemoved: true
                };
            } catch (moveError) {
                var appearedDestination = await existingDirectoryAt(destinationParent, [destinationName]);
                var atomicError = appearedDestination
                    ? operationError(
                        'MERGE_DESTINATION_APPEARED',
                        'La destinazione è apparsa durante la finalizzazione atomica del merge.',
                        moveError
                    )
                    : moveError;
                throw mergeProgressError(atomicError, [], {
                    operationId: options && options.operationId,
                    sourcePath: actualSegments,
                    sourceDirectoryEmpty: !(await hasEntries(source)),
                    destinationPath: expectedSegments
                });
            }
        }
        if (sameEntry) {
            throw mergeProgressError(operationError(
                'MERGE_CASE_ONLY_UNSUPPORTED',
                'Il browser non supporta una rinomina sicura per sole differenze di maiuscole o spazi.'
            ), [], {
                sourceDirectoryEmpty: !(await hasEntries(source)),
                destinationPath: expectedSegments
            });
        }
        if (destination) {
            var conflicts = await collectMergeConflicts(source, destination, actualSegments, []);
            if (conflicts.length && !skipConflicts) {
                throw mergeProgressError(operationError(
                    'MERGE_DESTINATION_EXISTS',
                    'La destinazione contiene voci in conflitto.'
                ), [], {
                    operationId: options && options.operationId,
                    sourcePath: actualSegments,
                    destinationPath: expectedSegments,
                    sourceDirectoryEmpty: !(await hasEntries(source)),
                    remaining: conflicts
                });
            }
        }
        if (!destination && (!exclusiveDirectoryCreator(options) || !ownershipVerifier(options))) {
            throw mergeProgressError(operationError(
                'ALIGNMENT_ATOMIC_CAPABILITY_UNAVAILABLE',
                'Il piano richiede creazione esclusiva e verifica di ownership.'
            ), [], {
                operationId: options && options.operationId,
                sourcePath: actualSegments,
                sourceDirectoryEmpty: false,
                destinationPath: expectedSegments,
                remaining: [expectedSegments]
            });
        }
        var destinationCreated = !destination;
        var creationPlan = { files: [], directories: [] };
        if (!destination) {
            try {
                destination = await createOwnedDirectory(destinationParent, destinationName, options, creationPlan);
            } catch (createError) {
                var destinationAfterCreate = await existingDirectoryAt(destinationParent, [destinationName]);
                var createConflict = destinationAfterCreate && createError.code !== 'ALIGNMENT_OWNERSHIP_TOKEN_UNAVAILABLE';
                throw mergeProgressError(operationError(
                    createConflict ? 'MERGE_DESTINATION_APPEARED' : (createError.code || 'MERGE_CREATE_FAILED'),
                    createConflict ? 'La destinazione è apparsa durante la creazione esclusiva.' : createError.message,
                    createError
                ), [], {
                    operationId: options && options.operationId,
                    sourcePath: actualSegments,
                    destinationPath: expectedSegments,
                    sourceDirectoryEmpty: !(await hasEntries(source)),
                    rollback: {
                        attempted: false,
                        succeeded: false,
                        status: 'not-attempted-unproven-ownership',
                        ownedArtifacts: creationPlan.directories.map(function (entry) {
                            return { name: entry.name, ownershipTokenPresent: Boolean(entry.ownershipToken) };
                        })
                    },
                    remaining: [expectedSegments]
                });
            }
        }
        var mergeReport;
        try {
            mergeReport = await mergeDirectory(source, destination, skipConflicts, options);
        } catch (error) {
            var rollbackAttempted = false;
            var rollbackSucceeded = false;
            var owned = creationPlan.directories[0];
            if (destinationCreated && owned && owned.ownershipToken && ownershipVerifier(options)
                    && await ownershipVerifier(options)(destinationParent, destinationName, owned.ownershipToken)
                    && !(await hasEntries(destination))) {
                rollbackAttempted = true;
                try {
                    await destinationParent.removeEntry(destinationName);
                    rollbackSucceeded = true;
                } catch (cleanupError) {
                    if (!cleanupError || cleanupError.name !== 'NotFoundError') error.rollbackIncomplete = true;
                    else rollbackSucceeded = true;
                }
            }
            throw mergeProgressError(error, error.completedMoves || [], {
                operationId: options && options.operationId,
                sourcePath: actualSegments,
                sourceDirectoryEmpty: !(await hasEntries(source)),
                destinationPath: expectedSegments,
                rollback: {
                    attempted: rollbackAttempted,
                    succeeded: rollbackSucceeded,
                    status: rollbackAttempted ? (rollbackSucceeded ? 'completed' : 'incomplete') : 'not-attempted-unproven-ownership',
                    ownedArtifacts: creationPlan.directories.map(function (entry) {
                        return { name: entry.name, ownershipTokenPresent: Boolean(entry.ownershipToken) };
                    })
                },
                remaining: [expectedSegments]
            });
        }
        var sourceEmpty = !(await hasEntries(source));
        if (sourceEmpty) {
            try {
                await sourceParent.removeEntry(sourceName);
            } catch (removeSourceError) {
                if (!removeSourceError.code) removeSourceError.code = 'MERGE_SOURCE_DIRECTORY_REMOVAL_FAILED';
                throw mergeProgressError(removeSourceError, mergeReport.completedMoves || [], {
                    operationId: options && options.operationId,
                    sourcePath: actualSegments,
                    sourceDirectoryEmpty: true,
                    destinationPath: expectedSegments,
                    remaining: [actualSegments]
                });
            }
        }
        return {
            method: 'merge',
            destinationCreated: destinationCreated,
            sourceRemoved: sourceEmpty,
            merge: mergeReport
        };
    }

    /**
     * Remove only explicitly listed directories that were already empty when
     * the operation started. A non-empty parent must never become eligible
     * merely because one of its empty children was removed in the same pass.
     */
    async function removeEmptyDirectories(root, paths) {
        var unique = Object.create(null);
        (paths || []).forEach(function (segments) {
            if (Array.isArray(segments) && segments.length) unique[segments.join('\u0000')] = segments;
        });
        var ordered = Object.keys(unique).map(function (key) { return unique[key]; });
        var initiallyEmpty = [];

        for (var snapshotIndex = 0; snapshotIndex < ordered.length; snapshotIndex += 1) {
            var snapshotPath = ordered[snapshotIndex];
            try {
                var snapshotDirectory = await getDirectoryAt(root, snapshotPath);
                if (!(await hasEntries(snapshotDirectory))) initiallyEmpty.push(snapshotPath);
            } catch (error) {
                if (!error || error.name !== 'NotFoundError') throw error;
            }
        }

        initiallyEmpty.sort(function (left, right) { return right.length - left.length; });

        var removed = 0;
        for (var index = 0; index < initiallyEmpty.length; index += 1) {
            var path = initiallyEmpty[index];
            try {
                var parent = await getDirectoryAt(root, path.slice(0, -1));
                var directory = await parent.getDirectoryHandle(path[path.length - 1], { create: false });
                if (!(await hasEntries(directory))) {
                    await parent.removeEntry(path[path.length - 1]);
                    removed += 1;
                }
            } catch (error) {
                if (!error || error.name !== 'NotFoundError') throw error;
            }
        }
        return removed;
    }

    /**
     * Same conservative deletion policy as removeEmptyDirectories, but with a
     * per-directory outcome suitable for an audit trail. Parents that were
     * non-empty at the start stay protected even if an empty child is removed.
     */
    async function removeEmptyDirectoriesDetailed(root, paths) {
        var unique = Object.create(null);
        (paths || []).forEach(function (segments) {
            if (Array.isArray(segments) && segments.length) {
                unique[segments.join('\u0000')] = segments.slice();
            }
        });
        var ordered = Object.keys(unique).map(function (key) { return unique[key]; });
        var initiallyEmpty = [];
        var report = { removed: [], skipped: [], failed: [] };

        for (var snapshotIndex = 0; snapshotIndex < ordered.length; snapshotIndex += 1) {
            var snapshotPath = ordered[snapshotIndex];
            try {
                var snapshotDirectory = await getDirectoryAt(root, snapshotPath);
                var snapshotContents = await directoryContents(snapshotDirectory);
                if (snapshotContents.files || snapshotContents.directories) {
                    report.skipped.push({
                        path: snapshotPath.slice(),
                        reason: 'not-empty',
                        files: snapshotContents.files,
                        directories: snapshotContents.directories
                    });
                } else {
                    initiallyEmpty.push(snapshotPath);
                }
            } catch (error) {
                if (error && error.name === 'NotFoundError') {
                    report.skipped.push({ path: snapshotPath.slice(), reason: 'not-found' });
                } else {
                    report.failed.push({ path: snapshotPath.slice(), error: error });
                }
            }
        }

        initiallyEmpty.sort(function (left, right) { return right.length - left.length; });
        for (var index = 0; index < initiallyEmpty.length; index += 1) {
            var path = initiallyEmpty[index];
            try {
                var parent = await getDirectoryAt(root, path.slice(0, -1));
                var directory = await parent.getDirectoryHandle(path[path.length - 1], { create: false });
                var currentContents = await directoryContents(directory);
                if (currentContents.files || currentContents.directories) {
                    report.skipped.push({
                        path: path.slice(),
                        reason: 'changed-not-empty',
                        files: currentContents.files,
                        directories: currentContents.directories
                    });
                    continue;
                }
                await parent.removeEntry(path[path.length - 1]);
                report.removed.push(path.slice());
            } catch (error) {
                if (error && error.name === 'NotFoundError') {
                    report.skipped.push({ path: path.slice(), reason: 'not-found' });
                } else {
                    report.failed.push({ path: path.slice(), error: error });
                }
            }
        }
        return report;
    }

    return {
        collectMergeConflicts: collectMergeConflicts,
        directoryContents: directoryContents,
        ensureDirectoryPath: ensureDirectoryPath,
        hasEntries: hasEntries,
        mergeDirectory: mergeDirectory,
        mergePath: mergePath,
        moveDirectoryAtomically: moveDirectoryAtomically,
        removeEmptyDirectories: removeEmptyDirectories,
        removeEmptyDirectoriesDetailed: removeEmptyDirectoriesDetailed
    };
}));
