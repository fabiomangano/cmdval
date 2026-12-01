# cmdval — Architettura e concetti di system engineering

Una CLI cross-platform per archiviare, recuperare, trasferire ed eseguire comandi. Il progetto è servito a esplorare i meccanismi sottostanti a Node.js, al filesystem e alla gestione dei processi, non soltanto a implementare un CRUD.

## Mappa del percorso

| Capitolo | Argomenti |
| --- | --- |
| 01 • CLI e distribuzione | Node, TypeScript, npm, shebang, shim, PATH |
| 02 • Architettura e dominio | Parsing, type safety, responsabilità, modello dati |
| 03 • Runtime e filesystem | libuv, I/O, percorsi, validazione, TOCTOU |
| 04 • Atomicità e durabilità | Inode, rename, page cache, fsync, crash |
| 05 • Concorrenza | Lost Update, locking, retry, stale lock |
| 06 • Stream e trasferimento | Buffer, backpressure, pipe, import/export |
| 07 • Processi figli | spawn, exec, shell, segnali, sicurezza |
| 08 • Qualità e release | Testing, CI, packaging, versioning, rollback |
| 09 • Sintesi e ripasso | Decisioni, limiti e domande di autoverifica |

## Perimetro e stato

Le quattro fasi didattiche V1–V4 risultano implementate secondo i report di Codex. Questo documento ricostruisce le decisioni discusse e distingue le garanzie ricercate dai risultati riportati. Non costituisce una revisione indipendente del repository: il codice sorgente, la CI nativa Linux/Windows e la release finale restano da verificare. Gli esempi di codice sono illustrativi.

## 01 — CLI, runtime e distribuzione

### Dal sorgente al comando

```text
src/index.ts  →  tsc  →  dist/index.js
package.json (bin)  →  npm link / npm install -g
Shell  →  risoluzione del comando  →  Node.js  →  script
```

Una CLI è un’interfaccia testuale: la shell interpreta il comando e gli argomenti, individua il programma e lo avvia. PATH è l’elenco delle directory consultate per risolvere gli eseguibili, salvo alias e comandi interni. Le directory bin possono contenere binari, script e link simbolici.

```json
"type": "module",
"bin": { "cmdval": "./dist/index.js" },
"scripts": { "build": "tsc" }
```

Prima riga di `src/index.ts`:

```typescript
#!/usr/bin/env node
```

Lo shebang identifica l’interprete; sui sistemi Unix il kernel invoca /usr/bin/env, che cerca node nel PATH. npm crea normalmente un symlink al file eseguibile su Unix; su Windows genera shim come cmdval.cmd e cmdval.ps1 (oltre allo script per shell compatibili). Gli shim invocano Node, inoltrano argomenti e propagano l’esito: non costituiscono la logica applicativa.

### Stack e scelta delle dipendenze

Node.js 22+, TypeScript strict, ESM e API native. typescript e @types/node sono devDependencies; nessuna dipendenza runtime. NodeNext segue la risoluzione dei moduli di Node; rootDir e outDir separano sorgenti e build. In ESM compilato, gli import relativi devono risolversi correttamente nel JavaScript prodotto. Il prefisso node: rende esplicito l’uso di moduli built-in.

```bash
npm install -D typescript @types/node
npx tsc --init
npm run build
npm link
cmdval --help
```

npm link registra globalmente un collegamento al progetto locale, non una copia. Dopo modifiche al sorgente basta ricompilare, se il collegamento e il bin non cambiano. Un pacchetto npm non è un eseguibile standalone: il runtime deve essere installato. Le SEA di Node sono rimaste fuori scope.

> **Da ricordare:** npm risolve la portabilità dell’invocazione; Node astrae molte differenze di esecuzione. Shell, quoting, permessi e filesystem richiedono comunque attenzione.

## 02 — Architettura, dominio e type safety

### Separazione delle responsabilità

