# FolderAnalyzer — contesto per Claude Code

App desktop Electron (Windows) di FMT S.r.l. che confronta la struttura delle cartelle di una
commessa con un template e propone/applica correzioni. Interfaccia e messaggi in italiano.

## Struttura
- `resources/app/` = **codice sorgente** (l'exe lo carica a ogni avvio: niente build, basta
  chiudere e riaprire l'app per vedere le modifiche).
  - `desktop/main.js` processo principale; `desktop/preload.js` ponte IPC validato;
    `desktop/ipc-controller.js` handler IPC (manualAction, ignoreExtra, openFolder, align…);
    `desktop/scanner.js` scansione; `desktop/analysis-engine.js` analisi + filtro ignorati;
    `desktop/ignore-store.js` extra ignorati / avvisi accettati (JSON in userData);
    `desktop/authoritative-*.js` + `recovery-store.js` piano e esecuzione delle modifiche;
    `desktop-renderer.js` + `index.html` + `style.css` interfaccia; `core.js` logica di confronto.
  - `native/FolderAnalyzer.NativeHelper.exe` helper .NET (solo binario, sorgente non presente):
    esegue le richieste **in sequenza**, timeout 10 s, nessuna eliminazione ricorsiva.
- Runtime Electron (exe, dll, pak, locales) **non** versionato: vedi `.gitignore`.
  La distribuzione va fatta come zip su GitHub Releases.
- `_backup_modifiche/` copie dei file prima delle modifiche (ignorata da git).

## Regole di sicurezza da mantenere
- Path sempre relativi al root selezionato, risolti lato main con `path.win32`; mai path
  assoluti verso il renderer (`publicSafe`).
- Prima di modificare/eliminare: verifica identità NTFS (`queryIdentity`) uguale a quella
  dell'analisi, path dentro il root, niente symlink/junction.
- **Mai nomi temporanei** con estensioni strane (es. `.~rinomina`): sul server aziendale un
  filtro anti-ransomware ha bloccato l'accesso dell'utente. Le rinomine solo-maiuscole si fanno
  con un unico `fs.rename`.
- Gli errori lanciati in `ipcMain.handle` arrivano al renderer senza `.code`:
  `errorMessage()` lo ricava dal messaggio.

## Modifiche di dicembre 2026 (committate e pushate su `main`)
1. `scanner.js`: esclude il file "regole di nomenclatura" (`EXCLUDED_NAMES`, confronto senza
   maiuscole/estensione/separatori). Riconosce sia "Regole di Nomenclatura" sia "Regole
   Nomenclatura" (senza "di"): è un file standard e non deve mai generare avvisi.
2. Pulsante **Rinomina** sulle righe `rename-suggested` (azione `rename-entry`): nuovo nome
   ricavato lato server. Funziona anche sulla commessa selezionata in modalità `single`
   (rilascia la selezione con `registry.detach`, `fs.rename`, ri-registra e restituisce
   `newSelection`).
3. **Selezione multipla + "Elimina selezionati"** sugli extra (azione `delete`): eliminazione
   definitiva via `fs.rm` dopo i controlli. Rimosso il pulsante "Sposta in _Da eliminare"
   (l'azione `trash` lato server esiste ancora).
4. **Accetta avvisi**: casella sui `content-warning` + "Accetta selezionati"; salvati in
   ignore-store con `kind: 'content-warning'` (match esatto, non discendenti) e tolti dal
   calcolo della conformità. Ripristinabili dal pannello "Extra ignorati e avvisi accettati".
5. Riquadro di attesa modale (`#busy-overlay`, legato a `lock()`): "Operazione in corso…",
   "Calcolo della conformità…" (Avvia analisi) o "Ricalcolo…" (`run('analysis', null, true)`
   dopo un'operazione).
6. Riquadro conferma/esito generico `showActionConfirm` (`#action-confirm`).
7. Finestra aperta massimizzata (`main.js`, `win.maximize()`).
8. `.gitignore` riscritto e runtime Electron tolto dal tracking.
9. **Validazione nome nella rinomina file** (`rename-file`): il nuovo nome deve rispettare la
   regola della cartella, controllata sia nel renderer (feedback immediato) sia lato main in
   `ipc-controller.js` (fonte di verità, codice commessa ricavato da `job.displayName`).
   `10. Plc` → `Core.isValidPlcFilename` (inizia con il codice commessa + data `YYYY-MM-DD`),
   errore `INVALID_PLC_FILENAME`; `50. Schema` → `Core.isValidSchemaFilename`
   (`.pdf`/`.sch`/`.sh`), errore `INVALID_SCHEMA_FILENAME`.
10. **Ordine del piano** (`authoritative-planner.js`): tutte le `create-directory` vengono
    eseguite prima di rinomine/unioni (`creations.concat(moves)`). Le cartelle mancanti usano
    `fixPathSegments`, cioè il nome *attuale* dei genitori: prima rinominando il genitore
    (es. `C0xxx-00 Rete` → `C0187-00 Rete`) la creazione finiva sotto un nome non più esistente.
    Nota: una `15. Safety` accanto a `10. Plc` nelle commesse vecchie non è creata dall'app
    (l'analisi la segnala come extra già prima dell'allineamento): viene da un template vecchio.
11. **Cartelle di primo livello non gestite ora sono extra** (`core.js`, `compareJob`): prima
    `isManagedTopLevelFolder` scartava in silenzio tutto ciò che nella radice della commessa non
    iniziava con `C`/`_C0xxx` (es. una vecchia struttura `10. Plc`, `20. Display`… lasciata nella
    radice). Ora sono segnalate come extra con tutto il sottoalbero (mai toccate in automatico).
    Escluse solo le cartelle di servizio dell'app (`isAnalyzerServiceFolder`): `_Da eliminare` e
    quelle che iniziano con `.` (es. `.folder-analyzer-recovery`). `isManagedTopLevelFolder`
    resta solo per lo scanner legacy di `app.js`.
12. **Rimossa "Abbina"** (azione `pair`) da renderer, preload e ipc-controller.
13. **File dentro le cartelle extra + "Sposta file"** (azione `move-files`): ogni voce `extra` ha
    `containedFiles` = file **diretti** della cartella (`core.js` `appendExtraTree`; validato in
    `authoritative-planner.js`, ammesso solo sugli extra). La riga mostra "contiene N file" e un
    menu "Sposta file in…" con le cartelle `match` della stessa commessa. Lato main: elenco file ricavato dall'analisi, destinazione deve essere una `match`,
    un file per `move-directory-no-replace` (l'helper nativo sposta anche i file, verificato);
    nome già presente nella destinazione → saltato e riportato (`skippedFiles`), mai sovrascritto.
    La cartella extra resta anche se vuota (si elimina con "Elimina selezionati").
    **Regola "un livello sotto"** (aggiornata): dalla cartella extra si spostano i file diretti
    **e le sottocartelle dirette intere** (con tutto il loro contenuto), senza scendere più in
    basso. Il controllo "Sposta contenuto in…" / "Sposta N cartelle e M file" è solo sulla riga
    extra principale (le righe annidate non hanno pulsanti). Lato main `foldersToMove` = voci
    `extra` figlie dirette (quindi una sottocartella ignorata non si sposta), identità presa da
    `job.targetTree`; cartella omonima già nella destinazione → saltata (`kind:'folder'`), mai
    unita. Risposta: `movedFiles`, `movedFolders`, `movedFolderNames`, `skippedFiles`.
    Nota: una sottocartella spostata dentro una cartella del template verrà segnalata come
    extra lì alla prossima analisi, se non è prevista dal template.
14. **"Ignora" su ogni correzione** (pulsante generico `appendIgnoreButton` nel renderer, tabella
    principale e pannello "Cartelle macchina"). `ignore-store.js` ha 4 tipi (`IgnoreStore.KINDS`):
    `extra` e `missing` (valgono anche per il sottoalbero), `content-warning` e `rename` (solo la
    cartella esatta). Le mancanti sono indicizzate col percorso del template
    (`expectedPathSegments`), le rinomine col percorso attuale (`.` = cartella commessa).
    `analysis-engine.js` le toglie dalle voci → la conformità sale e "Allinea" non le applica.
    Pannello rinominato "Correzioni ignorate e avvisi accettati" (pulsante "Ripristina").
15. **Niente ricalcolo automatico**: dopo ogni azione (rinomine, Sposta file, Elimina, Accetta,
    Ignora/Ripristina, Allinea) `afterAction()` mostra il pop-up "Ricalcola ora" / "Continua le
    modifiche". Con "Continua" l'effetto viene applicato ai risultati a schermo (`applyLocally`),
    la conformità ricalcolata con `Core.calculateMetrics` e `state.stale = true` (messaggio
    "Risultati provvisori"). Con risultati provvisori "Allinea" rifà prima l'analisi, perché il
    piano è quello calcolato all'ultima analisi. `showActionConfirm` accetta `cancelLabel`.
16. **Extra raggruppati nella tabella** (`extraGroups()` in `renderSelectedJob`): la cartella extra
    principale ha sfondo rosato, barra rossa a sinistra, pulsante ▾/▸ per chiudere il gruppo e il
    riepilogo "N sottocartelle · M file in totale"; le sottocartelle seguono rientrate con `└─`,
    solo il loro nome (percorso completo nel tooltip) e il badge tratteggiato "sottocartella".
    Stili `.extra-group-*` in `style.css`.

17. **File di esempio del template in `10. Plc`** (`core.js` `isTemplateSampleFile`, regex
    `^C\d*x{2,}`, es. "C0xxxx-xxxxx PLC+HMI 2023-02-10 Cognome.zap16"): mostra come va nominato
    il progetto TIA Portal ed è sempre presente, quindi non viene mai segnalato né proposto per
    la rinomina. Se nella cartella c'è solo il file di esempio, nessun avviso; se ci sono altri
    file non validi, l'avviso elenca solo quelli; cartella vuota → avviso come prima.

18. **Master Directory solo nel template** (`core.js` `compareJob`): `_C0xxx-xx Master Directory
    Macchina` è solo il modello delle cartelle macchina `Cdddd-dd` e non deve più esistere nella
    commessa: non è mai segnalata come mancante (né il suo sottoalbero); se è rimasta nella
    commessa vedi punto 23.
19. **Documentazione con il codice commessa**: il nome atteso è `Cdddd - Documentazione
    D'impianto` (es. `C0284 - …`), non più il letterale `C0xxx - …`. Una cartella ancora col
    nome `C0xxx - Documentazione D'impianto` è proposta come rinomina verso quello col codice.
20. **Campo rinomina file vuoto** (`appendFileRenameControls`): niente proposta automatica
    (`files[].suggested` non è più usato nell'interfaccia), l'utente scrive il nome; il
    placeholder ricorda la regola. Schema: validazione invariata (renderer + main).
21. **Nuova nomenclatura PLC** (`core.js` `isValidPlcFilename`, `PLC_FILENAME_PATTERN`), modellata
    sul file di esempio `C0xxxxx-xxxxx PLC+HMI 2023-02-10 Cognome.zap16`: `C0` + 5 cifre che
    iniziano col codice commessa (es. `C028401`), `-` + 5 cifre, ` PLC+HMI `, data reale
    `YYYY-MM-DD`, ` ` + cognome (iniziale maiuscola, poi minuscole), estensione libera; tutto il
    resto identico. Controllo **per file**: l'avviso elenca ogni file non conforme anche se
    accanto ce n'è uno valido. **Rinomina PLC libera**: il main non blocca più
    (`INVALID_PLC_FILENAME` non è più lanciato); il renderer avvisa con "Rinomina comunque" /
    "Correggi il nome" se il nome non rispetta la regola (il file resta segnalato).

22. **Limite elementi per analisi alzato a 1.000.000** (era 10.000, errore `SCAN_ENTRY_LIMIT`
    "supera il limite globale"): `scanner.js` `LIMITS`, `analysis-engine.js` `limits`,
    `authoritative-planner.js` `LIMITS` (anche `maxIntentions`), `ipc-controller.js` (scan),
    `planner.js` legacy. Resta `maxMergeEntries` 10.000 del compiler (unioni in "Allinea").
    Analisi grandi sul server sono lente (~4 min ogni 10.000 elementi, helper sequenziale).
    **Cartelle con più di 512 elementi**: l'helper nativo le rifiuta sempre (limite interno al
    binario, `maxEntries` > 512 → `directory_entry_limit_invalid`). `scanner.js`
    `readLargeDirectory` legge solo quelle con `fs.readdir` (sola lettura, path `path.win32`
    dentro il root, la cartella non deve essere reparse point, figli symlink/junction marcati
    `reparse` → `REPARSE_POINT_REJECTED` come con l'helper). Il limite resta per le altre
    chiamate `readDirectory` dell'helper (es. unioni in "Allinea").
23. **Master Directory rimasta nella commessa = "da togliere"** (`core.js`, ruolo
    `OBSOLETE_MASTER_ROLE = 'obsolete-master'` su tutto il sottoalbero, status `extra`):
    `calculateMetrics` la esclude da `total`/`extra` e la conta in `metrics.obsolete` (solo la
    radice). Nell'app badge arancione "da togliere", dettaglio "Presente e non necessaria – da
    togliere", solo la casella per "Elimina selezionati" (niente Sposta/Ignora). Nel piano resta
    una voce manuale `extra`.
24. **Report PDF al posto del TXT**: rimosso `schema-report.js` (e `schemaReport` dal report
    pubblico). `desktop/pdf-report.js` `buildReportHtml(report, meta)` crea HTML escapato senza
    script dai dati dell'ultima analisi (già senza ignorati/accettati): riepilogo commesse
    (verde se 100%) e per commessa le sezioni "da togliere", mancanti, extra (solo radici con
    sottocartelle/file), rinomine, avvisi file. `main.js` `renderReportPdf`: file temporaneo in
    `os.tmpdir()`, `BrowserWindow` nascosta (sandbox, JavaScript disattivato), `printToPDF` A4
    con numeri di pagina. IPC: ruolo `pdf-report` di `select-root` (preload + main). Con
    risultati provvisori ("Continua") il renderer avvisa che il PDF usa l'ultima analisi.
25. **`publicSafe` strutturale** (renderer): prima cercava con una regex nel JSON di tutto il
    risultato anche le parole `process`/`require`/`nonce`… → su archivi grandi un file o una
    cartella con quel nome faceva fallire l'intera analisi (`UNSAFE_RENDERER_RESULT`). Ora visita
    l'oggetto: rifiuta le **chiavi** `rootToken`/`nativeToken`/`operationId`/`nonce`/`selectionId`
    e le **stringhe** con un percorso assoluto (`X:\` o `\\` UNC); i nomi non contano.
26. **Commesse "solo numero" + archivio letto solo nelle commesse**: il codice commessa è
    `C`+4 cifre **oppure 5 cifre** (es. `06082 Depal Vasi - Citres IT`): regex aggiornate in
    `core.js` (`parseJobRootName`, `parseSubjobName` → `06082-01`, `validateJobCode`,
    `extractJobCode`, documentazione `06082 - Documentazione…`, PLC `\d{7}-\d{5} PLC+HMI…`).
    Come per le `C`, il nome viene normalizzato in `CODICE - DESCRIZIONE MAIUSCOLA` (rinomina
    proposta). In modalità contenitore `analysis-engine.js` passa allo scanner `shouldDescend`:
    le cartelle di primo livello che non sono commesse vengono elencate ma **non lette**
    (`scanner.js`, opzione `shouldDescend({path, depth})`).

27. **Progetto solo PLC → file HMI in `40. Display`** (`core.js`): `PLC_FILENAME_PATTERN` accetta
    ` PLC+HMI ` oppure ` PLC `. Per ogni file valido "solo PLC" in `10. Plc`, `hmiCompanionBase`
    ricava il nome atteso (senza estensione, ` PLC ` → ` HMI `); se in `40. Display` (file
    diretti, confronto senza maiuscole ed estensione) non c'è, `validateRequiredFiles` crea un
    `content-warning` con `contentRule: 'hmi-file'` sulla cartella `40. Display`, `files: []`
    (niente rinomina) e i nomi mancanti nel `detail` (mostrato nella riga e nel PDF). Si
    accetta/ignora come gli altri avvisi. Senza `40. Display` nessun avviso (è già "missing").
    `authoritative-planner.js` ammette `hmi-file`.

## Da fare / idee
- Scansione parallela: inutile finché l'helper nativo è sequenziale.
- Cartella `tests/` citata in `package.json` ma assente dal repository.
- Lista di esclusione file configurabile dall'interfaccia invece che nel codice.
