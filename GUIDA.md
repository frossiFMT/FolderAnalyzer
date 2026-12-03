# FolderAnalyzer — Manuale utente

FolderAnalyzer controlla che le cartelle delle commesse rispettino la struttura del template
aziendale, segnala cosa non va e aiuta a correggerlo. Lavora sul PC e sulle cartelle di rete
che scegli tu: non invia dati da nessuna parte.

- L'**analisi** legge soltanto: non modifica nulla.
- Le **correzioni** avvengono solo quando premi un pulsante e confermi.

---

## 1. Avvio

Serve Windows 10 o 11 a 64 bit.

1. Estrai per intero lo zip `FolderAnalyzer.zip` in una cartella (non avviare il programma da
   dentro lo zip).
2. Apri la cartella estratta e avvia `FolderAnalyzer.exe`.

La finestra si apre a schermo intero. Il pulsante **Modalità scura** in alto cambia i colori.

> Windows può mostrare un avviso SmartScreen perché il programma non è firmato: è normale.

---

## 2. Scegliere le cartelle

Nella sezione **Confronta le cartelle con il template** ci sono due riquadri.

1. **Template aziendale** → **Scegli template**: seleziona la cartella `Template` oppure
   direttamente `_C0xxx cliente generico`. Puoi anche trascinare la cartella nel riquadro.
2. **Cartelle da controllare** → **Scegli cartella**: puoi scegliere
   - **una commessa sola**, per esempio `C0284 - 02 SALIS`;
   - **una cartella che contiene più commesse**, per esempio un intero archivio.

L'app capisce da sola quale dei due casi è.

### Quali cartelle sono commesse

Una cartella è una commessa se il nome inizia con:

- `C` + 4 cifre, per esempio `C0005 - AZERSUN - AZERBAIJAN`;
- oppure 5 cifre, per esempio `06082 Depal Vasi - Citres IT`.

In un archivio le altre cartelle (per esempio `_scartare`, `Documenti vari`) **non vengono
aperte né analizzate**.

---

## 3. Analisi

Premi **Avvia analisi**. Durante l'analisi un riquadro mostra l'avanzamento: commessa in
corso, completate, tempo trascorso. **Annulla operazione** ferma l'analisi alla fine della
commessa in corso.

> Su un archivio grande in rete l'analisi può richiedere molto tempo (indicativamente alcuni
> minuti ogni 10.000 tra file e cartelle). Puoi analizzare anche una parte dell'archivio.

### Cosa controlla

| Elemento | Regola |
|---|---|
| Documentazione | Deve esistere `CODICE - Documentazione D'impianto` (es. `C0284 - Documentazione D'impianto`), con le sottocartelle del template. |
| Rete | Deve esistere `CODICE-00 Rete` (es. `C0284-00 Rete`). |
| Cartelle macchina | Le cartelle `CODICE-01 …`, `CODICE-02 …` devono avere le sottocartelle previste dal template. |
| `10. Plc` | Ogni file deve chiamarsi come `C0xxxxx-xxxxx PLC+HMI 2023-02-10 Cognome` (vedi sotto). |
| `40. Display` | Per ogni progetto **solo PLC** in `10. Plc` deve esserci il file HMI con lo stesso nome (vedi sotto). |
| `50. Schema` | Deve contenere almeno un file `.pdf`, `.sch` o `.sh` (direttamente, non in sottocartelle). |
| Nome della commessa | Formato `CODICE - DESCRIZIONE IN MAIUSCOLO`. |

**Nome dei file PLC** (progetto TIA Portal), sul modello `C0xxxxx-xxxxx PLC+HMI 2023-02-10 Cognome.zap16`:

- al posto delle `x` ci vanno **cifre**: le prime iniziano con il codice della commessa
  (es. `C028401-00001`);
- poi ` PLC+HMI ` scritto esattamente così, oppure solo ` PLC ` se il progetto HMI è separato;
- una **data vera** nel formato `AAAA-MM-GG`;
- il **cognome** con l'iniziale maiuscola e il resto minuscolo;
- l'estensione può essere qualsiasi (`.zap16`, `.zap17`, …).