```text
CLI (index.ts)
  ↓ parsing, validazione, dispatch, output, exit code
Application (commands.ts)
  ↓ regole di dominio, CRUD, ricerca, confini del lock
Storage (storage.ts) / trasferimento / execution
  ↓ API native Node.js, JSON, processi figli
```

Il modello command-entry.ts e le regole di validazione sono condivisi. La logica applicativa restituisce dati, non stampa, non termina il processo e non accede a process.argv. La CLI inizializza lo storage solo dopo la validazione completa; help/version non devono accedervi. La persistenza non conosce la semantica dei singoli comandi.

```typescript
type CommandEntry = { name: string; command: string };
const COMMANDS = { LIST: "list", ADD: "add" } as const;
type Command = (typeof COMMANDS)[keyof typeof COMMANDS];
```

as const preserva i literal types e rende le proprietà readonly a compile time (non congela l’oggetto a runtime). typeof ricava il tipo dell’oggetto, keyof la union delle chiavi; l’indexed access restituisce la union dei tipi dei valori. Un type guard `value is Command` restringe il tipo dopo una verifica effettiva. Per includes si può allargare l’array a string[] senza asserire prematuramente che l’input sia valido.

```typescript
const [command, ...args] = process.argv.slice(2);
```

argv contiene il percorso di Node, quello dello script, poi i parametri. La CLI controlla l’arità esatta, i valori assenti e i formati. Le funzioni parse restituiscono valori validi oppure lanciano errori; le regole che dipendono dallo stato persistito appartengono al dominio. Un try/catch centrale con await intercetta i rigetti; stderr comunica l’errore, process.exitCode segnala il fallimento senza forzare l’uscita.

### Modello e trade-off

Array JSON di CommandEntry; il nome è la chiave univoca, case insensitive, normalizzata in lowercase. Sono ammessi caratteri ASCII alfanumerici, trattini e underscore. Il testo valido del comando resta invariato. Un array richiede ricerche O(n), accettabili per un piccolo archivio che viene comunque deserializzato interamente. Un oggetto indicizzato offre lookup tipicamente O(1), ma introduce altri vincoli (prototype, rappresentazione dei metadati). Gli ID numerici e UUID del Todo non sono più necessari.

> **Da ricordare:** La validazione è un confine tra dati non attendibili e contratti tipizzati. TypeScript non sostituisce le verifiche runtime.

## 03 — Runtime Node.js e filesystem

### I/O sincrono e asincrono

JavaScript viene eseguito ordinariamente su un thread per isolate; il runtime nel complesso non è single-threaded. Per le API asincrone del filesystem, Node si appoggia normalmente al thread pool di libuv (quattro thread di default), che interagisce con il kernel. Il completamento torna all’event loop; la continuazione di await avviene attraverso le microtask. La rete usa prevalentemente meccanismi di I/O del sistema operativo; JSON.parse resta lavoro sincrono del thread JavaScript.

```text
JS → Node/libuv → worker del thread pool → kernel → filesystem
   ← risoluzione Promise / microtask ← completamento
```

await sospende la funzione asincrona, non il thread. In una CLI sequenziale, le API sincrone sarebbero legittime e semplici; in un server bloccano la gestione delle altre richieste. Abbiamo scelto fs/promises per apprendere il modello asincrono, non per un vantaggio prestazionale garantito.

### Percorsi e storage

```typescript
join(homedir(), ".cmdval", "commands.json")
initializeStorage(): Promise<void>
readCommands(): Promise<CommandEntry[]>
saveCommands(entries: CommandEntry[]): Promise<void>
```

homedir individua la home utente; cwd è la directory da cui si invoca il comando; import.meta.dirname individua la directory del modulo (nelle versioni Node che lo supportano). path.join normalizza i segmenti senza accedere al filesystem. La home rende lo storage indipendente dalla posizione del pacchetto e dalla directory corrente.

### Inizializzazione idempotente e TOCTOU

