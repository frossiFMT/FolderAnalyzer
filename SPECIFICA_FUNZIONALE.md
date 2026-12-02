# Specifica funzionale · FolderAnalyzer Build 6

## 1. Scopo e architettura

FolderAnalyzer Build 6 confronta e allinea strutture di cartelle di commessa rispetto a un template. Riusa il nucleo JavaScript di analisi in un contenitore Electron. Le mutazioni passano attraverso un helper nativo Windows.

Il protocollo a righe JSON tra Node.js e l'helper .NET imposta esplicitamente input e output UTF-8 senza BOM prima della prima lettura. Nomi e contenuti Unicode restano integri durante enumerazione, lettura e primitive no-replace. Il framing, gli identificativi di richiesta e l'avvelenamento del canale dopo una risposta non valida restano invariati.

Il confine IPC espone soltanto codici semantici nativi riconosciuti. Il renderer li traduce in messaggi italiani privi di percorsi e token; un codice sconosciuto diventa `OPERATION_FAILED` e fallisce chiuso.

## 2. Selezione e modalità

La sessione mantiene due ruoli:

- `template`: cartella `Template` oppure `_C0xxx cliente generico`
- `target`: singola commessa oppure contenitore di commesse

Il processo principale conserva i percorsi. Il renderer riceve solo identificatori e risultati. Un cambio di selezione invalida l'analisi precedente. Un comando riferito a una sessione non più corrente viene rifiutato.

La modalità singola usa il target come radice della commessa. La modalità contenitore analizza le commesse figlie. Nella radice di ogni commessa sono gestite le cartelle con prefisso `C` e `_C0xxx…`. Gli altri elementi sono esclusi dall'allineamento.

## 3. Analisi

L'analisi è in sola lettura e produce conformi, mancanti, extra, possibili rinomine, avvisi e percentuale di conformità.

Produce inoltre un report serializzabile per le sottocommesse. Una sottocommessa è una cartella figlia riconosciuta dal modello corrente e con codice coerente con la commessa. Il controllo richiede una cartella figlia diretta con nome esatto `50. Schema` e almeno un file diretto con estensione `.pdf` o `.sch`, senza distinzione tra maiuscole e minuscole. File annidati, estensione `.sh` e cartelle con altri nomi non soddisfano il criterio. Il report distingue cartella mancante e assenza di un file valido. Espone soltanto percorsi relativi.

Il renderer non mostra il contenuto o il conteggio del report. L'unica aggiunta visibile è il pulsante `Salva report TXT` nella riga delle azioni esistente; lista delle commesse, metriche, dettaglio selezionato, colori e scorrimento restano invariati. Il salvataggio TXT è disponibile anche senza anomalie e richiede un'azione esplicita. Il processo principale possiede il report, apre la finestra di salvataggio e scrive il file. Il bridge preload resta limitato a cinque metodi.

Prima della scrittura, il processo principale verifica di nuovo il proprietario e la generazione della sessione. Se una nuova selezione invalida il report mentre il dialogo è aperto, il salvataggio fallisce con `STALE_ANALYSIS_SESSION` e non crea il file.

Il motore limita la profondità a 64 livelli, l'analisi a 10.000 voci e il lotto di lettura a 512 voci. L'allineamento applica anche un limite di 512 voci per ogni directory coinvolta. Il superamento produce `DIRECTORY_ENTRY_LIMIT_512` senza mutazioni per la commessa.

Gli extra sono informazioni per l'utente. Non esiste una funzione desktop che li elimini in modo generale. Esportazione JSON e filtri della tabella sono disabilitati.

## 4. Piano di allineamento

Il piano autorevole viene ricostruito nel processo principale dalla sessione privata corrente. Il renderer non può fornire un piano di mutazione arbitrario.

Gli avvisi di contenuto usano uno schema distinto dalle voci di directory. Il validatore accetta il campo `detail` soltanto come stringa non vuota per lo stato `content-warning`. Ogni altro campo o combinazione non prevista viene rifiutato. Il dettaglio resta disponibile nell'interfaccia, ma non produce una mutazione automatica.

Azioni supportate:

- `create-directory`: crea una destinazione assente
- `move-directory-no-replace`: sposta o rinomina senza sostituire
- `move-job-root-no-replace`: rinomina la radice di una commessa senza sostituire, solo in modalità contenitore e quando non è accoppiata ad altre mutazioni della stessa commessa
- `merge-directory-conditional`: trasferisce voci con controllo no-replace
- `remove-empty-source-conditional`: rimuove una sorgente vuota solo se identità e stato sono quelli attesi

La rimozione condizionale conclude un merge. Non elimina automaticamente gli elementi extra.

## 5. Capacità native e fail-closed

Prima della mutazione l'adattatore verifica sulla radice effettiva:

- creazione esclusiva di file e directory
- spostamento atomico no-replace
- lettura e verifica dell'identità
- sincronizzazione durevole
- rimozione condizionale di directory vuote
- scrittura di ricevute
- append CSV concorrente e idempotente
- lettura limitata delle directory

Se una capacità non è disponibile o verificabile, la sessione termina prima della prima modifica. Non esiste un percorso alternativo meno sicuro. Se la destinazione compare tra controllo e mutazione, la primitiva no-replace fallisce e non la sostituisce.

## 6. Conflitti e recupero

Un conflitto interrompe la commessa, salva una ricevuta durevole e la classifica come fallita. La sessione può passare alla commessa successiva solo al confine tra commesse.

Le ricevute distinguono intenzione, destinazione confermata, pulizia sorgente, audit in attesa, audit confermato, completamento e conflitto. Ogni fase ricontrolla identità e stato. Un retry riconosce le destinazioni già confermate, completa la pulizia rimasta in sospeso e non duplica un'operazione conclusa. Una rimozione parziale della sorgente lascia quindi uno stato riprendibile.

## 7. Audit CSV

Il file `.folder-analyzer-audit.csv` viene salvato nella radice della commessa in modalità singola e nella radice target in modalità contenitore.

L'append è serializzato e durevole. Ogni riga completata usa una chiave idempotente. I valori che iniziano con caratteri interpretabili come formula vengono neutralizzati. Le ricevute `audit-pending` e `audit-committed` impediscono di perdere o duplicare una riga durante un'interruzione.

## 8. Avanzamento e annullamento

Analisi e allineamento hanno pannelli separati. Mostrano totale, commessa attiva, completate, fallite, tempo trascorso, attività corrente ed ETA quando calcolabile. Gli aggiornamenti avvengono a ogni cambio di commessa o fase. I contatori derivano dai risultati conclusi.

`Allinea struttura` usa la commessa selezionata. `Allinea tutte le commesse` usa l'intero piano del contenitore. Entrambi restano disabilitati se il piano non contiene azioni automatiche sicure.

L'annullamento è cooperativo e si applica tra commesse. Una mutazione già avviata raggiunge prima uno stato durevole. Il risultato conserva completate, fallite e rimanenti.

## 9. Sicurezza e riservatezza

- I dati restano locali o sulla radice di rete scelta dall'utente.
- Il renderer non ha accesso generale a Node.js.
- Il preload espone solo selezione, analisi, allineamento, annullamento e avanzamento.
- La sessione privata impedisce di usare un contesto precedente.
- Il pacchetto non include dipendenze di sviluppo.

## 10. Distribuzione

Il pacchetto Windows x64 include Electron 40.10.2, il codice e `FolderAnalyzer.NativeHelper.exe`. Si avvia con `FolderAnalyzer.exe` dopo l'estrazione completa. Node.js, npm e Python non sono richiesti.

Il pacchetto è locale e non pubblicato. L'eseguibile non è firmato. `BUILD6-MANIFEST.json` e `SHA256SUMS.txt` descrivono e verificano il contenuto.

## 11. Verifica eseguita

- 212 test Node del nucleo, del renderer e delle integrazioni
- 3 test di integrazione Electron reale
- 9 test Python
- analisi reale di 500 commesse sintetiche senza scritture
- prova visiva lenta con attività e contatori aggiornati
- smoke test nativo del pacchetto per no-replace e audit
- avvio da copia pulita con una sola finestra
- analisi reale in sola lettura di 105 commesse, seguita dalla pianificazione di 6.725 voci di confronto
- pianificazione reale con 15 rinomine automatiche della radice, 148 elementi manuali e pulsanti di allineamento abilitati

L'helper del sorgente, quello del pacchetto e il manifest hanno SHA-256 `79A7B400094C806E4E82A7E62A335C5A9EA890B7AC120E7BC8EF75EFCF7C6737`. La baseline canonica è il binario già collaudato e confezionato: `csc` di .NET Framework non garantisce un output bit-deterministico tra compilazioni equivalenti.

## 12. Limiti e verifica SMB residua

Nell'ambiente di collaudo non erano disponibili connessioni o condivisioni SMB. Una prova con percorso UNC inesistente ha prodotto `ACCESS_DENIED` prima di qualsiasi mutazione.

`Verifica-SMB.ps1` esegue una verifica preliminare in sola lettura. Il collaudo completo richiede una condivisione di prova scrivibile, dati sintetici e un conflitto concorrente. Il risultato accettabile è la conferma di tutte le capacità con ricevute e audit durevoli, oppure l'arresto prima della prima modifica con un errore esplicito.

L'assenza della firma digitale resta una decisione di distribuzione e non modifica la logica funzionale.