Esempio corretto: `C028401-00001 PLC+HMI 2026-12-03 Rossi.zap16`.

**Progetto solo PLC.** Se in `10. Plc` c'è un file come `C012101-16180 PLC 2023-09-25 Feccia.zip`,
in `40. Display` deve esserci il file con lo stesso nome e `HMI` al posto di `PLC`, per esempio
`C012101-16180 HMI 2023-09-25 Feccia.zap16` (l'estensione può essere diversa). Se manca, la
cartella `40. Display` riceve un **avviso**: puoi accettarlo o ignorarlo se va bene così.

**Non vengono mai segnalati:**

- il file di esempio del template (`C0xxxxx-xxxxx PLC+HMI 2023-02-10 Cognome…`);
- il file **Regole di Nomenclatura** (anche scritto "Regole Nomenclatura");
- la cartella `_C0xxx-xx Master Directory Macchina` come mancante: esiste solo nel template
  come modello delle cartelle macchina.

---

## 4. Leggere i risultati

### Le schede delle commesse

Ogni commessa ha una scheda con **Conformità** (percentuale), **Mancanti**, **Extra**,
**Rinomina** e **Avvisi file**. Una commessa al **100%** ha la scheda **verde**.
Clicca una scheda per vederne il dettaglio. Con più commesse, la **Vista aggregata** riassume
tutte le commesse in una tabella.

### Le voci del dettaglio

| Etichetta | Significato |
|---|---|
| **missing** | Cartella prevista dal template ma assente. |
| **extra** | Cartella non prevista. Le sue sottocartelle compaiono sotto, rientrate con `└─` ("sottocartella"); il riepilogo dice quante sottocartelle e file contiene. Il pulsante ▾/▸ chiude o apre il gruppo. |
| **rename-suggested** | Il nome è quasi giusto: viene proposto il nome corretto. |
| **content-warning** | I file nella cartella non rispettano la regola (PLC o Schema). |
| **da togliere** (arancione) | Una `_C0xxx-xx Master Directory Macchina` rimasta nella commessa: non serve più e va eliminata. **Non conta nella conformità.** |

I filtri **Solo anomalie / Tutto / Mancanti / Extra / Avvisi file** e la casella di ricerca
restringono l'elenco. Cliccando una riga si apre la cartella in Esplora risorse.

Il riquadro **Cartelle macchina** raggruppa le anomalie di ogni cartella `CODICE-01…`,
`CODICE-02…`.

---

## 5. Correggere

Ogni correzione chiede conferma prima di toccare il disco. Prima di modificare qualcosa l'app
verifica che la cartella sia ancora quella vista dall'analisi; non sovrascrive mai un elemento
già esistente.

### Allineamento automatico

- **Allinea struttura**: crea le cartelle mancanti e applica le rinomine sicure della commessa
  selezionata.
- **Allinea tutte le commesse**: lo stesso per tutte le commesse analizzate.

Prima di procedere compare l'elenco delle operazioni: controlla e premi **Conferma e allinea**.
Gli elementi extra **non** vengono mai toccati in automatico.

### Rinominare una cartella

Sulle righe con una rinomina proposta premi **Rinomina** e conferma.

### Rinominare un file (PLC / Schema)

Nel riquadro **Cartelle macchina**, sotto l'avviso, ogni file non conforme ha un campo vuoto:
scrivi il nuovo nome e premi **Rinomina**.

- In `10. Plc` puoi scrivere il nome che vuoi. Se non rispetta la regola l'app te lo dice:
  **Rinomina comunque** (il file resterà segnalato) oppure **Correggi il nome**.
- In `50. Schema` il nuovo nome deve finire con `.pdf`, `.sch` o `.sh`.

### Spostare il contenuto di una cartella extra

Sulla riga della cartella extra principale:

1. scegli la destinazione da **Sposta contenuto in…** (solo cartelle corrette della stessa
   commessa);
2. premi **Sposta N cartelle e M file** e conferma.

Si spostano i **file** che stanno direttamente nella cartella e le **sottocartelle intere**,
con tutto il loro contenuto, senza scendere più in basso. Un elemento con lo stesso nome già
presente nella destinazione viene saltato e indicato nell'esito. La cartella extra resta (anche
se vuota): la elimini dopo.