mkdir con recursive: true crea le directory mancanti. Una verifica access/stat seguita da write introduce una finestra Time Of Check To Time Of Use: un altro processo potrebbe creare il file dopo il controllo. La creazione esclusiva con wx combina controllo e creazione sui filesystem locali che la supportano. w invece crea o tronca. EEXIST è un esito atteso durante la creazione; EACCES, EPERM, ENOSPC e altri errori non vanno ignorati indiscriminatamente.

La versione finale coordina anche l’inizializzazione tramite lock e pubblicazione atomica del JSON, evitando che un lettore osservi un file appena creato ma ancora incompleto.

### Validazione della persistenza

JSON.parse restituisce any: trattare il risultato come unknown e verificare array, proprietà, vincoli e duplicati prima di usarlo. Un JSON sintatticamente valido può violare il modello. In caso di corruzione, segnalare l’errore senza azzerare o sovrascrivere l’archivio.

> **Da ricordare:** Preferire primitive atomiche del sistema operativo alle sequenze check-then-act quando disponibili.

## 04 — Atomicità, durabilità e crash

### Due problemi distinti

writeFile diretto può troncare il file esistente e lasciarlo parzialmente scritto se l’operazione viene interrotta. Atomicità significa pubblicare una versione completa senza esporre stati intermedi; durabilità significa conservarla anche in caso di crash di sistema, nei limiti delle garanzie della piattaforma.

```text
1. Serializza e valida i nuovi dati.
2. Crea un file temporaneo univoco nella stessa directory.
3. Scrivi con wx, UTF-8 e flush: true.
4. rename(temp, commands.json) senza eliminare prima il target.
5. Sincronizza la directory, dove supportato.
6. In caso di errore, cleanup del solo temporaneo posseduto.
```

Il rename sostituisce atomicamente il riferimento al file sui filesystem locali che offrono tale garanzia; non copia nuovamente tutti i byte. Su Unix il nome nella directory punta a un inode, che identifica il file e i suoi metadati. I file già aperti possono continuare a riferirsi al vecchio inode. Il temporaneo deve stare sullo stesso filesystem; UUID e wx riducono le collisioni. Su Windows la sostituzione può fallire per permessi o modalità di condivisione.

### Page cache e fsync

```text
writeFile → kernel → page cache (RAM, dirty pages) → SSD/HDD
                          ↓
               fsync richiede il writeback
```

Il kernel può accettare una scrittura prima che sia fisicamente persistita. I processi che leggono normalmente lo stesso file vedono i dati aggiornati tramite la cache condivisa. Più scritture possono essere accorpate; fsync non serve per la visibilità, ma per la durabilità. Non svuota necessariamente la cache. In Node 22, writeFile con flush: true richiede la sincronizzazione del file; FileHandle.sync è l’alternativa esplicita.

Il primo fsync rende durevole il contenuto temporaneo prima di pubblicarlo. Il rename cambia l’associazione nome-file; sincronizzare la directory dopo il rename rende durevole anche questa modifica, dove supportato. I due passaggi non sono equivalenti.

| Momento del crash del processo | Effetto atteso |
| --- | --- |
| Prima del rename | Vecchio file preservato; possibile temporaneo residuo |
| Dopo rename riuscito | Nuova versione visibile; durabilità non ancora certa se directory non sincronizzata |

Un errore dopo il rename non equivale a un rollback: la sostituzione può essere già avvenuta. Un errore di cleanup non deve nascondere la causa primaria. Il report indica mode 0600 per il file sostitutivo su POSIX (lettura/scrittura del proprietario, soggetta a umask). Non è cifratura. Linux/macOS tentano il sync della directory; Windows lo salta. Nessun test ordinario dimostra la resistenza a un blackout.

## 05 — Concorrenza e locking

### Lost Update e sezione critica

```text
A legge []        B legge []
A aggiunge Git   B aggiunge Docker
A salva [Git]    B salva [Docker]  → Git perso
```

