# FolderAnalyzer Build 6

## A cosa serve

FolderAnalyzer confronta una o più commesse con un template aziendale. L'analisi è in sola lettura. L'allineamento usa un adattatore nativo Windows e modifica soltanto le cartelle gestite.

L'app lavora in locale. Non invia file o risultati in rete. Può accedere a una condivisione soltanto quando l'utente la seleziona.

## Avvio del pacchetto

Il pacchetto richiede Windows 10 o Windows 11 a 64 bit.

1. Estrai per intero `FolderAnalyzer.zip`.
2. Apri la cartella estratta `FolderAnalyzer`.
3. Avvia `FolderAnalyzer.exe`.

Non avviare l'eseguibile direttamente dallo ZIP. Non separarlo dalle cartelle `resources` e `locales`. Il pacchetto include il runtime e non richiede Node.js, npm o Python. L'eseguibile non ha una firma digitale. Windows può quindi mostrare un avviso SmartScreen.

## Scelta delle cartelle

L'interfaccia assegna due ruoli distinti:

- **Template aziendale**: seleziona `Template` oppure direttamente `_C0xxx cliente generico`.
- **Cartelle da controllare**: seleziona una singola commessa, per esempio `C0000`, oppure una cartella che contiene più commesse.

L'app riconosce la modalità singola o contenitore. Una nuova selezione rende non valida l'analisi precedente. Prima di allineare, esegui l'analisi della selezione corrente.

Nella radice della commessa l'app gestisce le cartelle che iniziano con `C` e la cartella modello `_C0xxx…`. Le altre restano fuori dall'allineamento.

## Analisi

L'analisi non scrive nel file system. Mostra conformità, elementi conformi, mancanti, extra, possibili rinomine e avvisi sui file. Il pannello mostra totale, commessa attiva, completate, fallite, tempo trascorso, attività corrente ed ETA quando calcolabile.

Gli avvisi sui file conservano il dettaglio nel pannello della commessa selezionata. Restano indicazioni da controllare e non avviano modifiche automatiche.

Durante l'analisi viene calcolato anche il report **50. Schema**, senza cambiare la vista delle commesse. Per ogni sottocommessa, il controllo cerca la cartella diretta con nome esatto `50. Schema`. La cartella deve contenere direttamente almeno un file `.pdf` o `.sch`, senza distinzione tra maiuscole e minuscole. I file presenti soltanto nelle sottocartelle non sono validi. Anche `.sh` non è valido. Altre cartelle, per esempio `Schemi vecchi`, non cambiano il risultato.

Il report completo non viene mostrato nella pagina. Il solo comando visibile è **Salva report TXT**, nella riga delle azioni esistente. Il file indica separatamente la cartella mancante e la cartella priva di un file valido. Viene creato soltanto dopo una scelta esplicita e usa percorsi relativi. È possibile salvare anche un report senza anomalie.

Se cambi una selezione mentre il dialogo di salvataggio è aperto, l'app annulla il salvataggio. In questo caso non scrive il report precedente.

Gli elementi extra richiedono una verifica manuale. La Build 6 non li elimina automaticamente. L'esportazione JSON e i filtri del risultato non sono disponibili nell'interfaccia desktop.

## Allineamento

Dopo l'analisi, **Allinea struttura** opera soltanto sulla commessa selezionata. **Allinea tutte le commesse** applica invece le azioni sicure a tutto il contenitore. I pulsanti diventano disponibili quando il piano contiene almeno un'azione automatica. L'app può:

- creare una cartella mancante senza sostituire una cartella già presente
- spostare o rinominare una cartella senza sostituire la destinazione
- rinominare la cartella radice di una commessa, in modalità contenitore, quando questa è l'unica modifica prevista per quella commessa
- unire in modo controllato il contenuto di una sorgente in una destinazione esistente
- rimuovere la sorgente soltanto quando è vuota e ha ancora l'identità attesa

L'app non applica una rimozione generale degli extra. Durante un merge, la rimozione riguarda soltanto la sorgente rimasta vuota dopo gli spostamenti completati.

Per l'allineamento, una directory coinvolta non può superare 512 voci. Se supera il limite, la commessa non viene modificata e l'app segnala `DIRECTORY_ENTRY_LIMIT_512`.

