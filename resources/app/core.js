(function (root, factory) {
    'use strict';

    var api = factory();

    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }

    if (root) {
        root.FolderAnalyzerCore = api;
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var DOCUMENTATION_LITERAL = "C0xxx - Documentazione D'impianto";
    var DOCUMENTATION_DESCRIPTION = "Documentazione D'impianto";
    var NETWORK_TEMPLATE = 'C0xxx-00 Rete';
    var MACHINE_PROTOTYPE = '_C0xxx-xx Master Directory Macchina';
    // Role of a leftover machine prototype found inside a job (and of its whole subtree).
    var OBSOLETE_MASTER_ROLE = 'obsolete-master';
    var MACHINE_DOCUMENTATION_FOLDER = '100. Documentazione';
    var PLC_FOLDER = '10. Plc';
    var SCHEMA_FOLDER = '50. Schema';
    var DISPLAY_FOLDER = '40. Display';
    var SCHEMA_EXTENSIONS = ['.pdf', '.sch', '.sh'];
    var LEGACY_MACHINE_DOCUMENTATION_NUMBERS = {
        '110': '10',
        '120': '20',
        '130': '30',
        '140': '40',
        '150': '50',
        '160': '60'
    };

    function isObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function own(object, key) {
        return Object.prototype.hasOwnProperty.call(object, key);
    }

    function childMap(treeOrNode) {
        if (!isObject(treeOrNode)) return {};
        if (own(treeOrNode, 'children')
                && own(treeOrNode, 'containedFiles')
                && isObject(treeOrNode.children)
                && Array.isArray(treeOrNode.containedFiles)) {
            return treeOrNode.children;
        }
        return treeOrNode;
    }

    function childNames(treeOrNode) {
        return Object.keys(childMap(treeOrNode));
    }

    function collapseWhitespace(value) {
        return String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
    }

    /** The administrative root description is always normalized to uppercase. */
    function uppercaseRootDescription(value) {
        // Folder names must be identical on every client, irrespective of the
        // browser or Windows display locale.
        return collapseWhitespace(value).toUpperCase();
    }

    /**
     * Return the comparison key used for folder names.
     * Filesystem-significant punctuation is intentionally preserved.
     */
    function normalizeFolderName(name) {
        var value = String(name == null ? '' : name);
        if (typeof value.normalize === 'function') value = value.normalize('NFC');
        return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    }

    /**
     * Return the semantic label after a leading numeric folder index.
     * Matching by label is used only when the label is non-empty and unique
     * among siblings, so legacy numbering can be reported as a safe rename.
     */
    function parseNumberedFolderName(name) {
        var value = String(name == null ? '' : name);
        if (typeof value.normalize === 'function') value = value.normalize('NFC');
        var match = value.trim().match(/^(\d+)\.\s*(\S(?:.*\S)?)\s*$/);
        return match ? {
            number: match[1],
            label: normalizeFolderName(match[2])
        } : null;
    }

    /** True only for C followed by exactly four digits (case-insensitive). */
    function validateJobCode(code) {
        return typeof code === 'string' && /^(?:C\d{4}|\d{5})$/i.test(code);
    }

    /**
     * Validate a directory name before it is sent to the Windows filesystem.
     * `disallowPeriods` is reserved for business naming rules such as the
     * customer/root name; template folders like `10. Plc` still allow dots.
     */
    function validateFolderName(name, options) {
        options = options || {};
        var label = options.label || 'Il nome della cartella';
        var trimmed = String(name == null ? '' : name).trim();

        if (!trimmed) return label + ' non può essere vuoto.';
        if (trimmed.length > 255) return label + ' non può superare 255 caratteri.';
        if (options.disallowPeriods && trimmed.indexOf('.') !== -1) {
            return label + ' non può contenere punti.';
        }
        if (/[<>:"/\\|?*\u0000-\u001F]/.test(trimmed)) {
            return label + ' contiene caratteri non validi per Windows.';
        }
        if (/[. ]$/.test(trimmed)) {
            return label + ' non può terminare con un punto o uno spazio.';
        }

        var base = trimmed.split('.')[0].trim().toUpperCase();
        if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(base)) {
            return label + ' usa un nome riservato da Windows.';
        }
        return '';
    }

    /**
     * Extract a standalone Cdddd token from a folder name.
     * Longer numeric/alphanumeric identifiers are deliberately rejected.
     */
    function extractJobCode(folderName) {
        if (typeof folderName !== 'string') return null;
        var match = folderName.match(/(?:^|[^A-Za-z0-9])(C\d{4}|\d{5})(?![A-Za-z0-9])/i);
        return match ? match[1].toUpperCase() : null;
    }

    /**
     * Parse a job root only when Cdddd is the leading token. This deliberately
     * rejects containers such as "Backup C0059" and all Cdddd-dd subjobs.
     */
    function parseJobRootName(folderName) {
        if (typeof folderName !== 'string') return null;
        var text = folderName;
        if (typeof text.normalize === 'function') text = text.normalize('NFC');
        var trimmed = text.trim();
        if (/^(?:C\d{4}|\d{5})-\d{2}/i.test(trimmed)) return null;

        var exact = /^(C\d{4}|\d{5})$/i.exec(trimmed);
        if (exact) {
            var exactCanonical = exact[1].toUpperCase();
            return {
                code: exactCanonical,
                description: '',
                canonicalName: exactCanonical,
                isCanonical: folderName === exactCanonical
            };
        }

        var named = /^(C\d{4}|\d{5})(?:\s*-\s*|\s+)(\S.*)$/i.exec(trimmed);
        if (!named) return null;
        var description = collapseWhitespace(named[2]);
        var legacyCanonical = named[1].toUpperCase() + ' - ' + uppercaseRootDescription(description);
        return {
            code: named[1].toUpperCase(),
            description: description,
            canonicalName: legacyCanonical,
            isCanonical: folderName === legacyCanonical
        };
    }

    function canonicalJobRootName(folderName) {
        var parsed = parseJobRootName(folderName);
        return parsed ? parsed.canonicalName : null;
    }

    /**
     * True for the job-root children that look like managed branches (Cdddd...,
     * _C0xxx...). No longer used by compareJob, which now reports every other
     * top-level folder as extra (see isAnalyzerServiceFolder); kept for the
     * legacy browser scanner in app.js.
     */
    function isManagedTopLevelFolder(name) {
        var value = String(name == null ? '' : name);
        return /^c/i.test(value) || /^_c0xxx/i.test(value);
    }

    /**
     * Folders the app itself creates in a job root and must never report as
     * anomalies: "_Da eliminare" (holding folder of the "trash" manual action,
     * ipc-controller.js) and dot-folders such as ".folder-analyzer-recovery"
     * (recovery receipts, recovery-store.js).
     */
    var SERVICE_FOLDER_NAMES = ['_da eliminare'];
    function isAnalyzerServiceFolder(name) {
        var value = String(name == null ? '' : name);
        return value.charAt(0) === '.' || SERVICE_FOLDER_NAMES.indexOf(normalizeFolderName(value)) !== -1;
    }

    /**
     * Parse a subjob folder. The description is optional and unconstrained.
     * Whitespace/case variations remain parseable so they can be reported as
     * rename suggestions rather than as a missing+extra pair.
     */
    function parseSubjobName(folderName) {
        if (typeof folderName !== 'string') return null;
        var trimmed = folderName.trim();
        if (typeof trimmed.normalize === 'function') trimmed = trimmed.normalize('NFC');
        var match = trimmed.match(/^(C\d{4}|\d{5})-(\d{2})(?:\s+(.*))?$/i);
        var fuzzy = false;
        if (!match) {
            // Fallback only: the same code+number shape but missing the separating hyphen
            // (e.g. "C018701 Pastorizzatore Sughi" instead of "C0187-01 Pastorizzatore
            // Sughi"). Without this, such a folder matches nothing at all and is treated as
            // a generic unexpected ("extra") folder -- never compared against the machine
            // prototype, so missing children inside it go completely unreported. This is
            // purely additive: it only catches names the strict pattern above already
            // rejected, so every previously-matching name (and its 'isCanonical'/'fuzzy'
            // absence) is completely unaffected.
            match = trimmed.match(/^(C\d{4}|\d{5})(\d{2})(?:\s+(.*))?$/i);
            fuzzy = !!match;
        }
        if (!match) return null;

        var code = match[1].toUpperCase();
        var number = match[2];
        var description = collapseWhitespace(match[3] || '');
        var canonicalName = code + '-' + number + (description ? ' ' + description : '');

        return {
            code: code,
            number: number,
            description: description,
            canonicalName: canonicalName,
            isCanonical: folderName === canonicalName,
            // True only for a name recognized via the no-hyphen fallback above. compareJob
            // uses this to route the branch's own naming fix through manual confirmation
            // instead of the automatic rename-on-Allinea path that an already-hyphenated
            // (merely mis-cased/mis-spaced) subjob name still gets -- see the 'fuzzy ?
            // "subjob-manual-rename" : "subjob"' branch below.
            fuzzy: fuzzy
        };
    }

    function findChildByNormalizedName(treeOrNode, expectedName) {
        var map = childMap(treeOrNode);
        var expected = normalizeFolderName(expectedName);
        var names = childNames(treeOrNode).filter(function (name) {
            return normalizeFolderName(name) === expected;
        });
        if (names.length !== 1) return null;
        return { name: names[0], node: map[names[0]] };
    }

    function hasIsoDateToken(filename) {
        return /(?:^|[^0-9])\d{4}-\d{2}-\d{2}(?!\d)/.test(String(filename == null ? '' : filename));
    }

    /**
     * PLC (TIA Portal) project file naming, modelled on the template sample
     * "C0xxxxx-xxxxx PLC+HMI 2023-02-10 Cognome.zap16":
     *   C0 + 5 digits (starting with this job's code, e.g. C0284 -> C028401),
     *   "-" + 5 digits, " PLC+HMI ", a real date YYYY-MM-DD, " " + surname
     *   (first letter uppercase, then lowercase letters), optional extension.
     * Everything else must be identical to the sample (spaces, "PLC+HMI" case).
     */
    // " PLC " alone (instead of " PLC+HMI ") is also valid: the HMI project is then a separate
    // file in 40. Display with the same name and "HMI" in place of "PLC" (see hmiCompanionBase).
    var PLC_FILENAME_PATTERN = /^(C0\d{5}|\d{7})-\d{5} (PLC\+HMI|PLC) (\d{4})-(\d{2})-(\d{2}) \p{Lu}\p{Ll}+(?:\.[^.\s]+)?$/u;

    function isValidPlcFilename(filename, code) {
        var match = PLC_FILENAME_PATTERN.exec(String(filename == null ? '' : filename));
        if (!match) return false;
        if (code && match[1].indexOf(String(code).toUpperCase()) !== 0) return false;
        var year = Number(match[3]), month = Number(match[4]), day = Number(match[5]);
        var date = new Date(Date.UTC(year, month - 1, day));
        return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
    }

    function stripExtension(filename) {
        var value = String(filename == null ? '' : filename);
        var dot = value.lastIndexOf('.');
        return dot > 0 ? value.slice(0, dot) : value;
    }

    /**
     * For a valid PLC-only file ("C012101-16180 PLC 2023-09-25 Feccia.zip") the name, without
     * extension, the HMI file in 40. Display must have: "C012101-16180 HMI 2023-09-25 Feccia".
     * null for "PLC+HMI" files (one project holds both) or files that are not valid.
     */
    function hmiCompanionBase(filename, code) {
        if (!isValidPlcFilename(filename, code)) return null;
        var match = PLC_FILENAME_PATTERN.exec(String(filename));
        if (match[2] !== 'PLC') return null;
        return stripExtension(filename).replace(' PLC ', ' HMI ');
    }

    /**
     * Template sample files (e.g. "C0xxxx-xxxxx PLC+HMI 2023-02-10 Cognome.zap16" in 10. Plc):
     * they show how a real file must be named and are always present, so they are neither
     * flagged nor counted. Recognised by the placeholder job code ("C0xxx", "C0xxxx", ...).
     */
    function isTemplateSampleFile(filename) {
        return /^C\d*x{2,}/i.test(String(filename == null ? '' : filename));
    }

    function isValidSchemaFilename(filename) {
        var lower = String(filename == null ? '' : filename).toLowerCase();
        return SCHEMA_EXTENSIONS.some(function (extension) {
            return lower.endsWith(extension);
        });
    }

    function padTwo(value) {
        return value < 10 ? '0' + value : String(value);
    }

    function isoDateToday() {
        var now = new Date();
        return now.getFullYear() + '-' + padTwo(now.getMonth() + 1) + '-' + padTwo(now.getDate());
    }

    /**
     * Best-effort, editable rename suggestion for a PLC file that fails isValidPlcFilename:
     * prefixes the job code when it's missing and appends today's date when no ISO date token
     * is present, leaving the rest of the original filename (and its extension) untouched.
     * This is only ever offered in the UI as a starting point the user can edit -- never
     * applied automatically -- since the app has no way to know the file's real/intended
     * date. Returns null (no suggestion) if the constructed name still wouldn't satisfy the
     * rule, so the interface falls back to an empty field rather than a misleading one.
     */
    function suggestPlcFilename(filename, code) {
        var value = String(filename == null ? '' : filename);
        var dot = value.lastIndexOf('.');
        var base = dot > 0 ? value.slice(0, dot) : value;
        var extension = dot > 0 ? value.slice(dot) : '';
        var normalizedCode = String(code || '').toUpperCase();
        var hasCodePrefix = base.toUpperCase().indexOf(normalizedCode) === 0;
        var newBase = hasCodePrefix ? base : collapseWhitespace(normalizedCode + ' ' + base);
        if (!hasIsoDateToken(newBase)) {
            newBase = collapseWhitespace(newBase + ' ' + isoDateToday());
        }
        var suggested = newBase + extension;
        return isValidPlcFilename(suggested, code) ? suggested : null;
    }

    function makeContentWarning(branchName, folderName, actualFolderName, rule, detail, files) {
        var actualPath = [branchName, actualFolderName];
        var expectedPath = [branchName, folderName];
        return {
            type: 'content-validation',
            status: 'content-warning',
            role: 'content',
            name: actualFolderName,
            expectedName: folderName,
            actualName: actualFolderName,
            pathSegments: actualPath.slice(),
            expectedPathSegments: expectedPath,
            actualPathSegments: actualPath,
            fixPathSegments: actualPath.slice(),
            renameTo: null,
            contentRule: rule,
            detail: detail,
            // Every current file in this folder -- all of them fail the content rule when this
            // warning fires, see validateRequiredFiles -- paired with a best-effort, editable
            // rename suggestion (see suggestPlcFilename above). `suggested` is null when no
            // safe automatic suggestion exists: a schema-rule violation needs a real content
            // fix or a genuinely new extension, which the app can't derive, so guessing one
            // (e.g. appending ".pdf") would misrepresent the file rather than fix it.
            files: Array.isArray(files) ? files : []
        };
    }

    /**
     * Validate direct files only in real branches (Cdddd-00 and Cdddd-dd).
     * The `_C0xxx...` machine prototype remains a technical scaffold and is
     * deliberately excluded from these operational file requirements.
     */
    function validateRequiredFiles(targetTree, code) {
        var warnings = [];
        var targetMap = childMap(targetTree);

        childNames(targetTree).forEach(function (branchName) {
            var branch = parseSubjobName(branchName);
            if (!branch || branch.code !== code) return;

            var branchNode = targetMap[branchName];
            var plc = findChildByNormalizedName(branchNode, PLC_FOLDER);
            if (plc) {
                var allPlcFiles = Array.isArray(plc.node && plc.node.containedFiles)
                    ? plc.node.containedFiles : [];
                var plcFiles = allPlcFiles.filter(function (filename) { return !isTemplateSampleFile(filename); });
                // Only the template sample file(s) in the folder: nothing to flag or rename.
                var onlySample = allPlcFiles.length > 0 && plcFiles.length === 0;
                // Every real file must follow the naming rule: the warning lists each one
                // that does not (valid files next to it do not hide it).
                var badPlcFiles = plcFiles.filter(function (filename) { return !isValidPlcFilename(filename, code); });
                var plcRule = code + 'xx-xxxxx PLC+HMI (oppure PLC) AAAA-MM-GG Cognome (x = cifre, Cognome con l’iniziale maiuscola)';
                if (!onlySample && (plcFiles.length === 0 || badPlcFiles.length > 0)) {
                    warnings.push(makeContentWarning(
                        branchName,
                        PLC_FOLDER,
                        plc.name,
                        'plc-file',
                        plcFiles.length
                            ? badPlcFiles.length + (badPlcFiles.length === 1 ? ' file non rispetta' : ' file non rispettano') + ' la nomenclatura PLC: ' + plcRule + '.'
                            : 'La cartella 10. Plc non contiene file diretti. Serve almeno un file nominato ' + plcRule + '.',
                        badPlcFiles.map(function (filename) {
                            return { name: filename, suggested: null };
                        })
                    ));
                }

                // A PLC-only project needs its HMI project in 40. Display: same name with "HMI"
                // in place of "PLC", any extension. Missing ones are a warning on 40. Display
                // (accept/ignore it there); with no 40. Display at all, the folder is already
                // reported as missing.
                var display = findChildByNormalizedName(branchNode, DISPLAY_FOLDER);
                if (display) {
                    var displayBases = (Array.isArray(display.node && display.node.containedFiles) ? display.node.containedFiles : [])
                        .map(function (filename) { return stripExtension(filename).toLowerCase(); });
                    var missingHmi = plcFiles
                        .map(function (filename) { return hmiCompanionBase(filename, code); })
                        .filter(function (base) { return base && displayBases.indexOf(base.toLowerCase()) === -1; });
                    if (missingHmi.length) {
                        var listed = missingHmi.slice(0, 10).map(function (base) { return '“' + base + '”'; }).join(', ') +
                            (missingHmi.length > 10 ? ' e altri ' + (missingHmi.length - 10) : '');
                        warnings.push(makeContentWarning(
                            branchName,
                            DISPLAY_FOLDER,
                            display.name,
                            'hmi-file',
                            (missingHmi.length === 1 ? 'Manca il file HMI' : 'Mancano ' + missingHmi.length + ' file HMI') +
                                ' corrispondente al progetto solo PLC in 10. Plc: ' + listed + ' (qualsiasi estensione).',
                            []
                        ));
                    }
                }
            }

            var schema = findChildByNormalizedName(branchNode, SCHEMA_FOLDER);
            if (schema) {
                var schemaFiles = Array.isArray(schema.node && schema.node.containedFiles)
                    ? schema.node.containedFiles : [];
                if (!schemaFiles.some(isValidSchemaFilename)) {
                    warnings.push(makeContentWarning(
                        branchName,
                        SCHEMA_FOLDER,
                        schema.name,
                        'schema-file',
                        schemaFiles.length
                            ? 'Nessun file diretto valido in 50. Schema: serve almeno un PDF, SCH o SH.'
                            : 'La cartella 50. Schema non contiene file diretti. Serve almeno un PDF, SCH o SH.',
                        schemaFiles.map(function (filename) {
                            return { name: filename, suggested: null };
                        })
                    ));
                }
            }
        });

        return warnings;
    }

    /**
     * Parse the generic network placeholder used by the authoritative template.
     * This is intentionally narrower than parseSubjobName: only C0xxx-00 is
     * accepted, so unrelated folders cannot be paired by structural similarity.
     */
    function parseNetworkPlaceholderName(folderName) {
        if (typeof folderName !== 'string') return null;
        var trimmed = folderName.trim();
        if (typeof trimmed.normalize === 'function') trimmed = trimmed.normalize('NFC');
        var match = trimmed.match(/^C0xxx-00(?:\s+(.*))?$/i);
        if (!match) return null;

        var description = collapseWhitespace(match[1] || '');
        return {
            description: description
        };
    }

    /** Parse a legacy documentation root carrying the concrete job code. */
    function parseConcreteDocumentationName(folderName) {
        if (typeof folderName !== 'string') return null;
        var value = folderName;
        if (typeof value.normalize === 'function') value = value.normalize('NFC');
        var match = value.trim().match(/^(C\d{4}|\d{5})\s*-\s*(.+)$/i);
        if (!match || normalizeFolderName(match[2]) !== normalizeFolderName(DOCUMENTATION_DESCRIPTION)) {
            return null;
        }
        return { code: match[1].toUpperCase() };
    }

    function roleSnapshot(treeOrNode, rootName, rootPathSegments) {
        var names = childNames(treeOrNode);
        var map = childMap(treeOrNode);
        var documentation = null;
        var network = null;
        var prototype = null;

        names.forEach(function (name) {
            var normalized = normalizeFolderName(name);
            if (!documentation && normalized === normalizeFolderName(DOCUMENTATION_LITERAL)) {
                documentation = { name: name, node: map[name] };
            } else if (!network && normalized === normalizeFolderName(NETWORK_TEMPLATE)) {
                network = { name: name, node: map[name] };
            } else if (!prototype && normalized === normalizeFolderName(MACHINE_PROTOTYPE)) {
                prototype = { name: name, node: map[name] };
            }
        });

        var claimed = Object.create(null);
        [documentation, network, prototype].forEach(function (role) {
            if (role) claimed[role.name] = true;
        });

        return {
            root: treeOrNode,
            rootName: rootName,
            rootPathSegments: rootPathSegments.slice(),
            documentation: documentation,
            network: network,
            prototype: prototype,
            otherLiterals: names.filter(function (name) {
                return !claimed[name];
            }).map(function (name) {
                return { name: name, node: map[name] };
            }),
            score: (documentation ? 1 : 0) + (network ? 1 : 0) + (prototype ? 1 : 0)
        };
    }

    /**
     * Locate the template job root and classify its three structural roles.
     * Both a node ({children: ...}) and the scanner's bare child map are accepted.
     */
    function resolveTemplateRoles(templateTree) {
        var queue = [{ tree: templateTree, name: null, path: [], depth: 0 }];
        var visited = typeof WeakSet === 'function' ? new WeakSet() : null;
        var best = null;
        var completeMatches = [];

        while (queue.length) {
            var current = queue.shift();
            if (!isObject(current.tree)) continue;
            if (visited) {
                if (visited.has(current.tree)) continue;
                visited.add(current.tree);
            }

            var snapshot = roleSnapshot(current.tree, current.name, current.path);
            if (!best || snapshot.score > best.score) best = snapshot;
            if (snapshot.score === 3) {
                completeMatches.push(snapshot);
                if (completeMatches.length === 1) best = snapshot;
            }

            if (current.depth < 8) {
                var map = childMap(current.tree);
                childNames(current.tree).forEach(function (name) {
                    queue.push({
                        tree: map[name],
                        name: name,
                        path: current.path.concat(name),
                        depth: current.depth + 1
                    });
                });
            }
        }

        if (!best) best = roleSnapshot({}, null, []);

        var errors = [];
        if (completeMatches.length > 1) {
            errors.push('La selezione contiene piu template completi. Seleziona una sola cartella template.');
        }
        if (!best.documentation) errors.push('Manca la cartella letterale "' + DOCUMENTATION_LITERAL + '".');
        if (!best.network) errors.push('Manca il modello rete "' + NETWORK_TEMPLATE + '".');
        if (!best.prototype) errors.push('Manca il prototipo macchina "' + MACHINE_PROTOTYPE + '".');

        best.valid = errors.length === 0;
        best.errors = errors;
        delete best.score;
        return best;
    }

    function coreError(code, message) {
        var error = new Error(message);
        error.code = code;
        return error;
    }

    function makeEntry(status, expectedName, actualName, expectedPath, actualPath, role, fixPath) {
        var destinationPath = status === 'extra' ? actualPath : expectedPath;
        return {
            type: 'directory',
            status: status,
            role: role || 'literal',
            name: actualName == null ? expectedName : actualName,
            expectedName: expectedName == null ? null : expectedName,
            actualName: actualName == null ? null : actualName,
            pathSegments: destinationPath ? destinationPath.slice() : [],
            expectedPathSegments: expectedPath ? expectedPath.slice() : null,
            actualPathSegments: actualPath ? actualPath.slice() : null,
            fixPathSegments: fixPath
                ? fixPath.slice()
                : (actualPath ? actualPath.slice() : (expectedPath ? expectedPath.slice() : [])),
            renameTo: status === 'rename-suggested' ? expectedName : null
        };
    }

    function appendMissingTree(entries, name, node, expectedParentPath, fixParentPath, role) {
        var expectedPath = expectedParentPath.concat(name);
        var fixPath = fixParentPath.concat(name);
        entries.push(makeEntry('missing', name, null, expectedPath, null, role, fixPath));
        var map = childMap(node);
        childNames(node).forEach(function (childName) {
            appendMissingTree(entries, childName, map[childName], expectedPath, fixPath, role);
        });
    }

    function appendExtraTree(entries, name, node, actualParentPath, role) {
        var actualPath = actualParentPath.concat(name);
        var entry = makeEntry('extra', null, name, null, actualPath, role || 'extra');
        // The files sitting directly in this extra folder (not in its subfolders: each
        // subfolder gets its own extra entry with its own list). Shown in the interface
        // and used by the "move-files" manual action, which moves exactly these files
        // into a conforming folder of the same job (ipc-controller.js).
        entry.containedFiles = node && Array.isArray(node.containedFiles) ? node.containedFiles.slice() : [];
        entries.push(entry);
        var map = childMap(node);
        childNames(node).forEach(function (childName) {
            appendExtraTree(entries, childName, map[childName], actualPath, role || 'extra');
        });
    }

    function isMachineDocumentationContext(context) {
        if (!context || (context.role !== 'subjob' && context.role !== 'prototype')) return false;
        var parentPath = context.expectedParentPath || [];
        return parentPath.length > 0
            && normalizeFolderName(parentPath[parentPath.length - 1]) === normalizeFolderName(MACHINE_DOCUMENTATION_FOLDER);
    }

    function findNameCandidate(expectedName, targetNames, usedNames, context) {
        var index;
        for (index = 0; index < targetNames.length; index += 1) {
            if (!usedNames[targetNames[index]] && targetNames[index] === expectedName) return targetNames[index];
        }

        var normalizedExpected = normalizeFolderName(expectedName);
        for (index = 0; index < targetNames.length; index += 1) {
            if (!usedNames[targetNames[index]] && normalizeFolderName(targetNames[index]) === normalizedExpected) {
                return targetNames[index];
            }
        }

        if (isMachineDocumentationContext(context)) {
            var expectedNumbered = parseNumberedFolderName(expectedName);
            var legacyNumber = expectedNumbered
                && LEGACY_MACHINE_DOCUMENTATION_NUMBERS[expectedNumbered.number];
            var labelCandidates = legacyNumber ? targetNames.filter(function (targetName) {
                var actualNumbered = parseNumberedFolderName(targetName);
                return !usedNames[targetName]
                    && actualNumbered
                    && actualNumbered.number === legacyNumber
                    && actualNumbered.label === expectedNumbered.label;
            }) : [];
            if (labelCandidates.length === 1) {
                return labelCandidates[0];
            }
        }
        return null;
    }

    function compareDirectoryChildren(templateNode, targetNode, expectedParentPath, actualParentPath, entries, role) {
        var templateMap = childMap(templateNode);
        var targetMap = childMap(targetNode);
        var targetNames = childNames(targetNode);
        var used = Object.create(null);

        childNames(templateNode).forEach(function (expectedName) {
            var actualName = findNameCandidate(expectedName, targetNames, used, {
                role: role,
                expectedParentPath: expectedParentPath
            });
            if (actualName === null) {
                appendMissingTree(
                    entries,
                    expectedName,
                    templateMap[expectedName],
                    expectedParentPath,
                    actualParentPath,
                    role
                );
                return;
            }

            used[actualName] = true;
            var expectedPath = expectedParentPath.concat(expectedName);
            var actualPath = actualParentPath.concat(actualName);
            var status = actualName === expectedName ? 'match' : 'rename-suggested';
            entries.push(makeEntry(status, expectedName, actualName, expectedPath, actualPath, role));
            compareDirectoryChildren(
                templateMap[expectedName],
                targetMap[actualName],
                expectedPath,
                actualPath,
                entries,
                role
            );
        });

        targetNames.forEach(function (actualName) {
            if (!used[actualName]) appendExtraTree(entries, actualName, targetMap[actualName], actualParentPath, 'extra');
        });
    }

    function compareRootBranch(entries, templateRole, expectedName, targetMap, targetNames, used, role, candidateName) {
        var actualName = candidateName == null ? findNameCandidate(expectedName, targetNames, used) : candidateName;
        if (actualName === null) {
            appendMissingTree(entries, expectedName, templateRole.node, [], [], role);
            return;
        }

        used[actualName] = true;
        var expectedPath = [expectedName];
        var actualPath = [actualName];
        var status = actualName === expectedName ? 'match' : 'rename-suggested';
        entries.push(makeEntry(status, expectedName, actualName, expectedPath, actualPath, role));
        compareDirectoryChildren(
            templateRole.node,
            targetMap[actualName],
            expectedPath,
            actualPath,
            entries,
            role
        );
    }

    /** Count flat comparison entries and derive a strict conformance score. */
    function calculateMetrics(entriesOrResult) {
        var entries = Array.isArray(entriesOrResult)
            ? entriesOrResult
            : (entriesOrResult && Array.isArray(entriesOrResult.entries) ? entriesOrResult.entries : []);
        var metrics = {
            match: 0,
            missing: 0,
            extra: 0,
            renameSuggested: 0,
            contentWarnings: 0,
            obsolete: 0,
            total: 0,
            score: 100,
            compliant: true
        };

        entries.forEach(function (entry) {
            // A leftover "_C0xxx-xx Master Directory Macchina" (role 'obsolete-master') is shown
            // as "presente e non necessaria - da togliere" but never counts for conformità.
            if (entry.role === OBSOLETE_MASTER_ROLE) {
                if (entry.status === 'extra' && Array.isArray(entry.actualPathSegments) && entry.actualPathSegments.length === 1) metrics.obsolete += 1;
                return;
            }
            metrics.total += 1;
            if (entry.status === 'match') metrics.match += 1;
            else if (entry.status === 'missing') metrics.missing += 1;
            else if (entry.status === 'extra') metrics.extra += 1;
            else if (entry.status === 'rename-suggested') metrics.renameSuggested += 1;
            else if (entry.status === 'content-warning') metrics.contentWarnings += 1;
        });

        metrics.score = metrics.total
            ? Math.round((metrics.match / metrics.total) * 100)
            : 100;
        metrics.compliant = metrics.missing === 0
            && metrics.extra === 0
            && metrics.renameSuggested === 0
            && metrics.contentWarnings === 0;
        return metrics;
    }

    /**
     * Compare one job root with the template. All returned paths are relative
     * to the selected job root. The folder-fix operation must use
     * missing.fixPathSegments: unlike the canonical path, it retains the real
     * names of any already-matched parent directories awaiting a rename.
     */
    function compareJob(templateTree, targetTree, rootName) {
        var parsedRoot = parseJobRootName(rootName);
        if (!parsedRoot) {
            throw coreError('INVALID_JOB_ROOT', 'Il nome della commessa deve iniziare con C seguito da quattro cifre. Non selezionare una singola sottocommessa Cdddd-dd.');
        }
        var code = parsedRoot.code;

        var roles = resolveTemplateRoles(templateTree);
        if (!roles.valid) {
            throw coreError('INVALID_TEMPLATE', roles.errors.join(' '));
        }

        var targetMap = childMap(targetTree);
        // Every top-level folder takes part in the comparison: one that matches no
        // template branch and no Cdddd-dd subjob is reported as extra (with its
        // whole subtree) instead of being silently skipped -- e.g. a legacy
        // "10. Plc" / "20. Display" left directly in the job root. Extras are
        // never acted on automatically (authoritative-planner.js routes them to
        // manual review). Only the app's own service folders are left out.
        var targetNames = childNames(targetTree).filter(function (name) {
            return !isAnalyzerServiceFolder(name);
        });
        var used = Object.create(null);
        var entries = [];

        var canonicalRootName = parsedRoot.canonicalName;
        if (canonicalRootName && canonicalRootName !== rootName) {
            entries.push(makeEntry(
                'rename-suggested',
                canonicalRootName,
                rootName,
                [],
                [],
                'root'
            ));
            entries[entries.length - 1].renameTo = canonicalRootName;
        }

        // Documentation carries this job's real code ("C0284 - Documentazione
        // D'impianto"). The template keeps the literal C0xxx name; a job folder
        // still named with the literal C0xxx placeholder is paired with it as a
        // rename (to the concrete name), so its correct descendants are not
        // duplicated as missing and extra entries.
        var expectedDocumentationName = code + ' - ' + DOCUMENTATION_DESCRIPTION;
        var documentationCandidate = findNameCandidate(expectedDocumentationName, targetNames, used);
        if (documentationCandidate === null) {
            var concreteDocumentationCandidates = targetNames.filter(function (name) {
                var parsedDocumentation = parseConcreteDocumentationName(name);
                return !used[name] && parsedDocumentation && parsedDocumentation.code === code;
            });
            if (concreteDocumentationCandidates.length === 1) {
                documentationCandidate = concreteDocumentationCandidates[0];
            }
        }
        if (documentationCandidate === null) {
            documentationCandidate = findNameCandidate(roles.documentation.name, targetNames, used);
        }
        compareRootBranch(
            entries,
            roles.documentation,
            expectedDocumentationName,
            targetMap,
            targetNames,
            used,
            'documentation',
            documentationCandidate
        );

        var networkCandidate = null;
        var placeholderNetwork = null;
        var concreteNetworkCandidates = targetNames.filter(function (name) {
            if (used[name]) return false;
            var parsed = parseSubjobName(name);
            return parsed && parsed.code === code && parsed.number === '00';
        });
        if (concreteNetworkCandidates.length === 1) {
            networkCandidate = concreteNetworkCandidates[0];
        }

        // If there is no real-code 00 folder, accept exactly one generic
        // C0xxx-00 placeholder as the same network branch awaiting a rename.
        // Multiple concrete or placeholder candidates are deliberately left
        // unmatched: guessing would risk merging unrelated folders during
        // alignment.
        if (!networkCandidate && concreteNetworkCandidates.length === 0) {
            var placeholderCandidates = targetNames.filter(function (name) {
                return !used[name] && parseNetworkPlaceholderName(name);
            });
            if (placeholderCandidates.length === 1) {
                networkCandidate = placeholderCandidates[0];
                placeholderNetwork = parseNetworkPlaceholderName(networkCandidate);
            }
        }

        var parsedNetwork = networkCandidate && parseSubjobName(networkCandidate);
        var expectedNetworkName = parsedNetwork
            ? parsedNetwork.canonicalName
            : (placeholderNetwork
                ? code + '-00' + (placeholderNetwork.description ? ' ' + placeholderNetwork.description : '')
                : code + '-00 Rete');
        compareRootBranch(
            entries,
            roles.network,
            expectedNetworkName,
            targetMap,
            targetNames,
            used,
            'network',
            networkCandidate
        );

        // The machine prototype ("_C0xxx-xx Master Directory Macchina") lives
        // only in the template, as the model for the Cdddd-dd machine folders:
        // it must no longer exist inside a job. So it is never reported as
        // missing; a leftover copy in the job is reported, with its whole
        // subtree, as an extra with role 'obsolete-master' ("presente e non
        // necessaria - da togliere"), which calculateMetrics leaves out of the
        // conformità.
        targetNames.forEach(function (actualName) {
            if (used[actualName] || normalizeFolderName(actualName) !== normalizeFolderName(MACHINE_PROTOTYPE)) return;
            used[actualName] = true;
            appendExtraTree(entries, actualName, targetMap[actualName], [], OBSOLETE_MASTER_ROLE);
        });

        roles.otherLiterals.forEach(function (literal) {
            compareRootBranch(
                entries,
                literal,
                literal.name,
                targetMap,
                targetNames,
                used,
                'literal',
                null
            );
        });

        // Non-zero subjobs are optional instances of the machine prototype.
        // Their descriptions are intentionally free text.
        targetNames.forEach(function (actualName) {
            if (used[actualName]) return;
            var parsed = parseSubjobName(actualName);
            if (!parsed || parsed.code !== code || parsed.number === '00') return;

            used[actualName] = true;
            var expectedName = parsed.canonicalName;
            var expectedPath = [expectedName];
            var actualPath = [actualName];
            var status = actualName === expectedName ? 'match' : 'rename-suggested';
            // A fuzzy match (no separating hyphen, e.g. "C018701 ...") is always a rename --
            // 'fuzzy' true implies the actual name can never equal the canonical (hyphenated)
            // one. Tag only this branch's own root entry with 'subjob-manual-rename' so
            // authoritative-planner.js routes it to manual confirmation instead of an
            // automatic move on Allinea (this repository's live company-server alignment
            // already auto-renames ordinary, already-hyphenated subjob naming fixes, and that
            // behaviour is deliberately left untouched). Everything inside the branch keeps
            // the normal 'subjob' role, so missing/extra children are still detected and
            // (for missing ones) still created automatically, exactly as for any other
            // recognized machine folder.
            entries.push(makeEntry(status, expectedName, actualName, expectedPath, actualPath, parsed.fuzzy ? 'subjob-manual-rename' : 'subjob'));
            compareDirectoryChildren(
                roles.prototype.node,
                targetMap[actualName],
                expectedPath,
                actualPath,
                entries,
                'subjob'
            );
        });

        targetNames.forEach(function (actualName) {
            if (!used[actualName]) appendExtraTree(entries, actualName, targetMap[actualName], [], 'extra');
        });

        var contentWarnings = validateRequiredFiles(targetTree, code);
        entries.push.apply(entries, contentWarnings);

        var result = {
            code: code,
            rootName: rootName,
            entries: entries,
            matches: entries.filter(function (entry) { return entry.status === 'match'; }),
            missing: entries.filter(function (entry) { return entry.status === 'missing'; }),
            extras: entries.filter(function (entry) { return entry.status === 'extra'; }),
            renameSuggestions: entries.filter(function (entry) { return entry.status === 'rename-suggested'; }),
            contentWarnings: contentWarnings
        };
        result.metrics = calculateMetrics(entries);
        return result;
    }

    return {
        validateJobCode: validateJobCode,
        validateFolderName: validateFolderName,
        parseJobRootName: parseJobRootName,
        canonicalJobRootName: canonicalJobRootName,
        isManagedTopLevelFolder: isManagedTopLevelFolder,
        isAnalyzerServiceFolder: isAnalyzerServiceFolder,
        extractJobCode: extractJobCode,
        parseSubjobName: parseSubjobName,
        normalizeFolderName: normalizeFolderName,
        validateRequiredFiles: validateRequiredFiles,
        resolveTemplateRoles: resolveTemplateRoles,
        compareJob: compareJob,
        calculateMetrics: calculateMetrics,
        suggestPlcFilename: suggestPlcFilename,
        isValidPlcFilename: isValidPlcFilename,
        isTemplateSampleFile: isTemplateSampleFile,
        hmiCompanionBase: hmiCompanionBase,
        OBSOLETE_MASTER_ROLE: OBSOLETE_MASTER_ROLE,
        isValidSchemaFilename: isValidSchemaFilename
    };
}));