Ogni invocazione è un processo distinto, con memoria indipendente. Né le API sincrone né il rename atomico impediscono il Lost Update. Il file può essere integro ma contenere uno stato logicamente errato. Serve mutua esclusione sull’intero read-modify-write, inclusi i controlli di unicità.

```typescript
withLock<T>(operation: () => Promise<T>): Promise<T>
acquire → read → validate/modify → atomic save → release
```

Lock cooperativo tramite commands.lock: open(path, "wx") crea il file in esclusiva; EEXIST significa che non è stato acquisito. Il secondo processo non viene sospeso dal kernel: la nostra applicazione riprova ogni 100 ms, fino a 5 secondi misurati con un clock monotono. La presenza del file costituisce il lock; close non basta, occorre unlink. finally rilascia il lock in caso di normale errore, ma non dopo SIGKILL o crash.

add/update/delete e merge import sono protetti. list/get/search/export sono lock-free dopo inizializzazione, perché leggono snapshot completi dove il rename atomico è garantito. Non acquisire lock annidati; non trattenerli durante I/O esterno o esecuzione di comandi.

### Stale lock e rischio del recupero automatico

Il file può sopravvivere al proprietario. PID, timestamp e token UUID servono alla diagnostica. process.kill(pid, 0) verifica l’esistenza e i permessi senza inviare un segnale di terminazione: ESRCH indica processo assente, EPERM non consente di concludere che sia morto. Il PID può essere riutilizzato. Un TTL non prova che il processo sia terminato: potrebbe essere sospeso.

```text
B e C rilevano un lock orfano.
B elimina il vecchio lock e ne acquisisce uno nuovo.
C elimina il nuovo lock credendolo ancora quello vecchio.
→ Due proprietari: mutua esclusione violata.
```

Anche verificare il token e poi cancellare lascia una finestra TOCTOU. Abbiamo scelto nessuna rimozione automatica: timeout, diagnostica e recupero manuale soltanto dopo aver fermato tutte le istanze. È un compromesso che privilegia consistenza rispetto a disponibilità.

> **Da ricordare:** Il lock è cooperativo: non impedisce a programmi esterni di modificare commands.json. I lock nativi del kernel e SQLite possono delegare gran parte di questa complessità; i filesystem di rete non rientrano nelle garanzie del progetto.

## 06 — Stream, buffer e import/export

### Flussi di dati e memoria

readFile carica l’intero documento in memoria; uno stream trasferisce dati in chunk, spesso rappresentati da Buffer (sequenze di byte). Uno stream non assicura da solo memoria costante: se accumuliamo i chunk per JSON.parse, il consumo resta proporzionale alla dimensione dell’input. NDJSON permette parsing per riga ma non è stato introdotto.

### Backpressure

Quando il produttore è più veloce del consumatore, i dati si accumulano. La backpressure regola il produttore. In Node writable.write(chunk) restituisce false quando occorre sospendere ulteriori scritture (il chunk è stato accettato); drain indica che si può riprendere. highWaterMark è una soglia, non un limite rigido di memoria. pipe e pipeline coordinano il flusso; pipeline gestisce anche gli errori e il cleanup.

```text
Producer → buffer → Consumer
           ↑        ↓
           pausa / drain
```

### Standard stream e composizione

stdin (fd 0), stdout (fd 1), stderr (fd 2) sono i canali convenzionali del processo. La shell collega stdout di un programma a stdin dell’altro attraverso una pipe del kernel. Separare output dati e diagnostica permette di comporre programmi senza contaminare il flusso JSON.

```bash
cmdval export backup.json
cmdval export > backup.json
cmdval import backup.json
cat backup.json | cmdval import   # esempio Unix
```

### Contratto adottato