### Controlli di sicurezza

Prima della prima modifica l'app verifica sulla radice selezionata le primitive native richieste. Queste comprendono creazione e spostamento atomico senza sostituzione, verifica dell'identità, sincronizzazione su disco e scrittura durevole di ricevute e registro.

Se una capacità manca, l'intero allineamento si arresta prima di qualsiasi modifica. Se un elemento compare dopo il controllo, l'operazione atomica non lo sovrascrive. La commessa entra in conflitto, conserva una ricevuta durevole e termina quella mutazione.

### Ripresa e registro

Ogni allineamento salva ricevute durevoli per le fasi della commessa. Se l'app viene interrotta durante un merge, un nuovo tentativo riprende in modo idempotente e non duplica gli spostamenti già registrati.

Il registro si chiama `.folder-analyzer-audit.csv`:

- nella modalità singola viene salvato nella radice della commessa
- nella modalità contenitore viene salvato nella radice selezionata

Le righe completate vengono aggiunte una sola volta. I campi che un foglio di calcolo potrebbe interpretare come formule vengono neutralizzati.

### Annullamento e avanzamento

**Annulla operazione** richiede l'arresto tra una commessa e la successiva. L'app non interrompe una singola mutazione a metà. Il riepilogo e il registro conservano quanto è già completato e indicano ciò che resta.

Analisi e allineamento hanno pannelli distinti. Mostrano totale, attiva, completate, fallite, trascorso, attività corrente ed ETA quando disponibile.

## Condivisioni SMB

Questa Build non è stata collaudata su una condivisione SMB reale perché nell'ambiente di prova non erano disponibili connessioni o condivisioni. Il tentativo verso un percorso UNC inesistente si è chiuso senza modifiche con `ACCESS_DENIED`.

Per una verifica ripetibile:

1. Usa una cartella di prova con accesso in lettura e scrittura.
2. Apri PowerShell nella cartella del programma.
3. Esegui `powershell -NoProfile -ExecutionPolicy Bypass -File Verifica-SMB.ps1 -Percorso "\\server\condivisione"`.
4. Controlla che lo script riconosca il percorso UNC e una connessione SMB attiva.
5. Usa dati sintetici e avvia prima l'analisi.
6. Avvia l'allineamento solo se il controllo delle capacità riesce.
7. In una prova dedicata crea un conflitto esterno e verifica che la destinazione non venga sostituita.

Risultato atteso: se tutte le primitive sono disponibili, l'operazione procede e lascia ricevute e audit durevoli. In caso contrario l'app si arresta prima della prima modifica e indica la capacità mancante.

## Risoluzione dei problemi

### L'app non parte

- Estrai tutto l'archivio in una cartella scrivibile.
- Verifica che `resources`, `locales` e `FolderAnalyzer.exe` siano insieme.
- Se SmartScreen mostra un avviso, verifica origine e hash prima di eseguire il file.

### La selezione non è valida

- Seleziona prima il template e poi il target.
- Controlla il nome della commessa o il contenuto del contenitore.
- Ripeti l'analisi dopo ogni cambio di selezione.

### L'allineamento non parte

- `ACCESS_DENIED` indica un problema di accesso o un percorso non disponibile.
- I nomi italiani e Unicode, per esempio `caffè`, `perché` e `più`, sono supportati dal collegamento con il componente nativo. Il protocollo usa UTF-8 senza BOM.
- Quando Windows restituisce un errore noto, l'interfaccia mostra un messaggio italiano utile senza esporre percorsi o identificativi interni. Gli errori non riconosciuti restano generici e bloccano l'operazione.
- `DIRECTORY_ENTRY_LIMIT_512` indica che una directory supera il limite.
- Un errore di capacità atomica indica che il file system non offre una primitiva richiesta. Il controllo non può essere aggirato.

### Una commessa è in conflitto

Non rimuovere le ricevute. Controlla la destinazione e `.folder-analyzer-audit.csv`, risolvi manualmente l'elemento esterno e ripeti l'analisi. Il nuovo tentativo riprende soltanto le fasi non completate.

## Verifica del pacchetto

`SHA256SUMS.txt` contiene gli hash dei file inclusi. `BUILD6-MANIFEST.json` descrive versione, piattaforma e componenti. Usa questi file per verificare la copia.