> Una sottocartella spostata dentro una cartella del template, se il template non la prevede,
> alla prossima analisi verrà segnalata come extra lì.

### Eliminare cartelle extra

Spunta le caselle sulle righe extra (o **Seleziona tutti gli extra**) e premi
**Elimina selezionati**. **L'eliminazione è definitiva**: controlla bene prima di confermare.

### Ignorare una correzione

Il pulsante **Ignora** su una riga dice all'app di non considerare più quella correzione:

- non compare più tra le anomalie;
- non conta nella conformità (che quindi sale);
- "Allinea" non la applica.

Per i file: spunta gli avvisi (o **Seleziona tutti gli avvisi**) e premi
**Accetta selezionati**.

Le scelte restano salvate. Per annullarle apri **Correzioni ignorate e avvisi accettati** in
fondo al dettaglio e premi **Ripristina**.

### Dopo ogni modifica: ricalcolare o continuare

Dopo ogni operazione compare una finestra:

- **Ricalcola ora**: rifà l'analisi e mostra i risultati aggiornati;
- **Continua le modifiche**: aggiorna subito la tabella senza rileggere il disco, così puoi
  fare altre correzioni. I risultati sono **provvisori** finché non premi **Avvia analisi**.
  Con risultati provvisori, "Allinea" rifà prima l'analisi da solo.

---

## 6. Report PDF

Dopo un'analisi completata premi **Salva report PDF** e scegli dove salvarlo. Il report
contiene:

- data, cartella analizzata e template;
- il riepilogo di tutte le commesse (in verde quelle al 100%);
- per ogni commessa: cartelle da togliere, mancanti, extra (con numero di sottocartelle e
  file), rinomine proposte e avvisi sui file con i nomi dei file non conformi.

Riporta gli stessi dati visibili nell'app, senza le correzioni ignorate e gli avvisi accettati.
Se hai scelto "Continua le modifiche", il report usa l'ultima analisi completa: premi prima
**Avvia analisi** per un report aggiornato.

---

## 7. Problemi frequenti

| Messaggio / problema | Cosa fare |
|---|---|
| L'app non parte | Estrai tutto lo zip in una cartella scrivibile e verifica che `FolderAnalyzer.exe`, `resources` e `locales` siano insieme. |
| "Carica prima il template" | Scegli il template prima delle cartelle da controllare. |
| Nessuna commessa trovata | La cartella scelta non contiene cartelle che iniziano con `C`+4 cifre o con 5 cifre. |
| "Risultati provvisori" | Hai scelto "Continua le modifiche": premi **Avvia analisi** per rileggere il disco. |
| "Windows non consente l'accesso richiesto" | Mancano i permessi sulla cartella o il percorso di rete non è raggiungibile. |
| "Collisione: esiste già un elemento…" | Nella destinazione c'è già un elemento con quel nome: l'app non sovrascrive. Sistemalo a mano e rifai l'analisi. |
| Una commessa resta in conflitto dopo "Allinea" | Non cancellare le ricevute (`.folder-analyzer-recovery`): controlla la cartella e il registro `.folder-analyzer-audit.csv`, risolvi a mano e ripeti l'analisi. |

### File creati dall'app

- `.folder-analyzer-audit.csv`: registro delle modifiche fatte da "Allinea" (nella commessa o
  nella cartella scelta).
- `.folder-analyzer-recovery`: ricevute per riprendere un allineamento interrotto.

Queste cartelle e file non vengono mai segnalati come anomalie.