Import da file o stdin non interattivo, con limite di 10 MiB misurato in byte e corretta decodifica UTF-8 attraverso i confini dei chunk. Leggere e validare tutto prima di acquisire il lock. Dentro la sezione critica leggere lo stato aggiornato, effettuare merge, saltare nomi già presenti e salvare atomicamente. Duplicati interni all’input o dati invalidi causano rifiuto dell’intera importazione; nessuna riscrittura se non ci sono aggiunte. Il report indica conteggi imported/skipped.

Export su stdout produce esclusivamente JSON; su file crea la destinazione in esclusiva, senza sovrascrivere. I percorsi relativi partono da cwd. Un errore di scrittura può lasciare un backup incompleto: limitazione accettata. Anche l’export costruisce il JSON in memoria.

> **Da ricordare:** Ridurre la durata della sezione critica: parsing e validazione di dati esterni prima del lock, verifiche dipendenti dallo stato corrente dentro il lock.

## 07 — Processi figli ed esecuzione

### Avviare un programma o interpretare una stringa

| API | Shell di default | Output |
| --- | --- | --- |
| spawn | No | Stream / stdio configurabile |
| exec | Sì | Buffer con limite |
| execFile | No | Buffer con limite |
| fork | No | Processo Node con canale IPC |

Una shell interpreta operatori come |, &&, redirezioni e variabili. Avviare direttamente un eseguibile con array di argomenti non interpreta questi costrutti. cmdval conserva comandi come stringhe, quindi abbiamo scelto spawn con shell: true e stdio: inherit, senza ricostruire un parser di shell.

```text
cmdval add git-status "git status"
cmdval run git-status

const child = spawn(command, {
  shell: true,
  stdio: "inherit"
});
```

Il processo padre attende la shell figlia, che può avviare altri programmi. La shell usata di default è normalmente /bin/sh su Unix e ComSpec (tipicamente cmd.exe) su Windows, non necessariamente la shell interattiva dell’utente. Il processo figlio eredita cwd e ambiente; stdio: inherit collega i suoi canali a quelli del padre, senza accumulare output in un buffer applicativo.

### Ciclo di vita e segnali

Distinguere errori di avvio (evento error), terminazione ed esito del figlio. cmdval propaga l’exit code della shell. Il report indica inoltro SIGINT e SIGTERM alla shell immediata; gli esiti per segnale vengono mappati a 128 + numero del segnale (esempio SIGINT → 130). Non è garantita la terminazione dei discendenti; Windows ha una semantica dei segnali differente. Non si mantiene alcun lock sullo storage mentre il comando gira.

### Sicurezza e confini di fiducia

shell: true consente intenzionalmente l’esecuzione di testo arbitrario con i privilegi dell’utente. Un backup non attendibile può contenere comandi pericolosi. Soltanto run esegue; add, update, import, get, list e search trattano il contenuto come dati. Non interpoliamo parametri dinamici né aggiungiamo argomenti utente al testo della shell. Questo riduce una superficie di injection ma non offre sandboxing. Ispezionare i comandi importati prima di eseguirli.

> **Da ricordare:** Separare process creation, interpretazione della shell, gestione degli stream ed exit status. Sono responsabilità distinte e trasferibili ad altri runtime.

## 08 — Qualità, packaging e release

### Strategia di testing

node:test e node:assert/strict evitano nuove dipendenze. I test .mjs possono importare il JavaScript compilato in dist, verificando l’artefatto destinato alla distribuzione senza configurazione TypeScript aggiuntiva. npm test deve costruire prima di eseguire i test. Lo svantaggio è la minore type safety dei test rispetto a .ts.

Test unitari e applicativi, integrazione filesystem con home temporanee, invocazioni CLI separate, processi realmente distinti per la concorrenza, pipe reali, fault injection per errori di scrittura e rename, verifica di stderr/stdout ed exit code. Promise.all nello stesso processo non è sufficiente a simulare tutte le race interprocesso.

| Fase | Test riportati | Linee / branch / funzioni |
| --- | --- | --- |
| V1 | 13 | 99,28% / 97,14% / 100% |
| V2.1 | 23 | 99,39% / 97,80% / 100% |
| V2 locking | 37 | 98,27% / 96,18% / 93,75% |
| V3 | 51 | 98,57% / 96,71% / 94,92% |
| V4 | 62 | 98,67% / 96,27% / 95,38% |

Risultati dichiarati da Codex su macOS con Node 22.22.2; zero dipendenze runtime. CI configurata per Ubuntu, macOS e Windows, esiti nativi Windows/Linux da verificare. Coverage misura il codice esercitato, non dimostra l’assenza di bug.

### Distribuzione e versionamento

npm pack --dry-run ispeziona il contenuto; npm pack produce il tarball .tgz, da verificare con installazione locale. Il pacchetto deve includere dist, README e metadata necessari, preservare lo shebang ed escludere sorgenti/test se non necessari. La pipeline di release proposta usa npm ci, build, test e npm pack; associa il tarball a una GitHub Release senza pubblicare su npm.

SemVer: major per breaking changes, minor per funzionalità compatibili, patch per fix compatibili. Le V1–V4 didattiche non implicano quattro major release. Tag annotato = riferimento a un commit più metadata; release = artefatti e note; deployment = installazione di una release. Convenzione scelta: un tag di versione → una release → zero o più deployment. Tag di milestone non-release possibili con naming distinto.

```bash
git tag -n
git push origin main --follow-tags   # se main e tag annotato
git switch --detach v1.0.0          # recupero sorgente
npm install -g ./cmdval-1.0.0.tgz   # rollback artefatto
```

Build once, deploy many: ridistribuire lo stesso artefatto, non ricompilarlo per il rollback. Il rollback del software non ripristina automaticamente i dati. Versione definitiva e workflow release non risultano ancora confermati.

## 09 — Sintesi e domande di ripasso

### Contratto finale della CLI

```text
cmdval add <name> <command>     cmdval list
cmdval get <name>               cmdval update <name> <command>
cmdval delete <name>            cmdval search <query>
cmdval import [path]            cmdval export [path]
cmdval run <name>               --help / --version
```

### Decisioni da saper motivare

| Scelta | Perché / compromesso |
| --- | --- |
| JSON array, zero dipendenze | Semplicità; O(n), memoria proporzionale al documento |
| I/O asincrono | Valore formativo; sync sarebbe adeguato alla CLI |
| Temp + flush + rename | Atomicità e migliore durabilità; non risolve concorrenza |
| Lock cooperativo | Isolamento delle modifiche; recovery manuale dopo crash |
| Import merge, limite 10 MiB | Preserva archivio; niente parsing incrementale |
| spawn con shell e stdio inherit | Supporta operatori shell, output diretto; rischio codice arbitrario |
| Test nativi e tarball versionato | Meno dipendenze, verifiche ripetibili, rollback artefatto |

### Autoverifica (senza quiz obbligatori)

- Perché npm link funziona anche su Windows senza supporto nativo allo shebang?

- Perché una Promise risolta da writeFile non garantisce la durabilità? Che differenza c’è tra fsync del file e della directory?

- Perché rename atomico e I/O sincrono non prevengono il Lost Update?

- Perché wx non è un lock nativo e perché non eliminiamo automaticamente un lock scaduto?

- Perché uno stream non implica memoria costante? Che cosa segnala write() === false?

- Perché validare l’import prima del lock, ma verificare i duplicati con lo storage dentro il lock?

- Quando spawn è preferibile a exec? Cosa cambia con shell: true e stdio: inherit?

- Quali rischi rimangono in caso di crash, esecuzione di discendenti, input non fidato o rollback?

### Chiusura

Non sono previste ulteriori funzionalità. Parametrizzazione avanzata, modalità interattiva, SEA e recovery automatico restano fuori scope. Da completare: review del codice, esiti CI cross-platform, verifica del tag/versione, release e artefatto. Il principio del percorso è delegare l’implementazione a Codex senza delegare comprensione, trade-off e responsabilità delle decisioni.
