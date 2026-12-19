// test-browser.mjs
//
// Prova l'app COME LA VEDE UN BROWSER: avvia un server statico, apre Chrome
// headless, aspetta che la tabella si popoli e interroga il DOM vero.
//
// PERCHE' ESISTE: le prove piu' importanti di questo progetto (la tabella si
// popola? la console e' pulita? cambiare definizione cambia davvero i numeri?)
// non si possono fare senza un browser, perche' i dati li carica sql.js a
// runtime. Questo file era stato riscritto a mano tre volte in altrettante
// sessioni: adesso e' del progetto.
//
// ZERO DIPENDENZE, di proposito. Chrome e' gia' sulla macchina e Node 22 ha
// WebSocket globale, quindi si pilota Chrome via DevTools Protocol senza
// installare niente: --headless=new --remote-debugging-port=N, poi
// PUT /json/new per aprire una scheda, WebSocket, Runtime.evaluate.
//
// USO:  node backend/tests/test-browser.mjs
//       node backend/tests/test-browser.mjs --porta 8123 --vedi
//       node backend/tests/test-browser.mjs --url https://matchuni.it/confronta/
//         --vedi  lascia il browser visibile (utile per guardare cosa succede)
//         --url   prova un sito gia' pubblicato invece della copia locale: le
//                 stesse verifiche valgono in produzione, ed e' il modo di
//                 sapere che il deploy e' andato davvero, non "dovrebbe".

import { spawn } from 'node:child_process';
import { setTimeout as attendi } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';

const RADICE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUBBLICA = path.join(RADICE, 'frontend', 'public');

const argomenti = process.argv.slice(2);
const valoreDi = (nome, predefinito) => {
  const i = argomenti.indexOf(nome);
  return i >= 0 && argomenti[i + 1] ? argomenti[i + 1] : predefinito;
};
const PORTA_HTTP = Number(valoreDi('--porta', '8765'));
const PORTA_CDP = PORTA_HTTP + 1;
const HEADLESS = !argomenti.includes('--vedi');
// Con --url non si avvia nessun server: si prova il sito indicato.
const URL_ESTERNO = valoreDi('--url', null);
const INDIRIZZO = URL_ESTERNO ?? `http://localhost:${PORTA_HTTP}/confronta/index.html`;

const CHROME = ['google-chrome', 'google-chrome-stable', 'chromium'];

let passati = 0;
let falliti = 0;
function verifica(descrizione, condizione, dettaglio) {
  if (condizione) {
    passati++;
    console.log(`PASS ${descrizione}`);
  } else {
    falliti++;
    console.log(`FAIL ${descrizione}${dettaglio ? `  -> ${dettaglio}` : ''}`);
  }
}

// Aspetta che una porta risponda, invece di dormire a caso: un `sleep 2` e'
// tanto lento quanto fragile.
async function aspettaPorta(url, tentativi = 100) {
  for (let i = 0; i < tentativi; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json().catch(() => ({}));
    } catch { /* non ancora in piedi */ }
    await attendi(100);
  }
  throw new Error(`Nessuna risposta da ${url} dopo ${tentativi / 10}s`);
}

// --- Connessione DevTools: una scheda nuova, poi WebSocket su di essa. ---
async function apriScheda(indirizzo) {
  const scheda = await (
    await fetch(`http://127.0.0.1:${PORTA_CDP}/json/new?${encodeURIComponent(indirizzo)}`,
                { method: 'PUT' })
  ).json();
  const ws = new WebSocket(scheda.webSocketDebuggerUrl);
  await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });

  let contatore = 0;
  const inAttesa = new Map();
  const erroriConsole = [];
  ws.onmessage = (evento) => {
    const m = JSON.parse(evento.data);
    if (m.id && inAttesa.has(m.id)) {
      const { ok, ko } = inAttesa.get(m.id);
      inAttesa.delete(m.id);
      m.error ? ko(new Error(m.error.message)) : ok(m.result);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      erroriConsole.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    }
    if (m.method === 'Runtime.exceptionThrown') {
      erroriConsole.push(m.params.exceptionDetails.text ?? 'eccezione');
    }
  };

  const invia = (method, params = {}) =>
    new Promise((ok, ko) => {
      const id = ++contatore;
      inAttesa.set(id, { ok, ko });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await invia('Runtime.enable');

  // Valuta espressioni nella pagina. `await` supportato: molte verifiche
  // devono aspettare che sql.js abbia finito.
  const valuta = async (espressione) => {
    const r = await invia('Runtime.evaluate', {
      expression: espressione,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? 'errore in pagina');
    }
    return r.result.value;
  };

  return { valuta, invia, erroriConsole, chiudi: () => ws.close() };
}

// Aspetta una condizione NELLA pagina (il caricamento del DB non e' istantaneo).
// L'espressione viene incapsulata in un try: nei primi millisecondi il
// documento puo' non esistere ancora, e un null non e' un fallimento, e'
// semplicemente "non ancora". Senza questo il test muore sulla prima
// valutazione invece di aspettare.
async function aspettaInPagina(valuta, espressione, descrizione, tentativi = 200) {
  let ultimoErrore = '';
  for (let i = 0; i < tentativi; i++) {
    try {
      if (await valuta(`(() => { try { return !!(${espressione}); } catch { return false; } })()`)) {
        return true;
      }
    } catch (e) {
      ultimoErrore = e.message;
    }
    await attendi(100);
  }
  throw new Error(`Timeout aspettando: ${descrizione}${ultimoErrore ? ` (${ultimoErrore})` : ''}`);
}

// Legge un .xlsx scritto da js/esporta-xlsx.js: uno zip senza compressione.
// Controlla il CRC di ogni file con zlib (codice di Node, non quello del
// sito) e restituisce le celle del primo foglio come { "B2": valore }.
function leggiXlsx(byte) {
  const file = {};
  const dv = new DataView(byte.buffer, byte.byteOffset, byte.byteLength);
  let p = 0;
  while (dv.getUint32(p, true) === 0x04034b50) {
    const metodo = dv.getUint16(p + 8, true);
    const crc = dv.getUint32(p + 14, true);
    const dimensione = dv.getUint32(p + 18, true);
    const lungNome = dv.getUint16(p + 26, true);
    const lungExtra = dv.getUint16(p + 28, true);
    const nome = new TextDecoder().decode(byte.subarray(p + 30, p + 30 + lungNome));
    const dati = byte.subarray(p + 30 + lungNome + lungExtra, p + 30 + lungNome + lungExtra + dimensione);
    if (metodo !== 0) throw new Error(`${nome}: compresso, atteso senza compressione`);
    if (crc32(dati) !== crc) throw new Error(`${nome}: CRC sbagliato`);
    file[nome] = new TextDecoder().decode(dati);
    p += 30 + lungNome + lungExtra + dimensione;
  }
  const foglio = file['xl/worksheets/sheet1.xml'] ?? '';
  const celle = {};
  const testo = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  for (const m of foglio.matchAll(/<c r="([A-Z]+\d+)"[^>]*?(?: t="inlineStr")?[^>]*>(?:<v>([^<]*)<\/v>|<is><t[^>]*>([^<]*)<\/t><\/is>)<\/c>/g)) {
    celle[m[1]] = m[2] !== undefined ? Number(m[2]) : testo(m[3]);
  }
  return { file: Object.keys(file), celle, fogli: [...(file['xl/workbook.xml'] ?? '').matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]) };
}

async function main() {
  const server = URL_ESTERNO
    ? null
    : spawn('python3', ['-m', 'http.server', String(PORTA_HTTP)], {
        cwd: PUBBLICA, stdio: 'ignore',
      });

  let chrome = null;
  let scheda = null;
  // A fresh Chrome profile on every run, deleted at the end. A profile kept
  // between runs keeps its HTTP cache too, and on 26 Sep 2026 it served a
  // stale config-filtri.js: the test was checking yesterday's code, not
  // today's.
  const PROFILO = mkdtempSync(path.join(tmpdir(), 'almalaurea-test-chrome-'));
  try {
    console.log(`Provo: ${INDIRIZZO}\n`);
    if (server) await aspettaPorta(`http://127.0.0.1:${PORTA_HTTP}/confronta/index.html`).catch(() => {});

    for (const binario of CHROME) {
      try {
        chrome = spawn(binario, [
          HEADLESS ? '--headless=new' : '--new-window',
          `--remote-debugging-port=${PORTA_CDP}`,
          '--no-first-run',
          '--no-default-browser-check',
          `--user-data-dir=${PROFILO}`,
          // Le prove non sono visite: il contatore di GoatCounter non si
          // raggiunge, anche quando si prova matchuni.it (--url).
          '--host-resolver-rules=MAP gc.zgo.at 0.0.0.0, MAP *.goatcounter.com 0.0.0.0',
          'about:blank',
        ], { stdio: 'ignore' });
        break;
      } catch { /* provo il prossimo */ }
    }
    if (!chrome) throw new Error(`Nessun Chrome trovato fra: ${CHROME.join(', ')}`);

    await aspettaPorta(`http://127.0.0.1:${PORTA_CDP}/json/version`);
    scheda = await apriScheda(INDIRIZZO);
    const { valuta, invia } = scheda;

    // Prima che il documento esista, poi che l'app sia effettivamente accesa.
    await aspettaInPagina(valuta, `document.readyState === 'complete'`, 'pagina caricata');
    await aspettaInPagina(valuta,
      `document.getElementById('area-app') &&
       !document.getElementById('area-app').classList.contains('nascosto')`,
      'app visibile (database caricato)');

    // --- 0. Il benvenuto: alla prima visita si', sui link no, poi mai piu' ---
    // Conta come visto appena si apre: chi ricarica non lo rivede.
    // Il profilo di Chrome e' nuovo, quindi questa e' una prima visita vera.
    // Il link si prova PRIMA di chiudere il benvenuto: dopo, il «visto»
    // salvato lo nasconderebbe comunque e la prova non direbbe niente.
    const statoBenvenuto = (v) => v(`({
      striscia: !document.getElementById('clash-benvenuto').hidden,
      aperto: document.getElementById('dlg-benvenuto').open,
      fuoco: document.activeElement?.id,
      testo: document.getElementById('dlg-benvenuto').textContent.replace(/\\s+/g, ' '),
      posta: document.querySelector('#dlg-benvenuto a')?.getAttribute('href'),
    })`);
    const primaVisita = await statoBenvenuto(valuta);
    verifica('prima visita: striscia visibile senza dialogo, testo e contatto conservati',
      !primaVisita.aperto && primaVisita.striscia &&
      primaVisita.testo.includes('progetto indipendente') && primaVisita.testo.includes('Inizia a confrontare') &&
      primaVisita.posta?.startsWith('mailto:info@matchuni.it'), JSON.stringify(primaVisita));
    const apriPronta = async (indirizzo) => {
      const s = await apriScheda(indirizzo);
      await aspettaInPagina(s.valuta,
        `document.readyState === 'complete' && document.getElementById('area-app') && !document.getElementById('area-app').classList.contains('nascosto')`,
        'scheda nuova pronta');
      return s;
    };
    const sulLink = await apriPronta(`${INDIRIZZO}?c=ateneo:70001`);
    const benvenutoLink = await statoBenvenuto(sulLink.valuta);
    sulLink.chiudi();
    verifica('chi arriva da un link al confronto non vede il benvenuto, anche alla prima visita',
      !benvenutoLink.aperto, JSON.stringify(benvenutoLink));
    const dopoInizia = await valuta(`(() => {
      document.getElementById('clash-chi-siamo').click();
      document.getElementById('inizia').click();
      return { aperto: document.getElementById('dlg-benvenuto').open,
               visto: localStorage.getItem('matchuni-benvenuto-visto') };
    })()`);
    const seconda = await apriPronta(INDIRIZZO);
    const benvenutoSeconda = await statoBenvenuto(seconda.valuta);
    verifica('«Inizia a confrontare» lo chiude e alla visita dopo non torna',
      !dopoInizia.aperto && dopoInizia.visto === '1' && !benvenutoSeconda.aperto,
      JSON.stringify({ dopoInizia, benvenutoSeconda }));
    const chiSiamoSeconda = await seconda.valuta(`(() => {
      const link = document.getElementById('piede-chi-siamo');
      const dialogo = document.getElementById('dlg-benvenuto');
      link?.click();
      const aperto = dialogo.open;
      document.getElementById('inizia').click();
      return { link: !!link, aperto, richiuso: !dialogo.open };
    })()`);
    verifica('alla seconda visita la striscia è nascosta e «Chi siamo» nel piede apre il dialogo, che «Inizia a confrontare» richiude',
      !benvenutoSeconda.striscia && chiSiamoSeconda.link && chiSiamoSeconda.aperto && chiSiamoSeconda.richiuso,
      JSON.stringify({ benvenutoSeconda, chiSiamoSeconda }));
    seconda.chiudi();
    // Restore the original tab so requestAnimationFrame runs in later tests.
    await invia('Page.bringToFront');

    // Testata e piede del nuovo stile, conservando fonte e contatti.
    const guidaEPiede = await valuta(`(() => {
      const piede = document.querySelector('.chiusura');
      return {
        titolo: document.querySelector('.c-testa h1')?.textContent,
        guida: document.querySelector('.c-testa p')?.textContent,
        link: [...piede.querySelectorAll('a')].map(a => a.getAttribute('href')),
        licenza: piede.textContent.replace(/\\s+/g, ' ').includes('Riproduzione a fini non commerciali con citazione della fonte.'),
      };
    })()`);
    verifica('testata del confronto, licenza e contatti conservati nel nuovo piede',
      guidaEPiede.titolo.includes('Confronta i dati dei') && guidaEPiede.guida.includes('Dati ufficiali AlmaLaurea') &&
      guidaEPiede.link.includes('#dlg-benvenuto') && guidaEPiede.link.includes('https://github.com/marege08/matchuni') &&
      guidaEPiede.link.some(h => h.startsWith('mailto:info@matchuni.it')) && guidaEPiede.licenza,
      JSON.stringify(guidaEPiede));

    // --- 0a. La vista Base: un voto da 0 a 10 per domanda (js/voto.js) ---
    // All'avvio le colonne sono Marche Politecnica (70001) e Bari (70002),
    // messe a confronto con i 78 atenei. Voti attesi calcolati a parte sul
    // database (definizione ampia), con le stesse regole: rango medio fra gli
    // atenei con almeno 40 rispondenti.
    const votiDi = (griglia) => `(() => {
      const voti = (id) => [...document.querySelectorAll('${griglia} .voti-riga[data-indicatore="' + id + '"] .voto')]
        .map(v => v.querySelector('[data-voto]')?.dataset.voto ?? v.querySelector('[data-motivo]')?.dataset.motivo);
      return Object.fromEntries(['occupati', 'retribuzione', 'primo-lavoro', 'efficacia', 'in-corso', 'rifarebbero']
        .map(id => [id, voti(id)]));
    })()`;
    const visibile = (selettore) =>
      `(() => { const e = document.querySelector(${JSON.stringify(selettore)}); return !!e && e.offsetParent !== null; })()`;
    const base = await valuta(`({
      modo: document.documentElement.dataset.modo,
      voti: ${votiDi('#griglia-voti')},
      votiVisibili: ${visibile('#griglia-voti')},
      sintesiVisibile: ${visibile('#griglia-sintesi')},
      filtriVisibili: ${visibile('#accordion-filtri')},
      paragone: document.getElementById('paragone-voti').textContent,
      frase: document.querySelector('#griglia-voti .voti-riga[data-indicatore="retribuzione"] .voto-frase')?.textContent,
      ultimi: document.querySelectorAll('#griglia-voti .voti-riga[data-indicatore="rifarebbero"] .voto-frase')[1]?.textContent,
    })`);
    verifica('si parte dalla vista Base: voti visibili, sintesi e filtri no',
      base.modo === 'base' && base.votiVisibili && !base.sintesiVisibile && !base.filtriVisibili,
      JSON.stringify({ ...base, voti: undefined }));
    verifica('voti di Marche Politecnica e Bari fra i 78 atenei',
      JSON.stringify(base.voti) === JSON.stringify({
        occupati: ['6', '4'], retribuzione: ['8', '3'], 'primo-lavoro': ['9', '4'],
        efficacia: ['8', '8'], 'in-corso': ['3', '2'], rifarebbero: ['5', '0'],
      }), JSON.stringify(base.voti));
    verifica('il voto e\' la sua frase: «meglio di 8 atenei su 10», e lo 0 «tra gli ultimi atenei»',
      base.frase === 'meglio di 8 atenei su 10' && base.ultimi === 'tra gli ultimi atenei',
      `${base.frase} | ${base.ultimi}`);
    verifica('sotto i voti c\'e\' contro chi sono calcolati, e con quale definizione',
      base.paragone.includes('Gli atenei sono messi a confronto con tutti i 78 atenei.') &&
      base.paragone.includes('definizione ampia'), base.paragone);

    // Il voto ha il colore del semaforo (scelta di Mare, 23 ott 2026): lo 0
    // e' esattamente il rosso del tema, il 9 sta dal lato del verde. Nei due
    // temi, perche' il rosso dello scuro e' un altro.
    const coloriVoto = (tema) => valuta(`(() => {
      document.documentElement.dataset.tema = '${tema}';
      const cifra = (id, i) => document.querySelectorAll(
        '#griglia-voti .voti-riga[data-indicatore="' + id + '"] .voto-cifra')[i];
      // Chrome restituisce i colori di color-mix() in oklab: li si fa disegnare
      // su un pixel e si leggono in sRGB.
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const rgb = (colore) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = colore; ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]; };
      const nove = cifra('primo-lavoro', 0);
      const tacca = nove.parentElement.querySelector('.tacche i.piena');
      return { zero: rgb(getComputedStyle(cifra('rifarebbero', 1)).color), nove: rgb(getComputedStyle(nove).color),
               tacca: rgb(getComputedStyle(tacca).backgroundColor) };
    })()`);
    const vicino = (a, b) => a.every((x, i) => Math.abs(x - b[i]) <= 2);
    const chiaro = await coloriVoto('chiaro');
    const scuro = await coloriVoto('scuro');
    await valuta(`delete document.documentElement.dataset.tema`);
    verifica('voto a semaforo: lo 0 e\' rosso, il 9 verde, tacche dello stesso colore della cifra (chiaro e scuro)',
      vicino(chiaro.zero, [198, 40, 40]) && vicino(scuro.zero, [242, 102, 95]) &&
      chiaro.nove[1] > chiaro.nove[0] && scuro.nove[1] > scuro.nove[0] &&
      vicino(chiaro.tacca, chiaro.nove) && vicino(scuro.tacca, scuro.nove),
      JSON.stringify({ chiaro, scuro }));

    // --- 0b. Le tendine disegnate (js/tendina.js) ---
    // I tre select di ogni colonna restano nella pagina, nascosti, e tengono
    // lo stato; l'utente vede due campi. Si sceglie come farebbe un utente:
    // si apre il campo, si scrive nella ricerca, Invio.
    const campi = await valuta(`[...document.querySelectorAll('.colonna-scheda')]
      .map(c => [...c.querySelectorAll('.tendina-valore')].map(v => v.textContent))`);
    verifica('ogni colonna mostra il suo ateneo e «Tutto l\'ateneo»',
      JSON.stringify(campi) === JSON.stringify([['Marche Politecnica', "Tutto l'ateneo"], ['Bari', "Tutto l'ateneo"]]),
      JSON.stringify(campi));
    const scegliDaUtente = (colonna, campo, testo) => valuta(`(async () => {
      const col = document.querySelectorAll('.colonna-scheda')[${colonna}];
      col.querySelector('.${campo} .tendina-bottone').click();
      const input = col.querySelector('.tendina-cerca input');
      const fuoco = document.activeElement === input;
      input.value = ${JSON.stringify(testo)};
      input.dispatchEvent(new Event('input'));
      const righe = [...col.querySelectorAll('.tendina-lista li[role=option]')].map(li => li.textContent);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await new Promise(r => setTimeout(r, 50));
      return { fuoco, righe, aperta: !!col.querySelector('.tendina'),
               tipo: col.querySelector('.sel-tipo').value, codice: col.querySelector('.sel-codice').value,
               corsoNascosto: col.querySelector('.campo-corso').hidden,
               mostrato: col.querySelector('.campo-entita .tendina-valore').textContent };
    })()`);
    const area = await scegliDaUtente(1, 'campo-entita', 'informatica e tec');
    verifica('cercando «informatica e tec» resta solo l\'area Informatica e Tecnologie ICT, col fuoco nella ricerca',
      area.fuoco && area.righe.length === 1 && area.righe[0].startsWith('Informatica e Tecnologie ICT'),
      JSON.stringify(area.righe));
    verifica('Invio la sceglie: la colonna diventa un\'area e il campo del corso sparisce',
      !area.aperta && area.tipo === 'gruppo' && area.codice === '10' && area.corsoNascosto &&
      area.mostrato === 'Informatica e Tecnologie ICT', JSON.stringify(area));
    const votiArea = await valuta(votiDi('#griglia-voti'));
    verifica('l\'area ICT si confronta con le 15 aree: occupati 8, «rifarebbero» quasi tutti uguali',
      votiArea.occupati[1] === '8' && votiArea['primo-lavoro'][1] === '9' &&
      votiArea.rifarebbero[1] === 'tutti-uguali', JSON.stringify(votiArea));
    const bari = await scegliDaUtente(1, 'campo-entita', 'bari');
    verifica('e si torna a Bari dalla stessa tendina',
      bari.righe[0] === 'Bari' && bari.tipo === 'ateneo' && bari.codice === '70002' && !bari.corsoNascosto,
      JSON.stringify(bari));

    // --- 0c. Il pulsante del tema: inverte quello in uso e lo ricorda ---
    const tema = await valuta(`(() => {
      const fondo = () => getComputedStyle(document.body).backgroundColor;
      const prima = { attivo: document.documentElement.dataset.temaAttivo, fondo: fondo() };
      document.getElementById('tema').click();
      const dopo = { attivo: document.documentElement.dataset.temaAttivo, fondo: fondo(),
                     ricordato: localStorage.getItem('almalaurea-tema') };
      document.getElementById('tema').click();
      return { prima, dopo, ritorno: document.documentElement.dataset.temaAttivo };
    })()`);
    verifica('il pulsante del tema passa allo scuro, lo ricorda, e torna al chiaro',
      tema.prima.attivo === 'chiaro' && tema.dopo.attivo === 'scuro' && tema.dopo.ricordato === 'scuro' &&
      tema.prima.fondo !== tema.dopo.fondo && tema.ritorno === 'chiaro', JSON.stringify(tema));

    // --- 0d. Pro: da qui in poi le prove leggono i valori pubblicati ---
    const completa = await valuta(`(() => {
      document.getElementById('modo').click();
      return { modo: document.documentElement.dataset.modo,
               interruttore: document.getElementById('modo').getAttribute('aria-checked'),
               votiVisibili: ${visibile('#griglia-voti')},
               sintesiVisibile: ${visibile('#griglia-sintesi')},
               filtriVisibili: ${visibile('#accordion-filtri')} };
    })()`);
    verifica('l\'interruttore passa a Completa: sintesi e filtri al posto dei voti',
      completa.modo === 'completa' && completa.interruttore === 'true' && !completa.votiVisibili &&
      completa.sintesiVisibile && completa.filtriVisibili, JSON.stringify(completa));

    // --- 0. All'apertura: le principali scelte, la tabella chiusa ---
    // Le domande principali sono quelle degli indicatori chiave (8, da
    // indicatori-chiave.js); la tabella completa compare solo dopo il primo
    // «Confronta», poi segue da sola ogni modifica.
    const apertura = await valuta(`(() => ({
      scelte: [...document.querySelectorAll('#accordion-filtri input[type=checkbox]')]
        .filter(c => c.checked && !c.closest('label').hidden).map(c => c.id),
      conta: document.getElementById('conta-domande').textContent,
      tabellaNascosta: document.getElementById('risultato').classList.contains('nascosto'),
    }))()`);
    verifica('all\'apertura sono scelte le 8 domande principali',
      apertura.scelte.length === 8 && apertura.scelte.includes('chk-tasso_di_occupazione') &&
      apertura.conta === '8 domande scelte', `${apertura.scelte.length}: ${apertura.conta}`);
    verifica('in Pro la tabella è subito visibile', !apertura.tabellaNascosta);
    await valuta(`(() => { document.getElementById('btn-confronta')?.click(); return true; })()`);
    const dopoConfronta = await valuta(`({
      visibile: !document.getElementById('risultato').classList.contains('nascosto'),
      pulsante: !!document.getElementById('btn-confronta'),
      righe: document.querySelectorAll('#tabella-body tr').length,
    })`);
    verifica('Pro mostra subito la tabella con aggiornamento dal vivo',
      dopoConfronta.visibile && !dopoConfronta.pulsante && dopoConfronta.righe > 8,
      JSON.stringify(dopoConfronta));

    // --- 1. La tabella si popola (con tutte le domande) ---
    await valuta(`(() => { document.getElementById('btn-tutte').click(); return true; })()`);
    const celle = await valuta(`document.querySelectorAll('#tabella-body td').length`);
    verifica('la tabella di confronto si popola', celle > 500, `${celle} celle`);
    const barre = await valuta(`({n: document.querySelectorAll('#tabella-body td.con-barra').length, alti: document.querySelectorAll('#tabella-body td.alto').length})`);
    verifica('percentuali con barrette, senza suggerire che più alto sia migliore', barre.n > 50 && barre.alti === 0, JSON.stringify(barre));

    // --- 1a. Il fumetto dei suggerimenti (js/suggerimento.js) ---
    // Passando sopra una cella il title passa nel fumetto (e il browser tace);
    // uscendo il fumetto sparisce e il title torna dov'era, intatto.
    const fumetto = await valuta(`(async () => {
      const td = document.querySelector('#tabella-body td.cella-valore[title]');
      const titolo = td.title;
      const evento = (tipo) => new PointerEvent(tipo, { pointerType: 'mouse', bubbles: true });
      td.dispatchEvent(evento('pointerover'));
      await new Promise(r => setTimeout(r, 400));
      const bolla = document.getElementById('suggerimento');
      const durante = { visibile: !bolla.hidden,
        testo: [...bolla.children].map(c => c.textContent).join('\\n'),
        titolo: td.getAttribute('title'), cursore: getComputedStyle(td).cursor };
      td.dispatchEvent(evento('pointerout'));
      return { titolo, durante, dopo: { visibile: !bolla.hidden, titolo: td.getAttribute('title') } };
    })()`);
    verifica('passando sopra una cella compare il fumetto col suo testo, senza tooltip del browser ne\' cursore a punto interrogativo',
      fumetto.durante.visibile && fumetto.durante.testo === fumetto.titolo && fumetto.titolo !== '' &&
      fumetto.durante.titolo === null && fumetto.durante.cursore !== 'help', JSON.stringify(fumetto.durante));
    verifica('uscendo il fumetto sparisce e il title torna al suo posto',
      !fumetto.dopo.visibile && fumetto.dopo.titolo === fumetto.titolo, JSON.stringify(fumetto.dopo));

    // --- 1b. La sintesi «In sintesi» legge gli stessi dati della tabella ---
    // All'avvio le colonne sono Marche Politecnica (70001) e Bari (70002).
    // «Tasso di occupazione › Totale» vale 64,6 e 59,7; la retribuzione di
    // Bari 1.304 euro (definizione ampia).
    const sintesi = await valuta(`(() => {
      const righe = [...document.querySelectorAll('#griglia-sintesi .paragone-riga[data-indicatore]')];
      const valori = (id) => [...document.querySelectorAll(
        '#griglia-sintesi .paragone-riga[data-indicatore="' + id + '"] .paragone-numero')].map(v => v.textContent);
      return { righe: righe.length,
               occupati: valori('occupati'), retribuzione: valori('retribuzione'),
               domanda: document.querySelector('#griglia-sintesi .paragone-riga[data-indicatore="occupati"] .paragone-domanda')?.textContent };
    })()`);
    verifica('la sintesi mostra 6 righe', sintesi.righe === 6, `${sintesi.righe} righe`);
    verifica('«Quanti lavorano»: 64,6% Marche Politecnica, 59,7% Bari',
      sintesi.occupati[0] === '64,6%' && sintesi.occupati[1] === '59,7%', sintesi.occupati.join(' | '));
    verifica('«Quanto si guadagna»: Bari 1.304 €',
      sintesi.retribuzione[1] === '1.304 €', sintesi.retribuzione.join(' | '));
    verifica('sotto il titolo c\'e\' il nome esatto della domanda AlmaLaurea',
      sintesi.domanda === 'Tasso di occupazione › Totale', String(sintesi.domanda));

    // --- 2. Le macro-categorie sono quelle attese ---
    const macro = await valuta(
      `[...document.querySelectorAll('#accordion-filtri details')]
         .filter(d => !d.hidden)
         .map(d => d.querySelector('summary span').textContent)`);
    verifica('«Dopo la Laurea» compare fra i filtri',
      macro.includes('Dopo la laurea: magistrale e formazione'), macro.join(' | '));
    // I giudizi sull'universita' (sezione 7 del profilo) hanno un gruppo loro,
    // subito dopo «Successo e Percorso», e non stanno piu' sotto il lavoro.
    verifica('il lavoro viene prima e i giudizi sul corso hanno un gruppo proprio',
      macro[0] === 'Trovano lavoro?' && macro.includes("Com'è studiarci"), macro.join(' | '));

    // --- 3. Il selettore di definizione c'e' ed e' popolato ---
    const sel = await valuta(`(() => {
      const r = document.getElementById('riquadro-definizione');
      const s = document.getElementById('sel-definizione');
      return { visibile: !r.classList.contains('nascosto'),
               opzioni: [...s.options].map(o => o.value),
               scelta: s.value,
               nota: document.getElementById('nota-definizione').textContent };
    })()`);
    verifica('il selettore di definizione e\' visibile', sel.visibile);
    verifica('offre ampia e restrittiva',
      sel.opzioni.includes('ampia') && sel.opzioni.includes('restrittiva'),
      sel.opzioni.join(','));
    verifica('parte dalla definizione ampia, come il sito AlmaLaurea',
      sel.scelta === 'ampia', sel.scelta);
    verifica('la nota spiega la definizione scelta',
      sel.nota.includes('anche di formazione'), sel.nota.slice(0, 60));


    // Le domande solo-corso (soloCorso in config-filtri.js): la casella e le
    // righe della tabella, lette dal DOM. La riga si cerca per etichetta
    // esatta; «Lavorano e sono iscritti...» esiste solo in quella domanda.
    const RIGA_SOLO_CORSO = 'Lavorano e sono iscritti ad una laurea di secondo livello';
    const statoSoloCorso = () => valuta(`(() => {
      const chk = document.getElementById('chk-condizione_occupazionale_e_formativa');
      const riga = [...document.querySelectorAll('#tabella-body tr')]
        .find(tr => (tr.cells[0]?.title || tr.cells[0]?.textContent.trim()) === ${JSON.stringify(RIGA_SOLO_CORSO)});
      return { casella: !!chk, visibile: !!chk && !chk.closest('label').hidden,
               celle: riga ? [...riga.cells].slice(1).map(td => td.textContent.trim()) : null,
               titolo: riga ? riga.cells[riga.cells.length - 1].title : '',
               nota: document.getElementById('nota-definizione').textContent };
    })()`);

    // --- 3b. Senza colonne corso le domande solo-corso non si vedono ---
    const senzaCorsi = await statoSoloCorso();
    verifica('senza colonne corso le domande solo-corso restano nascoste',
      senzaCorsi.casella && !senzaCorsi.visibile && senzaCorsi.celle === null,
      JSON.stringify(senzaCorsi).slice(0, 120));
    verifica('la nota della definizione non conta le domande solo-corso',
      senzaCorsi.nota.includes('delle 22 domande'), senzaCorsi.nota.slice(-90));

    // --- 4. Cambiare definizione cambia le domande consultabili ---
    const primaDelCambio = await valuta(`(() => {
      const vis = [...document.querySelectorAll('#accordion-filtri .voce-checkbox')]
        .filter(l => !l.hidden).map(l => l.title || l.textContent);
      return { quante: vis.length, ha: vis.some(t => t.includes('Ricerca del lavoro')) };
    })()`);
    verifica('con ampia si vede «Ricerca del lavoro»', primaDelCambio.ha);

    await valuta(`(() => {
      const s = document.getElementById('sel-definizione');
      s.value = 'restrittiva';
      s.dispatchEvent(new Event('change'));
      return true;
    })()`);
    await attendi(300);

    const dopoIlCambio = await valuta(`(() => {
      const vis = [...document.querySelectorAll('#accordion-filtri .voce-checkbox')]
        .filter(l => !l.hidden).map(l => l.title || l.textContent);
      return { quante: vis.length,
               haRicerca: vis.some(t => t.includes('Ricerca del lavoro')),
               haCondizione: vis.some(t => t.includes('Condizione occupazionale')) };
    })()`);
    verifica('con restrittiva «Ricerca del lavoro» sparisce', !dopoIlCambio.haRicerca);
    verifica('con restrittiva compare «Condizione occupazionale»', dopoIlCambio.haCondizione);
    verifica('il numero di domande consultabili resta lo stesso',
      primaDelCambio.quante === dopoIlCambio.quante,
      `${primaDelCambio.quante} vs ${dopoIlCambio.quante}`);

    // --- 5. E cambia davvero i NUMERI (la ragione di tutto il lavoro) ---
    // "Non hanno mai lavorato dopo la laurea" vale 29,4 con la definizione
    // ampia e 35,7 con la restrittiva: sei punti di differenza. Se le due
    // scelte dessero lo stesso numero, il filtro non starebbe funzionando.
    const testoTabella = async () =>
      valuta(`document.getElementById('tabella-body').textContent`);
    const conRestrittiva = await testoTabella();
    await valuta(`(() => {
      const s = document.getElementById('sel-definizione');
      s.value = 'ampia'; s.dispatchEvent(new Event('change')); return true;
    })()`);
    await attendi(300);
    const conAmpia = await testoTabella();
    verifica('le due definizioni producono tabelle diverse',
      conRestrittiva !== conAmpia);

    // --- 5b. Il numero preciso, non solo "sono diverse" ---
    // A Bari (prima colonna all'avvio) "Non hanno mai lavorato dopo la laurea"
    // vale 29,4 con la definizione ampia e 35,7 con la restrittiva. E' il caso
    // che ha dimostrato che la colonna `definizione` serviva: se la pagina
    // mostrasse lo stesso numero con entrambe, il filtro non funzionerebbe.
    // La prima colonna all'avvio e' il primo ateneo in ordine di codice
    // (70001), non Bari: la si punta esplicitamente, altrimenti il test
    // verificherebbe numeri di un ateneo qualsiasi.
    await valuta(`(() => {
      const sel = document.querySelector('.colonna-scheda').querySelectorAll('select')[1];
      sel.value = '70002';
      sel.dispatchEvent(new Event('change'));
      return sel.value;
    })()`);
    await attendi(300);

    const valoreDellaRiga = (etichetta) => valuta(`(() => {
      const righe = [...document.querySelectorAll('#tabella-body tr')];
      const r = righe.find(tr => (tr.cells[0]?.title || tr.cells[0]?.textContent.trim()) === ${JSON.stringify(etichetta)});
      return r ? r.cells[1].textContent.trim().replace(/%$/, '') : null;
    })()`);
    const ETICHETTA = 'Non hanno mai lavorato dopo la laurea';
    const ampiaValore = await valoreDellaRiga(ETICHETTA);
    verifica('con ampia il valore di Bari e\' 29,4',
      ampiaValore === '29,4', String(ampiaValore));
    await valuta(`(() => {
      const s = document.getElementById('sel-definizione');
      s.value = 'restrittiva'; s.dispatchEvent(new Event('change')); return true;
    })()`);
    await attendi(300);
    const restrittivaValore = await valoreDellaRiga(ETICHETTA);
    verifica('con restrittiva lo stesso valore diventa 35,7',
      restrittivaValore === '35,7', String(restrittivaValore));

    // --- 6. Numerosita' per indagine nell'intestazione ---
    const intestazione = await valuta(
      `document.getElementById('tabella-head').textContent`);
    verifica('l\'intestazione mostra anche gli intervistati di occupazione',
      intestazione.includes('intervistati'), intestazione.slice(0, 90));

    // --- 7. I corsi si caricano un ateneo alla volta (js/db-corsi.js) ---
    // Si importa lo stesso modulo che usa la pagina (stesso URL, quindi stessa
    // istanza e stessa cache), e si contano i download veri dalla lista delle
    // risorse del browser invece di fidarsi di quello che dice il modulo.
    const scaricatiCorsi = () => valuta(
      `performance.getEntriesByType('resource')
         .filter(r => r.name.includes('/corsi/'))
         .map(r => r.name.split('/').pop())`);
    const allAvvio = await scaricatiCorsi();
    verifica('all\'avvio non si scarica nessun database dei corsi',
      allAvvio.length === 0, allAvvio.join(','));

    const corsi = await valuta(`(async () => {
      const m = await import('../js/db-corsi.js');
      const db = await m.caricaAteneoCorsi('70026');
      const [righe, quanti] = db.exec(
        'SELECT COUNT(*), COUNT(DISTINCT corso) FROM dati')[0].values[0];
      const ancora = await m.caricaAteneoCorsi('70026');
      const [a, b] = await Promise.all([
        m.caricaAteneoCorsi('70303'), m.caricaAteneoCorsi('70303')]);
      const rifiutato = await m.caricaAteneoCorsi('../almalaurea')
        .then(() => '', (e) => e.message);
      // Sei atenei in memoria, poi si libera tenendo Sapienza «in uso» anche
      // se e' la meno usata di recente: deve restare aperta.
      for (const c of ['70121', '70145', '70147', '70141']) await m.caricaAteneoCorsi(c);
      m.liberaAteneiNonUsati(['70026']);
      const inMemoria = m.ateneiInMemoria();
      const [ancoraViva] = db.exec('SELECT COUNT(*) FROM dati')[0].values[0];
      return { righe, quanti, stessa: db === ancora, condiviso: a === b,
               rifiutato, inMemoria, ancoraViva, max: m.MAX_ATENEI_APERTI };
    })()`);
    // 133 triennali e 17 corsi a ciclo unico, nello stesso file dell'ateneo.
    verifica('Sapienza carica 76.027 righe su 150 corsi',
      corsi.righe === 76027 && corsi.quanti === 150, `${corsi.righe} righe, ${corsi.quanti} corsi`);
    const dopo = await scaricatiCorsi();
    verifica('il secondo caricamento dello stesso ateneo non riscarica',
      corsi.stessa && dopo.filter((f) => f === '70026.sqlite').length === 1, dopo.join(','));
    verifica('due richieste contemporanee fanno un solo download',
      corsi.condiviso && dopo.filter((f) => f === '70303.sqlite').length === 1, dopo.join(','));
    verifica('un codice ateneo falso viene rifiutato senza scaricare niente',
      corsi.rifiutato.includes('sconosciuto') && !dopo.some((f) => f.includes('almalaurea')),
      corsi.rifiutato);
    verifica('liberando la memoria restano al massimo 4 atenei, e mai quello in uso',
      corsi.inMemoria.length === corsi.max && corsi.inMemoria.includes('70026') &&
        corsi.ancoraViva === 76027,
      corsi.inMemoria.join(','));

    // --- 7b. Le magistrali hanno file a parte (corsi-magistrali/) ---
    // Si scaricano solo quando servono: fin qui, con sei atenei di triennali
    // aperti, nessun file delle magistrali deve essere arrivato.
    const scaricateMagistrali = () => valuta(
      `performance.getEntriesByType('resource')
         .filter(r => r.name.includes('/corsi-magistrali/'))
         .map(r => r.name.split('/').pop())`);
    const magistraliPrima = await scaricateMagistrali();
    verifica('aprire le triennali non scarica nessun file delle magistrali',
      magistraliPrima.length === 0, magistraliPrima.join(','));
    // Il corso interateneo 0580107307100001 (Scienze e tecnologie alimentari,
    // LM-70) ha lo stesso codice alla Sapienza e alla Tuscia e una scheda per
    // ateneo: «rifarebbero» 51,9 alla Sapienza e 75,0 alla Tuscia. La domanda
    // si cerca con l'etichetta delle triennali, che prepara_db_sito.py
    // --magistrali ha messo al posto di «...al corso di laurea magistrale?».
    const mag = await valuta(`(async () => {
      const m = await import('../js/db-corsi.js');
      const db = await m.caricaAteneoCorsi('70026', 'magistrali');
      const [righe, quanti] = db.exec(
        'SELECT COUNT(*), COUNT(DISTINCT corso) FROM dati')[0].values[0];
      const tipi = db.exec('SELECT DISTINCT tipo_corso FROM dati')[0].values.flat();
      const triennali = await m.caricaAteneoCorsi('70026');
      const rifarebbero = (d) => d.exec(
        "SELECT valore_raw FROM dati WHERE corso = '0580107307100001' " +
        "AND categoria = 'Si iscriverebbero di nuovo all''università? (%)' " +
        "AND indicatore = 'Sì, allo stesso corso dell''Ateneo'")[0]?.values[0][0] ?? null;
      const tuscia = await m.caricaAteneoCorsi('70035', 'magistrali');
      const vecchia = db.exec("SELECT COUNT(*) FROM dati WHERE categoria LIKE '%corso di laurea magistrale%'")[0].values[0][0];
      const rifiutata = await m.caricaAteneoCorsi('70026', 'dottorati').then(() => '', (e) => e.message);
      return { righe, quanti, tipi, separato: db !== triennali,
               pronta: m.ateneoCaricato('70026', 'magistrali') === db,
               chiave: m.chiaveAteneo('70026', 'magistrali'),
               sapienza: rifarebbero(db), tuscia: rifarebbero(tuscia), vecchia, rifiutata,
               inMemoria: m.ateneiInMemoria() };
    })()`);
    verifica('le magistrali della Sapienza: 64.616 righe su 128 corsi, tutte LS, in un database separato',
      mag.righe === 64616 && mag.quanti === 128 && JSON.stringify(mag.tipi) === '["LS"]' &&
        mag.separato && mag.pronta && mag.chiave === 'magistrali:70026' &&
        mag.inMemoria.includes('magistrali:70026') && mag.inMemoria.includes('70026'),
      JSON.stringify(mag));
    const magistraliDopo = await scaricateMagistrali();
    verifica('le magistrali arrivano da corsi-magistrali/, un file per ateneo',
      magistraliDopo.filter((f) => f === '70026.sqlite').length === 1 &&
        magistraliDopo.filter((f) => f === '70035.sqlite').length === 1, magistraliDopo.join(','));
    verifica('corso interateneo: Sapienza e Tuscia leggono ognuna la sua scheda, con l\'etichetta delle triennali',
      mag.sapienza === '51,9' && mag.tuscia === '75,0' && mag.vecchia === 0,
      JSON.stringify({ sapienza: mag.sapienza, tuscia: mag.tuscia, vecchia: mag.vecchia }));
    verifica('una fonte dei corsi inventata viene rifiutata', mag.rifiutata.includes('sconosciuta'), mag.rifiutata);

    // --- 8. I nomi dei corsi (js/nomi-corso.js) ---
    // La copertura 1:1 contro i database la verifica il generatore
    // (tools/genera_nomi_corso.py --check); qui si controlla che il modulo
    // pubblicato si carichi nel browser e dica le cose giuste.
    const nomi = await valuta(`(async () => {
      const { NOMI_CORSO, MAGISTRALI } = await import('../js/nomi-corso.js');
      const { NOMI_ATENEO } = await import('../js/nomi-ateneo.js');
      const atenei = Object.keys(NOMI_CORSO);
      return {
        atenei: atenei.length,
        soloAteneiVeri: atenei.every((a) => a in NOMI_ATENEO),
        corsi: atenei.reduce((n, a) => n + Object.keys(NOMI_CORSO[a]).length, 0),
        acsai: NOMI_CORSO['70026']?.['0580106203100003'] ?? null,
        magistrali: MAGISTRALI.size,
        meccanica: NOMI_CORSO['70026']?.['0580107303400001'] ?? null,
      };
    })()`);
    verifica('i nomi coprono 78 atenei, tutti veri',
      nomi.atenei === 78 && nomi.soloAteneiVeri, `${nomi.atenei} atenei`);
    verifica('i nomi coprono 5.461 corsi (2.607 triennali, 405 a ciclo unico, 2.449 magistrali)', nomi.corsi === 5461, `${nomi.corsi} corsi`);
    verifica('MAGISTRALI ha 2.448 codici (l\'interateneo Sapienza-Tuscia conta una volta) e la meccanica LM-33 ha il suo nome',
      nomi.magistrali === 2448 && nomi.meccanica === 'ingegneria meccanica (LM-33)', JSON.stringify(nomi));
    verifica('ACSAI ha il suo nome sotto Sapienza',
      String(nomi.acsai).startsWith('applied computer science and artificial intelligence'),
      String(nomi.acsai));

    // --- 9. Una colonna di tipo corso, scelta dai menu come farebbe un utente ---
    // La prima colonna diventa ACSAI (Sapienza). E' il caso che giustifica la
    // soglia: profilo su 52 compilatori (sopra 40), occupazione su 22
    // intervistati (sotto). Sapienza e' gia' in memoria dalla sezione 7.
    const scegliNellaPrimaColonna = (classe, valore) => valuta(`(() => {
      const s = document.querySelector('.colonna-scheda .${classe}');
      s.value = ${JSON.stringify(valore)};
      s.dispatchEvent(new Event('change'));
      return s.value;
    })()`);
    const testaPrimaColonna = () =>
      valuta(`document.querySelectorAll('#tabella-head th')[1].textContent`);
    const aspettaTesta = (testo, descrizione) => aspettaInPagina(valuta,
      `document.querySelectorAll('#tabella-head th')[1].textContent.toLowerCase().includes(${JSON.stringify(testo.toLowerCase())}) &&
       !document.querySelectorAll('#tabella-head th')[1].textContent.includes('caricamento')`,
      descrizione);

    await scegliNellaPrimaColonna('sel-tipo', 'corso');
    await scegliNellaPrimaColonna('sel-codice', '70026');
    await scegliNellaPrimaColonna('sel-corso', '0580106203100003');
    await aspettaTesta('applied computer science', 'colonna ACSAI caricata');
    const testaAcsai = await testaPrimaColonna();
    verifica('la colonna corso porta il nome del corso e il suo ateneo',
      testaAcsai.toLowerCase().includes('applied computer science') && testaAcsai.includes('Roma Sapienza'),
      testaAcsai.slice(0, 120));

    // Le celle della prima colonna, divise per indagine leggendo il tooltip,
    // che nomina l'indagine su cui si basa ogni valore.
    const celleAcsai = () => valuta(`(() => {
      const celle = [...document.querySelectorAll('#tabella-body tr')]
        .map(tr => tr.cells[1]).filter(td => td && td.title);
      const di = (indagine) => celle.filter(td => td.title.includes('(indagine ' + indagine + ')'));
      const piccole = (lista) => lista.filter(td => td.classList.contains('cella-campione-piccolo')).length;
      const occ = di('occupazione'), pro = di('profilo');
      const numeri = (lista) => lista.filter(td => td.classList.contains('cella-valore'));
      return { conValore: celle.filter(td => td.classList.contains('cella-valore')).length,
               occ: numeri(occ).length, occPiccole: piccole(numeri(occ)),
               noteSegnate: piccole(occ.filter(td => td.classList.contains('cella-nota'))),
               pro: pro.length, proPiccole: piccole(pro),
               testo: celle.map(td => td.textContent).join('|'),
               legenda: !document.getElementById('legenda-campione').classList.contains('nascosto') };
    })()`);
    const acsai = await celleAcsai();
    verifica('le celle di ACSAI si riempiono di valori', acsai.conValore > 100,
      `${acsai.conValore} celle con valore`);
    // Il segno vale per i numeri: una nota al posto del numero non lo porta.
    verifica('occupazione di ACSAI (22 intervistati): ogni numero segnato come campione piccolo, nessuna nota',
      acsai.occ > 0 && acsai.occPiccole === acsai.occ && acsai.noteSegnate === 0,
      `${acsai.occPiccole}/${acsai.occ} numeri, ${acsai.noteSegnate} note segnate`);
    verifica('profilo di ACSAI (52 compilatori) mai segnato',
      acsai.pro > 0 && acsai.proPiccole === 0, `${acsai.proPiccole}/${acsai.pro}`);
    verifica('la legenda del campione piccolo compare', acsai.legenda);

    // --- 9a. Una colonna corso non rompe l'impaginazione ---
    // Il nome del corso arriva a 187 caratteri. Su una riga sola, nel rilievo
    // del 26 set 2026, spingeva la seconda colonna fuori dal riquadro della
    // tabella (desktop), e i tre menu in fila allargavano la pagina a 816 px
    // su un telefono da 390. Finestra fissata, poi restituita com'era.
    const finestra = async (larghezza, mobile) => {
      await invia('Emulation.setDeviceMetricsOverride',
        { width: larghezza, height: 900, deviceScaleFactor: 1, mobile });
      await attendi(300);
    };
    await finestra(1400, false);
    const larghezze = await valuta(`(() => {
      const sc = document.querySelector('.scroll-tabella');
      return { colonne: document.querySelectorAll('#tabella-head th').length - 1,
               tabella: sc.scrollWidth, riquadro: sc.clientWidth };
    })()`);
    verifica('su desktop le colonne del confronto stanno tutte nel riquadro',
      larghezze.colonne >= 2 && larghezze.tabella <= larghezze.riquadro,
      `${larghezze.colonne} colonne, tabella ${larghezze.tabella} px su ${larghezze.riquadro}`);
    await finestra(390, true);
    const pagina = await valuta(`[document.documentElement.scrollWidth, innerWidth]`);
    verifica('su un telefono da 390 px la pagina non si allarga',
      pagina[0] <= 390 && pagina[1] <= 390, `pagina ${pagina[0]} px, finestra ${pagina[1]}`);
    // Lo stesso in Base, con la tendina del corso aperta (nomi fino a 187
    // caratteri), e Feedback diventa un bottone tondo in basso a destra.
    // Sul telefono le tendine stanno nel pop-up della colonna: si apre il
    // primo gettone, poi la tendina del corso, e si misura un pannello vero
    // (un pannello nascosto misurerebbe 0 e passerebbe senza provare niente).
    const telefonoBase = await valuta(`(() => {
      document.getElementById('etichetta-base').click();
      document.querySelector('.gettone').click();
      document.querySelector('#dlg-colonna .campo-corso .tendina-bottone').click();
      const pannello = document.querySelector('.tendina').getBoundingClientRect();
      const nav = document.querySelector('.navigazione');
      const r = document.getElementById('feedback').getBoundingClientRect();
      const esito = { pagina: document.documentElement.scrollWidth, tendina: [Math.round(pannello.left), Math.round(pannello.right)],
                      larga: Math.round(pannello.width),
                      navFissa: getComputedStyle(nav).position === 'fixed', fbBasso: Math.round(innerHeight - r.bottom),
                      fbDestra: Math.round(innerWidth - r.right), fbLato: [Math.round(r.width), Math.round(r.height)] };
      document.querySelector('.tendina-cerca input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.getElementById('fatto-colonna').click();
      document.getElementById('etichetta-completa').click();
      return esito;
    })()`);
    verifica('su un telefono, in Base con la tendina aperta, niente si allarga e Feedback e\' un tondo in basso a destra',
      telefonoBase.pagina <= 390 && telefonoBase.larga > 200 && telefonoBase.tendina[0] >= 0 && telefonoBase.tendina[1] <= 390 &&
      telefonoBase.navFissa && telefonoBase.fbBasso >= 8 && telefonoBase.fbBasso <= 40 &&
      telefonoBase.fbDestra >= 8 && telefonoBase.fbDestra <= 40 &&
      telefonoBase.fbLato[0] >= 44 && telefonoBase.fbLato[0] === telefonoBase.fbLato[1],
      JSON.stringify(telefonoBase));

    // --- 9a-tel. Gettoni e pop-up della colonna, sul telefono ---
    // Un gettone per colonna con la sigla (ACSAI e' un corso della Sapienza:
    // SAP, e sotto il nome del corso), piu' quello per aggiungere; le schede
    // delle colonne non si vedono; Feedback si', l'AI e il tab Confronto no.
    await attendi(200);
    const gettoni = await valuta(`(() => {
      const g = [...document.querySelectorAll('#gettoni .gettone:not(.gettone-aggiungi)')];
      const visibile = (x) => !!x && getComputedStyle(x).display !== 'none' && x.getBoundingClientRect().width > 0;
      return { n: g.length, colonne: document.querySelectorAll('.colonna-scheda').length,
               sigle: g.map((x) => x.querySelector('.gettone-cerchio').textContent),
               nota: g[0]?.querySelector('.gettone-nota').textContent,
               aggiungi: !!document.querySelector('#gettoni .gettone-aggiungi'),
               schede: visibile(document.querySelector('.colonne-riga')),
               ai: visibile(document.getElementById('apri-ai')),
               confronto: !!document.getElementById('tab-confronto'),
               feedback: visibile(document.getElementById('feedback')) &&
                 document.getElementById('feedback').getAttribute('href').startsWith('mailto:info@matchuni.it') };
    })()`);
    verifica('sul telefono un gettone per colonna con la sigla, schede nascoste, solo Feedback fra gli strumenti',
      gettoni.n === gettoni.colonne && gettoni.n >= 2 && gettoni.sigle[0] === 'SAP' && /informatica|computer/i.test(gettoni.nota) &&
      gettoni.aggiungi && !gettoni.schede && !gettoni.ai && !gettoni.confronto && gettoni.feedback, JSON.stringify(gettoni));

    // Toccare un gettone apre la SUA colonna nel pop-up; «Fatto» la rimette
    // al suo posto fra le altre, nello stesso ordine.
    // L'evento «close» del dialog arriva dopo close(): si aspetta un attimo
    // prima di rileggere l'ordine.
    const popUp = await valuta(`(async () => {
      const ordine = () => [...document.querySelectorAll('#colonne-schede .colonna-scheda')].map((b) => b.dataset.id);
      const prima = ordine();
      document.querySelectorAll('#gettoni .gettone')[1].click();
      const d = document.getElementById('dlg-colonna');
      const dentro = d.open && d.querySelector('.colonna-scheda')?.dataset.id === prima[1];
      document.getElementById('fatto-colonna').click();
      await new Promise((r) => setTimeout(r, 100));
      return { dentro, chiuso: !d.open, stessoOrdine: JSON.stringify(ordine()) === JSON.stringify(prima) };
    })()`);
    verifica('il gettone apre la sua colonna nel pop-up, e «Fatto» la rimette al suo posto',
      popUp.dentro && popUp.chiuso && popUp.stessoOrdine, JSON.stringify(popUp));

    // Aggiungere dal telefono apre il pop-up su un campo VUOTO, con la lista
    // chiusa e nessuna colonna ancora creata: chiuderlo cosi' non aggiunge
    // niente. La colonna nasce solo scegliendo (Roma Tre, gettone RM3);
    // toglierla dal pop-up lo chiude e riporta le colonne di prima.
    const daTelefono = await valuta(`(async () => {
      const aspetta = (ms) => new Promise((r) => setTimeout(r, ms));
      const conta = () => document.querySelectorAll('.colonna-scheda').length;
      const d = document.getElementById('dlg-colonna');
      const prima = conta();
      document.getElementById('btn-aggiungi-uni').click();
      const vuoto = { aperto: d.open, colonne: conta(), campoVuoto: !!d.querySelector('.colonna-nuova'),
                      testo: d.querySelector('.colonna-nuova .tendina-valore')?.textContent,
                      listaChiusa: !d.querySelector('.tendina') };
      document.getElementById('fatto-colonna').click();
      await aspetta(100);
      const annullato = { colonne: conta(), chiuso: !d.open, avanzi: !!document.querySelector('.colonna-nuova') };
      document.getElementById('btn-aggiungi-uni').click();
      d.querySelector('.colonna-nuova .tendina-bottone').click();
      const voce = [...d.querySelectorAll('.tendina-lista li[role="option"]')].find((li) => li.textContent.trim() === 'Roma Tre');
      voce?.click();
      await aspetta(100);
      const scelta = { colonne: conta(), aperto: d.open, scheda: !!d.querySelector('.colonna-scheda .campo-corso'),
                       sigla: [...document.querySelectorAll('#gettoni .gettone-cerchio')].map((g) => g.textContent).includes('RM3') };
      d.querySelector('.rimuovi-colonna').click();
      await aspetta(100);
      return { prima, vuoto, annullato, scelta, dopo: conta(), chiuso: !d.open };
    })()`);
    verifica('dal telefono «+ UNI» apre un campo vuoto senza lista; la colonna nasce solo scegliendo, e si toglie dal pop-up',
      daTelefono.vuoto.aperto && daTelefono.vuoto.colonne === daTelefono.prima && daTelefono.vuoto.campoVuoto &&
      daTelefono.vuoto.testo === "Scegli un ateneo o un'area" && daTelefono.vuoto.listaChiusa &&
      daTelefono.annullato.colonne === daTelefono.prima && daTelefono.annullato.chiuso && !daTelefono.annullato.avanzi &&
      daTelefono.scelta.colonne === daTelefono.prima + 1 && daTelefono.scelta.aperto && daTelefono.scelta.scheda && daTelefono.scelta.sigla &&
      daTelefono.dopo === daTelefono.prima && daTelefono.chiuso, JSON.stringify(daTelefono));

    // Su uno schermo touch aprire una tendina non mette il cursore nel campo
    // Cerca, che farebbe salire la tastiera sopra la lista: lo prende solo
    // toccandolo. Col mouse invece si scrive subito.
    const fuocoCerca = `(() => {
      const d = document.getElementById('dlg-colonna');
      document.getElementById('btn-aggiungi-uni').click();
      d.querySelector('.colonna-nuova .tendina-bottone').click();
      const input = d.querySelector('.tendina-cerca input');
      const r = { lista: !!input, cursore: document.activeElement === input, touch: matchMedia('(pointer: coarse)').matches };
      document.getElementById('fatto-colonna').click();
      return r;
    })()`;
    const colMouse = await valuta(fuocoCerca);
    await invia('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const colDito = await valuta(fuocoCerca);
    await invia('Emulation.setTouchEmulationEnabled', { enabled: false });
    verifica('col dito la tendina si apre senza tastiera, col mouse il cursore va subito in Cerca',
      colMouse.lista && colMouse.cursore && !colMouse.touch && colDito.lista && !colDito.cursore && colDito.touch,
      JSON.stringify({ colMouse, colDito }));

    // Su desktop le colonne stanno centrate come gruppo, e il titolo «Colonna
    // N» ha il colore del suo segno.
    await finestra(1400, false);
    const centrate = await valuta(`(() => {
      const riga = document.querySelector('.colonne-riga').getBoundingClientRect();
      const pezzi = [...document.querySelectorAll('.colonne-riga .colonna-scheda, .colonne-riga .aggiungi')].filter(x => x.offsetParent !== null).map((x) => x.getBoundingClientRect());
      const sinistra = Math.min(...pezzi.map((r) => r.left)) - riga.left;
      const destra = riga.right - Math.max(...pezzi.map((r) => r.right));
      const box = document.querySelectorAll('.colonna-scheda')[1];
      return { sinistra: Math.round(sinistra), destra: Math.round(destra),
               titolo: getComputedStyle(box.querySelector('.numero-colonna')).color,
               segno: getComputedStyle(box.querySelector('.segno')).color };
    })()`);
    verifica('su desktop le colonne restano nel riquadro e il titolo ha il colore del segno',
      centrate.sinistra >= -1 && centrate.destra >= -1 && centrate.titolo === centrate.segno,
      JSON.stringify(centrate));

    // Ogni ateneo e ogni area hanno una sigla, e nessuna sigla e' doppia.
    const sigle = await valuta(`(async () => {
      const { SIGLE_ATENEO, SIGLE_GRUPPO } = await import('../js/sigle.js');
      const { NOMI_ATENEO } = await import('../js/nomi-ateneo.js');
      const { NOMI_GRUPPO } = await import('../js/nomi-gruppo.js');
      const mancano = [...Object.keys(NOMI_ATENEO).filter((c) => !SIGLE_ATENEO[c]),
                       ...Object.keys(NOMI_GRUPPO).filter((c) => !SIGLE_GRUPPO[c])];
      const tutte = [...Object.values(SIGLE_ATENEO), ...Object.values(SIGLE_GRUPPO)];
      return { mancano, doppie: tutte.length - new Set(tutte).size, n: tutte.length };
    })()`);
    verifica(`ogni ateneo e ogni area hanno una sigla, tutte diverse (${sigle.n})`,
      sigle.mancano.length === 0 && sigle.doppie === 0 && sigle.n === 93, JSON.stringify(sigle));
    await invia('Emulation.clearDeviceMetricsOverride');
    await attendi(300);

    // --- 9a-bis. Con una colonna corso le domande solo-corso compaiono ---
    // La prima colonna e' ACSAI, la seconda un ateneo. ACSAI, definizione
    // ampia: 31,8% lavora ed e' iscritto alla magistrale. L'ateneo non ha la
    // domanda (mescola tutti i tipi di laurea) e lo dice, invece di un «—».
    await valuta(`(() => {
      const s = document.getElementById('sel-definizione');
      s.value = 'ampia'; s.dispatchEvent(new Event('change')); return true;
    })()`);
    await attendi(300);
    const conCorso = await statoSoloCorso();
    verifica('con una colonna corso le domande solo-corso compaiono nei filtri',
      conCorso.visibile, JSON.stringify(conCorso).slice(0, 120));
    verifica('ACSAI: 31,8% lavora ed e\' iscritto alla magistrale; l\'ateneo dice «solo per i corsi»',
      conCorso.celle?.[0] === '31,8%' && conCorso.celle?.[1] === 'solo per i corsi' &&
      conCorso.titolo.includes('tutti i tipi di laurea'),
      JSON.stringify(conCorso.celle));
    // Stessa regola sul percorso delle domande a voce singola, che in app.js
    // e' un ramo a parte: «Altra laurea di primo livello», ACSAI 1,9.
    const vocesingola = await valuta(`(() => {
      const riga = [...document.querySelectorAll('#tabella-body tr')]
        .find(tr => (tr.cells[0]?.title || tr.cells[0]?.textContent.trim()) === 'Altra laurea di primo livello');
      return riga ? [...riga.cells].slice(1).map(td => td.textContent.trim()) : null;
    })()`);
    verifica('anche a voce singola: ACSAI 1,9, l\'ateneo «solo per i corsi»',
      vocesingola?.[0] === '1,9%' && vocesingola?.[1] === 'solo per i corsi',
      JSON.stringify(vocesingola));
    verifica('con una colonna corso la nota conta anche la domanda solo-corso',
      conCorso.nota.includes('delle 27 domande'), conCorso.nota.slice(-90));

    // Tolta la colonna corso, spariscono di nuovo; poi ACSAI torna com'era.
    await scegliNellaPrimaColonna('sel-tipo', 'ateneo');
    await attendi(300);
    const tornatoAteneo = await statoSoloCorso();
    verifica('togliendo la colonna corso le domande solo-corso spariscono di nuovo',
      !tornatoAteneo.visibile && tornatoAteneo.celle === null,
      JSON.stringify(tornatoAteneo).slice(0, 120));
    await scegliNellaPrimaColonna('sel-tipo', 'corso');
    await scegliNellaPrimaColonna('sel-codice', '70026');
    await scegliNellaPrimaColonna('sel-corso', '0580106203100003');
    await aspettaTesta('applied computer science', 'colonna ACSAI di nuovo caricata');

    // Il numero preciso, come per Bari nella sezione 5b: un testo di colonna
    // diverso non basta, perche' cambiando definizione cambiano anche le
    // domande visibili, e passerebbe anche con la query dei corsi senza filtro.
    // Per ACSAI la riga vale 31,8 con ampia e 40,9 con restrittiva.
    const valoreAcsaiCon = async (definizione) => {
      await valuta(`(() => {
        const s = document.getElementById('sel-definizione');
        s.value = ${JSON.stringify(definizione)};
        s.dispatchEvent(new Event('change')); return true;
      })()`);
      await attendi(300);
      return valoreDellaRiga(ETICHETTA);
    };
    const acsaiAmpia = await valoreAcsaiCon('ampia');
    const acsaiRestrittiva = await valoreAcsaiCon('restrittiva');
    verifica('per ACSAI «mai lavorato» vale 31,8 con ampia e 40,9 con restrittiva',
      acsaiAmpia === '31,8' && acsaiRestrittiva === '40,9',
      `${acsaiAmpia} / ${acsaiRestrittiva}`);

    // Un ateneo mai aperto prima: Roma Tre, ing. informatica e dell'IA.
    const primaDiRomaTre = (await scaricatiCorsi()).length;
    await scegliNellaPrimaColonna('sel-codice', '70117');
    await scegliNellaPrimaColonna('sel-corso', '0580706200800002');
    await aspettaTesta('ingegneria informatica e dell', 'colonna Roma Tre caricata');
    const dopoRomaTre = await scaricatiCorsi();
    verifica('scegliendo un corso di Roma Tre si scarica solo Roma Tre, una volta',
      dopoRomaTre.length === primaDiRomaTre + 1 && dopoRomaTre.at(-1) === '70117.sqlite',
      dopoRomaTre.slice(primaDiRomaTre).join(','));
    const testaRomaTre = await testaPrimaColonna();
    verifica('la colonna mostra il suo ateneo, Roma Tre',
      testaRomaTre.includes('Roma Tre'), testaRomaTre.slice(0, 120));

    // Lo strato AI non conosce ancora i corsi: una colonna «corso» proposta
    // da un modello deve essere scartata dal validatore, non arrivare alla UI.
    const scartoAi = await valuta(`(async () => {
      const { validaQuery } = await import('../js/ai/validatore.js');
      const q = validaQuery({ colonne: [{ tipo: 'corso', codice: '0580106203100003' }], domande: [] });
      return { tenute: q.colonne.length, scartate: q.scartati.colonne.length };
    })()`);
    verifica('il validatore AI scarta le colonne di tipo corso',
      scartoAi.tenute === 0 && scartoAi.scartate === 1, JSON.stringify(scartoAi));

    // --- 9b. Un download in ritardo non cancella l'errore dell'ateneo scelto ---
    // Il caso trovato dall'ultrareview del 21 set 2026: scegli A, prima che
    // finisca passi a B, B fallisce, poi A finisce. L'errore di B deve restare,
    // anche al ridisegno dopo. Si truccano i download nella pagina: Bologna
    // (70003) lento, Politecnico di Bari (70048) in errore. Nessuno dei due
    // deve essere stato aperto prima in questo giro, altrimenti il download
    // lento non parte e il caso non si crea (Bari non va bene: passando la
    // colonna a «Corso» dalla sezione 5b, Bari si scarica gia' li').
    await valuta(`(() => {
      window.__fetchVero = window.fetch;
      window.fetch = (url, ...resto) => {
        const u = String(url);
        if (u.endsWith('corsi/70003.sqlite')) {
          return new Promise((ok) => setTimeout(ok, 1500)).then(() => window.__fetchVero(url, ...resto));
        }
        if (u.endsWith('corsi/70048.sqlite')) {
          return new Promise((_, ko) => setTimeout(() => ko(new TypeError('rete finta giu')), 100));
        }
        return window.__fetchVero(url, ...resto);
      };
      return true;
    })()`);
    const bolognaGiaAperta = await valuta(`import('../js/db-corsi.js').then((m) => m.ateneiInMemoria().includes('70003'))`);
    verifica('il caso del download in ritardo parte davvero (Bologna non ancora aperta)',
      !bolognaGiaAperta);
    await scegliNellaPrimaColonna('sel-codice', '70003');
    await scegliNellaPrimaColonna('sel-codice', '70048');
    await attendi(2500); // Bologna finisce dopo l'errore del Politecnico.
    // Un ridisegno qualunque: spegne e riaccende la prima domanda.
    await valuta(`(() => {
      const c = document.querySelector('#accordion-filtri input[type=checkbox]');
      c.click(); c.click(); return true;
    })()`);
    const testaDopoErrore = await testaPrimaColonna();
    verifica('l\'errore dell\'ateneo scelto resta dopo un download in ritardo di un altro',
      testaDopoErrore.includes('rete finta giu') && !testaDopoErrore.includes('caricamento'),
      testaDopoErrore.slice(0, 160));

    // Con la rete tornata, riscegliere lo stesso ateneo ritenta davvero.
    await valuta(`(() => { window.fetch = window.__fetchVero; return true; })()`);
    await scegliNellaPrimaColonna('sel-codice', '70048');
    await aspettaTesta('Bari Politecnico', 'Politecnico di Bari caricato al secondo tentativo');
    const testaRitentata = await testaPrimaColonna();
    verifica('riscegliendo l\'ateneo fallito il download si ritenta e l\'errore sparisce',
      !testaRitentata.includes('rete finta'), testaRitentata.slice(0, 160));

    // --- 9c. Un ateneo ancora in download non viene sfrattato dalla memoria ---
    // Sfrattarlo butterebbe il trasferimento e, tornandoci, lo si riscaricherebbe.
    const sfratto = await valuta(`(async () => {
      const m = await import('../js/db-corsi.js');
      const vero = window.fetch;
      let sblocca;
      const cancello = new Promise((ok) => { sblocca = ok; });
      window.fetch = (url, ...resto) => String(url).endsWith('corsi/70220.sqlite')
        ? cancello.then(() => vero(url, ...resto)) : vero(url, ...resto);
      const lento = m.caricaAteneoCorsi('70220');
      for (const c of ['70097', '70099', '70110', '70137', '70153']) await m.caricaAteneoCorsi(c);
      m.liberaAteneiNonUsati([]);
      const tenuto = m.ateneiInMemoria().includes('70220');
      window.fetch = vero;
      sblocca();
      await lento;
      return { tenuto, inMemoria: m.ateneiInMemoria() };
    })()`);
    verifica('liberando la memoria non si sfratta un ateneo ancora in download',
      sfratto.tenuto, sfratto.inMemoria.join(','));

    // --- 9d. Corso, ateneo e area nello stesso confronto ---
    // La pagina si riapre dall'indirizzo pulito (colonne di partenza: Marche
    // Politecnica e Bari, vista Base) e le tre colonne si scelgono dalle
    // tendine come farebbe un utente: ACSAI, l'ateneo Sapienza e l'area
    // Informatica e Tecnologie ICT. Non un reload: dal 23 ott 2026
    // l'indirizzo porta il confronto, e ricaricando lo si ritroverebbe.
    await valuta(`(() => { setTimeout(() => location.replace(location.pathname), 0); return true; })()`);
    await attendi(800);
    await aspettaInPagina(valuta,
      `document.readyState === 'complete' && document.getElementById('area-app') &&
       !document.getElementById('area-app').classList.contains('nascosto') &&
       document.querySelectorAll('.colonna-scheda').length === 2`,
      'pagina ricaricata');
    await scegliDaUtente(0, 'campo-entita', 'roma sapienza');
    await scegliDaUtente(0, 'campo-corso', 'applied computer');
    await scegliDaUtente(1, 'campo-entita', 'roma sapienza');
    await valuta(`(() => { document.getElementById('btn-aggiungi-colonna').click(); return true; })()`);
    await scegliDaUtente(2, 'campo-entita', 'informatica e tec');
    await aspettaInPagina(valuta,
      `document.querySelectorAll('#tabella-head th').length === 4 &&
       !document.getElementById('tabella-head').textContent.includes('caricamento')`,
      'confronto corso, ateneo e area');
    const tuttoConfronto = await valuta(`(() => {
      const th = [...document.querySelectorAll('#tabella-head th')].slice(1).map(t => t.textContent);
      return { th, linkScheda: !!document.querySelector('.link-scheda'),
               navScheda: !!document.getElementById('tab-scheda'),
               occupati: [...document.querySelectorAll(
                 '#griglia-sintesi .paragone-riga[data-indicatore="occupati"] .paragone-numero')].map(v => v.textContent),
               avvisi: [...document.querySelectorAll('#avvisi-lista li')].map(li => li.textContent),
               avvisiVisibili: !document.getElementById('avvisi').classList.contains('nascosto') };
    })()`);
    verifica('le tendine portano al confronto con corso, ateneo e area',
      tuttoConfronto.th[0].toLowerCase().includes('applied computer science') &&
      tuttoConfronto.th[1].includes('Roma Sapienza') &&
      tuttoConfronto.th[2].includes('Informatica e Tecnologie ICT'),
      JSON.stringify(tuttoConfronto.th).slice(0, 200));
    verifica('la scheda del corso non c\'e\' piu\': ne\' voce di navigazione ne\' link dalla colonna',
      !tuttoConfronto.navScheda && !tuttoConfronto.linkScheda, JSON.stringify(tuttoConfronto).slice(0, 80));
    // I voti dello stesso confronto: ACSAI fra i 38 triennali di Informatica
    // (sul lavoro 22 intervistati: da 15 un corso ha il voto, con l'avviso
    // sotto i 40), Sapienza fra gli atenei, l'area fra le aree.
    const votiMisti = await valuta(`({ voti: ${votiDi('#griglia-voti')},
      variante: document.querySelector('#griglia-voti .voti-riga[data-indicatore="occupati"] .voto-variante')?.textContent,
      paragone: document.getElementById('paragone-voti').textContent })`);
    verifica('voti di ACSAI, Sapienza e area ICT, ognuno fra i suoi simili',
      JSON.stringify(votiMisti.voti) === JSON.stringify({
        occupati: ['tutti-uguali', '6', '8'], retribuzione: ['0', '6', '8'],
        'primo-lavoro': ['0', '5', '9'], efficacia: ['10', '6', '8'],
        'in-corso': ['10', '3', '2'], rifarebbero: ['1', '5', 'tutti-uguali'],
      }), JSON.stringify(votiMisti.voti));
    // ACSAI ha i voti sul lavoro dai 15 intervistati (ne ha 22), quindi nella
    // sua cella la scritta «lavorano o studiano» accompagna il voto, come
    // per ogni triennale in un confronto misto.
    verifica('per il corso con voto sul lavoro c\'e\' «lavorano o studiano»; i termini sono i 38 triennali ICT',
      votiMisti.variante === 'per un corso: lavorano o studiano ancora' &&
      votiMisti.paragone.includes('Informatica e Tecnologie ICT') && votiMisti.paragone.includes('38 su quelle di studio'),
      `${votiMisti.variante} | ${votiMisti.paragone}`);
    verifica('la sintesi segue le nuove colonne: ACSAI 50,0%, Sapienza 63,9%, area 71,9%',
      JSON.stringify(tuttoConfronto.occupati) === JSON.stringify(['50,0%', '63,9%', '71,9%']),
      JSON.stringify(tuttoConfronto.occupati));
    // Corso accanto ad ateneo e area: due avvisi, i tipi di laurea mescolati
    // e il campione piccolo di ACSAI sul lavoro (22 intervistati).
    verifica('gli avvisi dicono colonne di tipo diverso e campione piccolo di ACSAI sul lavoro',
      tuttoConfronto.avvisiVisibili && tuttoConfronto.avvisi.length === 2 &&
      tuttoConfronto.avvisi[0].startsWith('Colonne di tipo diverso') &&
      tuttoConfronto.avvisi[1].includes('sul lavoro') && tuttoConfronto.avvisi[1].includes('22 intervistati'),
      JSON.stringify(tuttoConfronto.avvisi).slice(0, 200));

    // --- 9e. Una nota al posto del numero resta nella sua casella ---
    // Il caso visto da Mare l'11 ott 2026: nella sintesi della Completa
    // «Campione piccolo» sbordava sopra il valore della colonna prima. Qui
    // matematica (32) di Bari, dove AlmaLaurea nasconde «in corso» (1 caso).
    await scegliDaUtente(1, 'campo-entita', 'bari');
    await scegliDaUtente(1, 'campo-corso', 'matematica (32)');
    await aspettaInPagina(valuta,
      `document.querySelectorAll('#tabella-head th')[2]?.textContent.toLowerCase().includes('matematica') &&
       !document.getElementById('tabella-head').textContent.includes('caricamento')`,
      'colonna matematica (32) di Bari');
    await valuta(`(() => { document.getElementById('modo').click(); return true; })()`);
    const nota = await valuta(`(() => {
      const riga = document.querySelector('#griglia-sintesi .paragone-riga[data-indicatore="in-corso"]');
      const valori = [...riga.querySelectorAll('.paragone-valore')];
      const box = valori.map(v => v.getBoundingClientRect());
      // L'ingombro delle lettere, non della loro casella: una casella stretta
      // con min-width: 0 resta dentro anche quando il testo ne esce.
      const numeri = valori.map(v => {
        const r = document.createRange();
        r.selectNodeContents(v.querySelector('.paragone-numero'));
        return r.getBoundingClientRect();
      });
      const notaEl = valori[1];
      return {
        testo: notaEl.querySelector('.paragone-numero').textContent,
        dentro: numeri.every((n, i) => n.left >= box[i].left - 0.5 && n.right <= box[i].right + 0.5),
        staccati: numeri.every((n, i) => i === 0 || numeri[i - 1].right <= n.left + 0.5),
        asterisco: getComputedStyle(notaEl.querySelector('.paragone-numero'), '::after').content,
        segnata: notaEl.classList.contains('valore-campione-piccolo'),
      };
    })()`);
    verifica('la nota «Campione piccolo» sta dentro la sua casella e non tocca la colonna accanto',
      nota.testo === 'Campione piccolo' && nota.dentro && nota.staccati, JSON.stringify(nota));
    verifica('la nota non porta l\'asterisco del campione piccolo, che vale per i numeri',
      !nota.segnata && (nota.asterisco === 'none' || nota.asterisco === 'normal'), JSON.stringify(nota));

    // --- 9f. «Scarica in Excel»: il file e' la tabella sullo schermo ---
    // Si apre la tabella, si intercetta il file al posto del download e lo si
    // rilegge qui con un lettore indipendente; ogni valore deve coincidere
    // con la cella della tabella.
    const excel = await valuta(`(async () => {
      if (document.getElementById('risultato').classList.contains('nascosto')) {
        document.getElementById('btn-confronta')?.click();
      }
      const vero = URL.createObjectURL;
      let blob = null, nome = null;
      URL.createObjectURL = (b) => { blob = b; return vero.call(URL, b); };
      const clickVero = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { nome = this.download; };
      const bottone = document.getElementById('btn-excel');
      const visibile = bottone.offsetParent !== null && bottone.getAttribute('aria-label') === 'Scarica in Excel (.xlsx)';
      bottone.click();
      URL.createObjectURL = vero;
      HTMLAnchorElement.prototype.click = clickVero;
      const byte = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (const b of byte) bin += String.fromCharCode(b);
      const righe = [...document.querySelectorAll('#tabella-body tr')]
        .filter(tr => !tr.classList.contains('riga-macro-categoria'))
        .map(tr => [...tr.cells].map(td => td.textContent.trim()))
        .filter(c => c.slice(1).some(x => x !== ''));
      const th = [...document.querySelectorAll('#tabella-head th')].slice(1).map(t => t.textContent);
      return { visibile, nome, tipo: blob.type, base64: btoa(bin), righe, th };
    })()`);
    const xlsx = leggiXlsx(Uint8Array.from(Buffer.from(excel.base64, 'base64')));
    verifica('il pulsante «Scarica in Excel» c\'e\' nella Completa e scarica un .xlsx',
      excel.visibile && /^confronto-almalaurea-\d{4}-\d{2}-\d{2}\.xlsx$/.test(excel.nome) &&
      excel.tipo === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      `${excel.visibile} ${excel.nome} ${excel.tipo}`);
    verifica('il file ha i due fogli, Confronto e Note, e i CRC giusti',
      JSON.stringify(xlsx.fogli) === JSON.stringify(['Confronto', 'Note']) && xlsx.file.length === 7,
      JSON.stringify(xlsx));
    const lettere = ['D', 'E', 'F'];
    // L'intestazione della tabella comincia col nome della colonna; nel file
    // il corso porta in piu' il suo ateneo fra parentesi.
    const intestazioniOk = excel.th.every((t, i) => {
      const nome = String(xlsx.celle[`${lettere[i]}1`] ?? '');
      return nome !== '' && t.toLowerCase().startsWith(nome.split(' (')[0].toLowerCase());
    });
    let uguali = 0;
    const diversi = [];
    excel.righe.forEach((celle, r) => {
      celle.slice(1).forEach((testo, c) => {
        const inFile = xlsx.celle[`${lettere[c]}${r + 2}`];
        const pulito = testo.replace(/(?:\s*€|%|\/\d+| anni| mesi| ore)$/, '');
        const numero = /^-?[\d.]+(,\d+)?$/.test(pulito) ? Number(pulito.replace(/\./g, '').replace(',', '.')) : null;
        // La tabella mostra un decimale; il file il valore pieno pubblicato
        // (0,17 nel file, «0,2» a schermo): si confronta a mezzo decimale.
        const ok = numero !== null
          ? typeof inFile === 'number' && Math.abs(inFile - numero) <= (testo.includes('€') ? 0.5 : 0.05) + 1e-9
          : inFile === testo;
        if (ok) uguali++; else diversi.push(`${lettere[c]}${r + 2}: tabella «${testo}», file «${inFile}»`);
      });
    });
    verifica(`ogni cella del file coincide con la tabella (${uguali} celle, ${excel.righe.length} righe)`,
      intestazioniOk && diversi.length === 0 && uguali > 100 && xlsx.celle[`A${excel.righe.length + 2}`] === undefined,
      diversi.slice(0, 3).join(' | ') || `intestazioni ${intestazioniOk}`);
    await valuta(`(() => { document.getElementById('modo').click(); return true; })()`);

    // Il pop-up dell'AI si apre dal pulsante in testata e si chiude.
    const dialogo = await valuta(`(() => {
      const d = document.getElementById('dlg-ai');
      document.getElementById('apri-ai').click();
      const aperto = d.open && !!d.querySelector('#ai-frase') && !!d.querySelector('#ai-invia');
      document.getElementById('chiudi-ai').click();
      return { aperto, chiuso: !d.open };
    })()`);
    verifica('il pop-up dell\'AI si apre e si chiude con tutti i suoi comandi',
      dialogo.aperto && dialogo.chiuso, JSON.stringify(dialogo));

    // La lista di «Forma API», nella meta' destra del pop-up, si apre verso
    // sinistra: uscendo dal bordo faceva scorrere il pop-up di lato e ne
    // tagliava il testo a sinistra (segnalato da Mare il 27 ott 2026).
    const formaApi = await valuta(`(() => {
      const d = document.getElementById('dlg-ai');
      document.getElementById('apri-ai').click();
      d.querySelector('.ai-connessione').open = true;
      const campo = [...d.querySelectorAll('.tendina-campo')]
        .find((c) => c.querySelector('.campo-etichetta')?.textContent === 'Forma API');
      campo.querySelector('.tendina-bottone').click();
      const lista = campo.querySelector('.tendina')?.getBoundingClientRect();
      const bordo = d.getBoundingClientRect();
      const r = { aperta: !!lista, dentro: !!lista && lista.left >= bordo.left && lista.right <= bordo.right,
                  scorre: d.scrollWidth > d.clientWidth, spostato: d.scrollLeft };
      campo.querySelector('.tendina-bottone').click();
      d.querySelector('.ai-connessione').open = false;
      document.getElementById('chiudi-ai').click();
      return r;
    })()`);
    verifica('la lista di «Forma API» resta dentro il pop-up dell\'AI, che non scorre di lato',
      formaApi.aperta && formaApi.dentro && !formaApi.scorre && formaApi.spostato === 0, JSON.stringify(formaApi));

    // «Solo le principali» torna alle 8 domande.
    const principali = await valuta(`(() => {
      document.getElementById('btn-principali').click();
      return document.getElementById('conta-domande').textContent;
    })()`);
    verifica('«Solo le principali» torna alle 8 domande', principali === '8 domande scelte', principali);

    // Un vecchio link alla scheda del corso apre il confronto, non una pagina vuota.
    await valuta(`(() => { location.hash = '#scheda/70026/0580106203100003'; return true; })()`);
    await attendi(300);
    const vecchioLink = await valuta(`({
      confronto: document.getElementById('vista-confronto').offsetParent !== null,
      vistaScheda: !!document.getElementById('vista-scheda'),
    })`);
    verifica('un vecchio link #scheda/... mostra il confronto',
      vecchioLink.confronto && !vecchioLink.vistaScheda, JSON.stringify(vecchioLink));
    await valuta(`(() => { location.hash = '#confronto'; return true; })()`);

    // --- 9b. Il confronto nell'indirizzo (link profondi) ---
    // L'indirizzo segue le colonne: aggiungendone una compare un c= in piu',
    // togliendola sparisce.
    const indirizzoPrima = await valuta(`({ c: new URLSearchParams(location.search).getAll('c'),
      colonne: document.querySelectorAll('.colonna-scheda').length })`);
    await valuta(`(() => { document.getElementById('btn-aggiungi-colonna').click(); return true; })()`);
    const indirizzoDopo = await valuta(`new URLSearchParams(location.search).getAll('c')`);
    await valuta(`(() => { [...document.querySelectorAll('.rimuovi-colonna')].at(-1).click(); return true; })()`);
    const indirizzoTolta = await valuta(`new URLSearchParams(location.search).getAll('c')`);
    verifica("l'indirizzo segue le colonne: una c= per colonna, aggiunta e tolta",
      indirizzoPrima.c.length === indirizzoPrima.colonne && indirizzoDopo.length === indirizzoPrima.c.length + 1 &&
      JSON.stringify(indirizzoTolta) === JSON.stringify(indirizzoPrima.c),
      JSON.stringify({ indirizzoPrima, indirizzoDopo, indirizzoTolta }));

    // Un link apre il suo confronto, in una scheda nuova come chi lo riceve.
    const conLink = (query) => { const u = new URL(INDIRIZZO); u.search = query; return u.href; };
    const apriLink = async (query) => {
      const s = await apriScheda(conLink(query));
      await aspettaInPagina(s.valuta, `document.readyState === 'complete'`, 'pagina del link caricata');
      await aspettaInPagina(s.valuta,
        `document.getElementById('area-app') && !document.getElementById('area-app').classList.contains('nascosto')`,
        'app del link visibile');
      return s;
    };
    const statoLink = (s) => s.valuta(`({
      colonne: [...document.querySelectorAll('#tabella-head th')].slice(1).map((th) => th.textContent.toLowerCase()),
      c: new URLSearchParams(location.search).getAll('c'),
      modo: document.documentElement.dataset.modo,
      voti: [...document.querySelectorAll('#griglia-voti .voti-riga .voto[data-colonna]')]
        .filter((v) => v.querySelector('[data-voto]')).length,
    })`);

    const link1 = await apriLink('?c=corso:70026:0580106203100003&c=ateneo:70001');
    await aspettaInPagina(link1.valuta,
      `document.querySelectorAll('#tabella-head th')[1].textContent.toLowerCase().includes('applied computer science') &&
       !document.querySelectorAll('#tabella-head th')[1].textContent.includes('caricamento')`,
      'corso del link caricato');
    const s1 = await statoLink(link1);
    verifica('un link con un corso e un ateneo apre ACSAI e Marche Politecnica, coi voti',
      s1.colonne.length === 2 && s1.colonne[0].includes('applied computer science') &&
      s1.colonne[1].includes('marche politecnica') && s1.voti > 0 &&
      JSON.stringify(s1.c) === JSON.stringify(['corso:70026:0580106203100003', 'ateneo:70001']) &&
      link1.erroriConsole.length === 0,
      JSON.stringify({ ...s1, errori: link1.erroriConsole }));
    link1.chiudi();

    // Codici inventati, sporchi o fuori posto: si scartano tutti e si parte
    // dal confronto predefinito, senza errori.
    const link2 = await apriLink('?c=ateneo:99999&c=corso:70026:123&c=gruppo:&c=%3Cscript%3Ealert(1)%3C%2Fscript%3E&c=corso:70001');
    const s2 = await statoLink(link2);
    verifica('un link con codici inventati o sporchi apre il confronto predefinito, senza errori',
      JSON.stringify(s2.c) === JSON.stringify(['ateneo:70001', 'ateneo:70002']) && s2.colonne.length === 2 &&
      link2.erroriConsole.length === 0,
      JSON.stringify({ ...s2, errori: link2.erroriConsole }));
    link2.chiudi();

    // La vista Completa si apre dal link, e resta nell'indirizzo.
    const link3 = await apriLink('?c=gruppo:11&vista=completa');
    const s3 = await statoLink(link3);
    const cerca3 = await link3.valuta('location.search');
    verifica('vista=completa apre la Completa con la colonna del link',
      s3.modo === 'completa' && s3.colonne.length === 1 && JSON.stringify(s3.c) === JSON.stringify(['gruppo:11']) &&
      cerca3.includes('vista=completa') && link3.erroriConsole.length === 0,
      JSON.stringify({ ...s3, cerca3, errori: link3.erroriConsole }));
    link3.chiudi();

    // --- 9c. Latest Clash on a phone, catalogue and entry attribution ---
    // Set the viewport before navigation to exercise the real startup path.
    const telefono = await apriScheda('about:blank');
    await telefono.invia('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const caricaSuTelefono = async (query) => {
      const u = new URL(INDIRIZZO); u.search = query;
      await telefono.invia('Page.navigate', { url: u.href });
      await attendi(300);
      await aspettaInPagina(telefono.valuta,
        `document.readyState === 'complete' && document.getElementById('area-app') && !document.getElementById('area-app').classList.contains('nascosto')`,
        'app sul telefono visibile');
      return telefono.valuta(`({ colonne: document.querySelectorAll('.colonna-scheda').length,
        pulsante: document.getElementById('btn-aggiungi-uni')?.textContent,
        voti: document.querySelector('#griglia-voti .sintesi-vuota')?.textContent ?? '',
        c: new URLSearchParams(location.search).getAll('c') })`);
    };
    // Injected scripts only run once the Page domain is enabled on this tab.
    await telefono.invia('Page.enable');
    await telefono.invia('Page.addScriptToEvaluateOnNewDocument', { source: `
      localStorage.removeItem('matchuni-benvenuto-visto');
      window.__eventi = [];
      setTimeout(() => { window.goatcounter = { count: (o) => window.__eventi.push(o.path) }; }, 1000);
    ` });
    const catalogo = await apriScheda(new URL('../clash/', INDIRIZZO).href);
    // Dal rinnovo del 1 dic 2026 (75bb785) il catalogo è un albero: «Appena
    // usciti» (i primi 4), poi area → corso → schede `a.cc`. Ogni Clash si
    // raggiunge aprendo la sua area e il suo corso, e ci compare una volta sola.
    await aspettaInPagina(catalogo.valuta, `document.querySelectorAll('#ch-ultimi .cc').length > 0 && document.querySelectorAll('#ch-aree .ch-area').length > 0`, 'catalogo Clash');
    const voci = await catalogo.valuta(`(async () => (await (await fetch('elenco.json')).json()).clash)()`);
    const coppia = (c) => [c.a, c.b].map(x => `corso:${x.ateneo}:${x.corso}`);
    const ultimi = await catalogo.valuta(`[...document.querySelectorAll('#ch-ultimi .cc')].map(a => new URL(a.href).searchParams.getAll('c'))`);
    verifica('catalogo: «Appena usciti» sono i primi 4 dell\'elenco, nello stesso ordine',
      JSON.stringify(ultimi) === JSON.stringify(voci.slice(0, 4).map(coppia)), JSON.stringify(ultimi).slice(0, 200));
    const links = await catalogo.valuta(`(() => {
      const visti = [];
      for (const area of document.querySelectorAll('#ch-aree .ch-area')) {
        if (area.getAttribute('aria-pressed') !== 'true') area.click();
        for (const corso of document.querySelectorAll('#ch-corsi .ch-corso')) {
          corso.click();
          for (const a of document.querySelectorAll('#ch-griglia .cc')) visti.push({ id: a.id, href: a.href });
        }
      }
      return visti;
    })()`);
    const perId = new Map(voci.map(c => [c.id, c]));
    const ids = links.map(l => l.id);
    verifica('catalogo: ogni Clash dell\'elenco sta una volta sola nel suo corso',
      links.length === voci.length && new Set(ids).size === ids.length && ids.every(id => perId.has(id)),
      `${links.length} schede su ${voci.length} voci`);
    for (const link of links) {
      const pagina = await apriPronta(link.href);
      const codici = await pagina.valuta(`new URLSearchParams(location.search).getAll('c')`);
      verifica(`Clash ${link.id}: due colonne corrette`, perId.has(link.id) && JSON.stringify(codici) === JSON.stringify(coppia(perId.get(link.id))));
      pagina.chiudi();
    }
    const filtrati = await catalogo.valuta(`(() => {
      const input = document.getElementById('clash-cerca'); input.value = 'SAPIÉNZA'; input.dispatchEvent(new Event('input'));
      return [...document.querySelectorAll('#ch-ris .cc')].map(a => new URL(a.href).searchParams.getAll('c'));
    })()`);
    verifica('ricerca ignora maiuscole e accenti',
      filtrati.length > 0 && JSON.stringify(filtrati) === JSON.stringify(voci.filter(c => /sapienza/i.test(`${c.titolo} ${c.a.nome} ${c.b.nome} ${c.tipo}`)).map(coppia)),
      `${filtrati.length} trovati`);
    catalogo.chiudi();
    const vuotoTel = await caricaSuTelefono('');
    await aspettaInPagina(telefono.valuta, `window.__eventi.includes('pronto:esempio')`, 'evento esempio pronto');
    const esempioTel = await telefono.valuta(`({ avviso: !document.getElementById('clash-esempio').hidden, striscia: !document.getElementById('clash-benvenuto').hidden, dialogo: !!document.querySelector('dialog[open]'), eventi: window.__eventi })`);
    verifica('esempio e benvenuto inline, eventi accodati una volta', esempioTel.avviso && esempioTel.striscia && !esempioTel.dialogo && esempioTel.eventi.filter(e => e === 'arrivo:esempio').length === 1 && esempioTel.eventi.filter(e => e === 'pronto:esempio').length === 1);
    await telefono.valuta(`document.querySelector('.sel-codice').dispatchEvent(new Event('change'))`);
    verifica('la modifica nasconde l’avviso', await telefono.valuta(`document.getElementById('clash-esempio').hidden`));
    verifica('sul telefono parte l’ultimo Clash', vuotoTel.colonne === 2 && JSON.stringify(vuotoTel.c) === JSON.stringify([voci[0].a, voci[0].b].map(c => `corso:${c.ateneo}:${c.corso}`)));
    const linkTel = await caricaSuTelefono('?c=ateneo:70117');
    verifica('sul telefono un link col confronto apre le sue colonne',
      linkTel.colonne === 1 && JSON.stringify(linkTel.c) === JSON.stringify(['ateneo:70117']) &&
      telefono.erroriConsole.length === 0, JSON.stringify({ ...linkTel, errori: telefono.erroriConsole }));

    verifica('link sul telefono: niente avviso o striscia', await telefono.valuta(`document.getElementById('clash-esempio').hidden && document.getElementById('clash-benvenuto').hidden`));
    const corsiTel = [voci[0].a, voci[0].b].map(c => `corso:${c.ateneo}:${c.corso}`);
    const linkCorsiTel = await caricaSuTelefono(`?${corsiTel.map(c => `c=${c}`).join('&')}`);
    verifica('sul telefono un link a due corsi apre quelle due colonne, senza esempio ne\' striscia',
      linkCorsiTel.colonne === 2 && JSON.stringify(linkCorsiTel.c) === JSON.stringify(corsiTel) &&
      await telefono.valuta(`document.getElementById('clash-esempio').hidden && document.getElementById('clash-benvenuto').hidden`),
      JSON.stringify(linkCorsiTel));
    await caricaSuTelefono('?c=ateneo:70001&c=ateneo:70002&da=clash');
    await aspettaInPagina(telefono.valuta, `window.__eventi.includes('pronto:clash')`, 'origine clash pronta');
    verifica('da rimosso, arrivo e pronto con origine clash', await telefono.valuta(`!new URLSearchParams(location.search).has('da') && window.__eventi.filter(e => e === 'arrivo:clash').length === 1`));
    await caricaSuTelefono('?c=ateneo:70001&c=ateneo:70002&da=INVALIDO');
    await aspettaInPagina(telefono.valuta, `window.__eventi.includes('pronto:link')`, 'origine link pronta');
    verifica('origine non valida ignorata', await telefono.valuta(`window.__eventi.includes('arrivo:link')`));
    const blocco = await telefono.invia('Page.addScriptToEvaluateOnNewDocument', { source: `
      const veroFetch = window.fetch;
      window.fetch = (url, ...resto) => String(url).endsWith('clash/elenco.json') ? Promise.reject(new Error('offline')) : veroFetch(url, ...resto);
    ` });
    const senzaCatalogo = await caricaSuTelefono('');
    verifica('catalogo indisponibile: partenza vuota e console pulita', senzaCatalogo.colonne === 0 && telefono.erroriConsole.length === 0);
    await aspettaInPagina(telefono.valuta, `window.__eventi.includes('arrivo:home')`, 'origine home');
    verifica('home vuota senza evento pronto', await telefono.valuta(`!window.__eventi.some(e => e.startsWith('pronto:'))`));
    await telefono.invia('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocco.identifier });

    // --- 9d. Pochi dati: detto una volta per colonna, non in ogni riga ---
    // Un corso ha il voto da 15 rispondenti (SOGLIA_CORSI, 19 dic 2026). Scienze
    // politiche (L-36) a Roma Tre ha 10 intervistati sul lavoro: niente voti di
    // lavoro. Scienze della natura (L-32) ne ha 7 sul lavoro (niente voti di
    // lavoro) e 39 sullo studio (voti, con l'avviso di cautela sotto i 40).
    // Roma Tre intera ha tutto.
    const POCHI = '?c=corso:70117:0580706203600003&c=corso:70117:0580706203200001&c=ateneo:70117';
    const leggiPochi = (s) => s.valuta(`(() => {
      const celle = (id) => [...document.querySelectorAll('#griglia-voti .voto[data-colonna="' + id + '"]')];
      const colonne = [...new Set([...document.querySelectorAll('#griglia-voti .voto[data-colonna]')].map((v) => v.dataset.colonna))];
      return {
        righe: [...document.querySelectorAll('#voti-senza .voti-senza-riga')].map((p) => p.textContent.trim()),
        riquadro: !document.getElementById('voti-senza').classList.contains('nascosto'),
        trattini: colonne.map((id) => celle(id).filter((v) => v.querySelector('.voto-trattino[data-motivo="pochi-dati"]')).length),
        vecchie: document.querySelectorAll('#griglia-voti .voto-motivo[data-motivo="pochi-dati"]').length,
        trattiniVisibili: [...document.querySelectorAll('#griglia-voti .voto-pochi')].filter((v) => v.offsetParent !== null).length,
        righeVuote: document.querySelectorAll('#griglia-voti .voti-riga-vuota').length,
        righeVisibili: [...document.querySelectorAll('#griglia-voti .voti-riga:not(.voti-testa)')]
          .filter((r) => [...r.children].some((c) => c.offsetParent !== null)).length,
      };
    })()`);
    const aspettaCorsi = (s) => aspettaInPagina(s.valuta,
      `!document.querySelector('#griglia-voti [data-motivo="caricamento"]') && document.querySelectorAll('#griglia-voti .voto').length > 0`,
      'corsi caricati');
    const RIGA_POLITICHE = "Scienze politiche per il governo e l'amministrazione (L-36): niente voti sulle domande di lavoro: troppo poche risposte (10; ne servono 15).";
    const RIGA_NATURA = 'niente voti sulle domande di lavoro: troppo poche risposte (7; ne servono 15). ' +
      "Voti con poche risposte sulle domande di studio (39): sotto le 40 i numeri oscillano molto da un anno all'altro, prendili con cautela.";
    const pochiPc = await apriLink(POCHI);
    await aspettaCorsi(pochiPc);
    const pc = await leggiPochi(pochiPc);
    verifica('pochi dati su desktop: una riga per colonna in cima, nelle celle solo «—»',
      pc.riquadro && pc.righe.length === 2 && pc.righe[0] === RIGA_POLITICHE &&
      pc.righe[1].startsWith('Scienze della natura') && pc.righe[1].endsWith(RIGA_NATURA) &&
      JSON.stringify(pc.trattini) === '[4,4,0]' && pc.vecchie === 0 && pc.trattiniVisibili === 8 &&
      pochiPc.erroriConsole.length === 0, JSON.stringify({ ...pc, errori: pochiPc.erroriConsole }));
    pochiPc.chiudi();
    // Un corso CON abbastanza intervistati (Economia e gestione aziendale a
    // Roma Tre, 242) accanto al suo ateneo: voto sul lavoro, con la scritta
    // «lavorano o studiano ancora», e nessuna riga in cima.
    const economia = await apriLink('?c=corso:70117:0580706201800002&c=ateneo:70117');
    await aspettaCorsi(economia);
    const eco = await economia.valuta(`({
      variante: document.querySelector('#griglia-voti .voti-riga[data-indicatore="occupati"] .voto-variante')?.textContent,
      voto: document.querySelector('#griglia-voti .voti-riga[data-indicatore="occupati"] .voto [data-voto]')?.dataset.voto,
      riquadro: !document.getElementById('voti-senza').classList.contains('nascosto') })`);
    verifica('un corso con abbastanza dati ha il voto sul lavoro con «lavorano o studiano», e niente riga in cima',
      eco.variante === 'per un corso: lavorano o studiano ancora' && eco.voto !== undefined && !eco.riquadro &&
      economia.erroriConsole.length === 0, JSON.stringify({ ...eco, errori: economia.erroriConsole }));
    economia.chiudi();

    // Un corso a CICLO UNICO (Medicina a Bologna) accanto al suo ateneo: il
    // voto sul lavoro e' il tasso di occupazione, senza «lavorano o studiano»;
    // il voto lo confronta solo coi corsi a ciclo unico della sua area (75
    // sulle domande di lavoro e 106 su quelle di studio, in
    // termini-paragone.js); l'avviso dice che il corso conta solo i suoi
    // laureati; nel menu dei corsi il nome ha la nota «ciclo unico».
    const MEDICINA_BO = 'corso:70003:0370107304200007';
    const medicina = await apriLink(`?c=${MEDICINA_BO}&c=ateneo:70003`);
    await aspettaCorsi(medicina);
    const med = await medicina.valuta(`(async () => {
      const riga = (id) => document.querySelector('#griglia-voti .voti-riga[data-indicatore="' + id + '"]');
      // Solo la cella di Medicina (la prima colonna): nella stessa riga c'e'
      // anche il voto dell'ateneo, che non deve contare.
      const cella = (id) => riga(id).querySelectorAll('.voto')[0];
      const stato = {
        titolo: riga('occupati').querySelector('.voti-domanda strong').textContent,
        variante: cella('occupati').querySelector('.voto-variante')?.textContent ?? null,
        votoLavoro: cella('occupati').querySelector('[data-voto]')?.dataset.voto,
        votoStipendio: cella('retribuzione').querySelector('[data-voto]')?.dataset.voto,
        paragone: document.getElementById('paragone-voti').textContent,
        avvisi: [...document.querySelectorAll('#avvisi-lista li')].map((li) => li.textContent),
      };
      document.querySelector('.colonna-scheda .campo-corso .tendina-bottone').click();
      await new Promise((r) => setTimeout(r, 300));
      const opzione = [...document.querySelectorAll('[role="option"]')]
        .find((li) => li.querySelector('.tendina-testo')?.textContent === 'medicina e chirurgia - sede di Bologna (LM-41)');
      stato.notaMenu = opzione?.querySelector('small')?.textContent ?? null;
      const triennale = [...document.querySelectorAll('[role="option"]')]
        .find((li) => li.querySelector('.tendina-testo')?.textContent === 'infermieristica - sede di Bologna (L/SNT1)');
      stato.notaTriennale = triennale ? (triennale.querySelector('small')?.textContent ?? '') : null;
      return stato;
    })()`);
    verifica('un corso a ciclo unico ha il voto sul lavoro senza «lavorano o studiano», confrontato col ciclo unico',
      med.titolo !== 'Quanti lavorano o studiano ancora' && med.variante === null &&
      med.votoLavoro !== undefined && med.votoStipendio !== undefined &&
      med.paragone.includes('I corsi sono messi a confronto con i corsi a ciclo unico di') &&
      med.paragone.includes('75 sulle domande di lavoro, 106 su quelle di studio') &&
      medicina.erroriConsole.length === 0, JSON.stringify({ ...med, errori: medicina.erroriConsole }));
    verifica('l\'avviso dice che il corso a ciclo unico conta solo i suoi laureati',
      med.avvisi.some((a) => a.startsWith('Colonne di tipo diverso. I corsi a ciclo unico contano solo i loro laureati')) &&
      !med.avvisi.some((a) => a.includes('Triennali e ciclo unico')), JSON.stringify(med.avvisi));
    verifica('nel menu dei corsi Medicina ha la nota «ciclo unico», una triennale no',
      med.notaMenu === 'ciclo unico' && med.notaTriennale === '', JSON.stringify({ menu: med.notaMenu, triennale: med.notaTriennale }));
    medicina.chiudi();

    // Una triennale e un ciclo unico insieme: ognuno contro i corsi del suo
    // tipo, «lavorano o studiano» solo sulla triennale, e l'avviso apposta.
    const misti = await apriLink(`?c=${MEDICINA_BO}&c=corso:70003:0370106204600003`);
    await aspettaCorsi(misti);
    const mix = await misti.valuta(`(() => {
      const celle = [...document.querySelectorAll('#griglia-voti .voti-riga[data-indicatore="occupati"] .voto')];
      return {
        varianti: celle.map((c) => c.querySelector('.voto-variante')?.textContent ?? null),
        paragone: document.getElementById('paragone-voti').textContent,
        avvisi: [...document.querySelectorAll('#avvisi-lista li')].map((li) => li.textContent),
      };
    })()`);
    verifica('triennale e ciclo unico insieme: ciascuno coi suoi termini, «lavorano o studiano» solo sulla triennale',
      mix.varianti.length === 2 && mix.varianti[0] === null && mix.varianti[1] === 'per un corso: lavorano o studiano ancora' &&
      mix.paragone.includes('I corsi triennali sono messi a confronto con i corsi triennali di') &&
      mix.paragone.includes('I corsi a ciclo unico sono messi a confronto con i corsi a ciclo unico di') &&
      mix.avvisi.some((a) => a.startsWith('Triennali e ciclo unico insieme.')) &&
      !mix.avvisi.some((a) => a.startsWith('Colonne di tipo diverso.')) &&
      misti.erroriConsole.length === 0, JSON.stringify({ ...mix, errori: misti.erroriConsole }));
    misti.chiudi();

    // Una MAGISTRALE (Ingegneria meccanica LM-33 alla Sapienza, 105
    // intervistati) accanto al suo ateneo: il file arriva da corsi-magistrali/
    // e quello delle triennali della Sapienza no; il voto sul lavoro e' il
    // tasso di occupazione, senza «lavorano o studiano» (e qui e' «quasi tutti
    // uguali»: nelle magistrali dell'area lavora fra l'88 e il 99%, quindi il
    // voto non distingue, e la prova accetta l'uno o l'altro); lo stipendio ha
    // il voto; «rifarebbero» ha il
    // voto (la domanda ha l'etichetta delle triennali); il confronto e' coi
    // corsi magistrali dell'area con almeno 15 risposte (189 sul lavoro, 234
    // sullo studio, in
    // termini-paragone.js); l'avviso e la nota «magistrale» nel menu.
    const MECCANICA_LM = 'corso:70026:0580107303400001';
    const magistrale = await apriLink(`?c=${MECCANICA_LM}&c=ateneo:70026`);
    await aspettaCorsi(magistrale);
    const lm = await magistrale.valuta(`(async () => {
      const riga = (id) => document.querySelector('#griglia-voti .voti-riga[data-indicatore="' + id + '"]');
      const cella = (id) => riga(id).querySelectorAll('.voto')[0];
      const file = performance.getEntriesByType('resource').map((r) => new URL(r.name).pathname)
        .filter((p) => p.includes('/corsi'));
      const stato = {
        file,
        variante: cella('occupati').querySelector('.voto-variante')?.textContent ?? null,
        votoLavoro: cella('occupati').querySelector('[data-voto]')?.dataset.voto,
        motivoLavoro: cella('occupati').querySelector('[data-motivo]')?.dataset.motivo ?? null,
        votoStipendio: cella('retribuzione').querySelector('[data-voto]')?.dataset.voto,
        votoRifarebbero: cella('rifarebbero').querySelector('[data-voto]')?.dataset.voto,
        paragone: document.getElementById('paragone-voti').textContent,
        avvisi: [...document.querySelectorAll('#avvisi-lista li')].map((li) => li.textContent),
      };
      document.querySelector('.colonna-scheda .campo-corso .tendina-bottone').click();
      await new Promise((r) => setTimeout(r, 300));
      const nota = (testo) => {
        const li = [...document.querySelectorAll('[role="option"]')]
          .find((o) => o.querySelector('.tendina-testo')?.textContent === testo);
        return li ? (li.querySelector('small')?.textContent ?? '') : null;
      };
      stato.notaMagistrale = nota('ingegneria meccanica (LM-33)');
      stato.notaTriennale = nota('ingegneria meccanica (L-9)');
      return stato;
    })()`);
    verifica('una magistrale scarica solo il suo file da corsi-magistrali/',
      lm.file.some((f) => f.endsWith('/corsi-magistrali/70026.sqlite')) &&
        !lm.file.some((f) => f.endsWith('/corsi/70026.sqlite')), JSON.stringify(lm.file));
    verifica('una magistrale: lavoro senza «lavorano o studiano», voto su stipendio e «rifarebbero», confrontata con le magistrali',
      lm.variante === null && (lm.votoLavoro !== undefined || lm.motivoLavoro === 'tutti-uguali') &&
        lm.votoStipendio !== undefined && lm.votoRifarebbero !== undefined &&
        lm.paragone.includes('I corsi sono messi a confronto con i corsi magistrali di') &&
        lm.paragone.includes('con almeno 15 risposte: 189 sulle domande di lavoro, 234 su quelle di studio') &&
        magistrale.erroriConsole.length === 0, JSON.stringify({ ...lm, errori: magistrale.erroriConsole }));
    verifica('l\'avviso dice che il corso magistrale conta solo i suoi laureati',
      lm.avvisi.some((a) => a.startsWith('Colonne di tipo diverso. I corsi magistrali contano solo i loro laureati')),
      JSON.stringify(lm.avvisi));
    verifica('nel menu dei corsi la LM-33 ha la nota «magistrale», la L-9 no',
      lm.notaMagistrale === 'magistrale' && lm.notaTriennale === '',
      JSON.stringify({ magistrale: lm.notaMagistrale, triennale: lm.notaTriennale }));
    magistrale.chiudi();

    // Soglia delle magistrali a 15 (Mare, 13 nov 2026). Finance and banking a
    // Tor Vergata (LM-16): 21 intervistati sul lavoro e 25 compilatori sullo
    // studio, sotto i 40 ma sopra i 15: i voti ci sono, e sopra i voti una riga
    // dice che le risposte sono poche. Una magistrale della Sapienza con 14 sul
    // lavoro e 33 sullo studio: niente voti di lavoro («ne servono 15»), voti
    // di studio con l'avviso. Una triennale sotto i 40 resta senza voti.
    const leggiSoglia = (pagina) => pagina.valuta(`(() => {
      const cella = (id) => document.querySelector('#griglia-voti .voti-riga[data-indicatore="' + id + '"] .voto');
      return {
        righe: [...document.querySelectorAll('#voti-senza .voti-senza-riga')].map((p) => ({ motivo: p.dataset.motivo, testo: p.textContent.trim() })),
        stipendio: cella('retribuzione').querySelector('[data-voto]')?.dataset.voto ?? null,
        rifarebbero: cella('rifarebbero').querySelector('[data-voto]')?.dataset.voto ?? null,
        trattinoLavoro: !!cella('retribuzione').querySelector('.voto-trattino'),
      };
    })()`);
    const finance = await apriLink('?c=corso:70027:0580207301700001');
    await aspettaCorsi(finance);
    const fin = await leggiSoglia(finance);
    verifica('magistrale con 21 e 25 risposte: voti presenti e la riga «voti con poche risposte»',
      fin.stipendio !== null && fin.rifarebbero !== null && fin.righe.length === 1 && fin.righe[0].motivo === 'cautela' &&
        fin.righe[0].testo === 'Finance and banking - finanza e banca (LM-16): voti con poche risposte (21 sul lavoro, ' +
          "25 sullo studio): sotto le 40 i numeri oscillano molto da un anno all'altro, prendili con cautela." &&
        finance.erroriConsole.length === 0, JSON.stringify({ ...fin, errori: finance.erroriConsole }));
    finance.chiudi();
    const meta = await apriLink('?c=corso:70026:0580107300600001');
    await aspettaCorsi(meta);
    const mez = await leggiSoglia(meta);
    verifica('magistrale con 14 sul lavoro e 33 sullo studio: niente voti di lavoro (ne servono 15), voti di studio con l\'avviso',
      mez.stipendio === null && mez.trattinoLavoro && mez.rifarebbero !== null && mez.righe.length === 1 &&
        mez.righe[0].motivo === 'pochi-dati' &&
        mez.righe[0].testo.endsWith('niente voti sulle domande di lavoro: troppo poche risposte (14; ne servono 15). ' +
          "Voti con poche risposte sulle domande di studio (33): sotto le 40 i numeri oscillano molto da un anno all'altro, prendili con cautela.") &&
        meta.erroriConsole.length === 0, JSON.stringify({ ...mez, errori: meta.erroriConsole }));
    meta.chiudi();

    // Triennale e magistrale della stessa area insieme: ognuna coi termini
    // del suo tipo, «lavorano o studiano» solo sulla triennale, l'avviso.
    const dueLivelli = await apriLink(`?c=${MECCANICA_LM}&c=corso:70026:0580106200900012`);
    await aspettaCorsi(dueLivelli);
    const due = await dueLivelli.valuta(`(() => {
      const celle = [...document.querySelectorAll('#griglia-voti .voti-riga[data-indicatore="occupati"] .voto')];
      return {
        varianti: celle.map((c) => c.querySelector('.voto-variante')?.textContent ?? null),
        paragone: document.getElementById('paragone-voti').textContent,
        avvisi: [...document.querySelectorAll('#avvisi-lista li')].map((li) => li.textContent),
      };
    })()`);
    verifica('triennale e magistrale insieme: ciascuna coi suoi termini e l\'avviso «Triennali e magistrali insieme»',
      due.varianti.length === 2 && due.varianti[0] === null && due.varianti[1] === 'per un corso: lavorano o studiano ancora' &&
        due.paragone.includes('I corsi triennali sono messi a confronto con i corsi triennali di') &&
        due.paragone.includes('I corsi magistrali sono messi a confronto con i corsi magistrali di') &&
        due.avvisi.some((a) => a === 'Triennali e magistrali insieme. Sul lavoro non sono gruppi uguali: dopo la ' +
          'triennale molti stanno ancora studiando, dopo la magistrale gli studi sono finiti.') &&
        dueLivelli.erroriConsole.length === 0, JSON.stringify({ ...due, errori: dueLivelli.erroriConsole }));
    dueLivelli.chiudi();

    // Il lavoro e' a un anno dalla laurea: la vista Base lo scrive sotto le
    // quattro domande di lavoro, e non sotto le due di studio.
    const quando = await apriLink('?c=ateneo:70026');
    await attendi(800);
    const righeQuando = await quando.valuta(`[...document.querySelectorAll('#griglia-voti .voti-riga[data-indicatore]')]
      .map((r) => [r.dataset.indicatore, r.querySelector('.voti-quando')?.textContent ?? null])`);
    quando.chiudi();
    verifica('«a un anno dalla laurea» sotto le 4 domande di lavoro, non sotto quelle di studio',
      JSON.stringify(righeQuando) === JSON.stringify([
        ['occupati', 'a un anno dalla laurea'], ['retribuzione', 'a un anno dalla laurea'],
        ['primo-lavoro', 'a un anno dalla laurea'], ['efficacia', 'a un anno dalla laurea'],
        ['in-corso', null], ['rifarebbero', null]]), JSON.stringify(righeQuando));

    // Magistrale e ciclo unico, e poi tutti e tre i tipi insieme (Bologna:
    // Medicina a ciclo unico, Informatica LM-18, Infermieristica triennale):
    // l'avviso nomina i tipi presenti sempre nello stesso ordine.
    const tipiInsieme = async (query) => {
      const pagina = await apriLink(query);
      await aspettaCorsi(pagina);
      const avvisi = await pagina.valuta(`[...document.querySelectorAll('#avvisi-lista li')].map((li) => li.textContent)`);
      const errori = pagina.erroriConsole;
      pagina.chiudi();
      return { avvisi, errori };
    };
    const INFORMATICA_BO = 'corso:70003:0370107301900002';
    const lmCu = await tipiInsieme(`?c=${INFORMATICA_BO}&c=${MEDICINA_BO}`);
    verifica('magistrale e ciclo unico insieme: «Magistrali e ciclo unico insieme», lauree diverse',
      lmCu.avvisi.includes('Magistrali e ciclo unico insieme. Sono lauree diverse: ogni corso è messo ' +
        'a confronto solo con i corsi del suo tipo.') && lmCu.errori.length === 0, JSON.stringify(lmCu));
    const treTipi = await tipiInsieme(`?c=${MEDICINA_BO}&c=corso:70003:0370106204600003&c=${INFORMATICA_BO}`);
    verifica('tre tipi insieme: «Triennali, magistrali e ciclo unico insieme», nell\'ordine giusto',
      treTipi.avvisi.includes('Triennali, magistrali e ciclo unico insieme. Sul lavoro non sono gruppi ' +
        'uguali: dopo la triennale molti stanno ancora studiando, dopo la magistrale e il ciclo unico ' +
        'gli studi sono finiti.') && treTipi.errori.length === 0, JSON.stringify(treTipi));

    // Una voce che solo le magistrali hanno, dentro una domanda che anche gli
    // atenei pubblicano (indicatoriSoloCorso in config-filtri.js): nella
    // colonna dell'ateneo dice «solo per i corsi», non «—»; senza colonne
    // corso la riga non c'e', e la domanda si'.
    const ID_TIROCINI = 'sono_soddisfatti_dell_esperienza_di_tirocinio_curriculare_per_100_che_hanno_svol';
    const VOCE_TIROCINI = 'Hanno svolto tirocini formativi curriculari o lavoro riconosciuti solo nel precedente corso di studio';
    const leggiTirocini = (pagina) => pagina.valuta(`(() => {
      const chk = document.getElementById('chk-${ID_TIROCINI}');
      if (!chk.checked) chk.click();
      const righe = [...document.querySelectorAll('#tabella-body tr')];
      const riga = righe.find((tr) => (tr.cells[0]?.title || tr.cells[0]?.textContent.trim()) === ${JSON.stringify(VOCE_TIROCINI)});
      return {
        celle: riga ? [...riga.cells].slice(1).map((td) => td.textContent.trim()) : null,
        domanda: righe.some(tr => tr.classList.contains('riga-domanda-intestazione') && (tr.cells[0]?.title || tr.cells[0]?.textContent || '').includes('esperienza di tirocinio curriculare')),
      };
    })()`);
    const conLm = await apriLink(`?c=${MECCANICA_LM}&c=ateneo:70026`);
    await aspettaCorsi(conLm);
    const tirociniLm = await leggiTirocini(conLm);
    conLm.chiudi();
    verifica('voce solo delle magistrali: valore nella magistrale, «solo per i corsi» nell\'ateneo',
      tirociniLm.celle?.length === 2 && /^[0-9]/.test(tirociniLm.celle[0]) &&
        tirociniLm.celle[1] === 'solo per i corsi' && tirociniLm.domanda, JSON.stringify(tirociniLm));
    const soloAteneo = await apriLink('?c=ateneo:70026');
    await attendi(800);
    const tirociniAteneo = await leggiTirocini(soloAteneo);
    soloAteneo.chiudi();
    verifica('senza colonne corso la voce solo-corso sparisce, la domanda resta',
      tirociniAteneo.celle === null && tirociniAteneo.domanda, JSON.stringify(tirociniAteneo));

    // La gara fra le due fonti dello stesso ateneo: scelgo una triennale della
    // Sapienza (il suo file resta appeso), passo alla magistrale LM-33 (il suo
    // file arriva), poi il file delle triennali fallisce. L'errore non deve
    // finire sulla magistrale, che ha i suoi dati. Si parte dalla Tuscia, cosi'
    // nessun file della Sapienza e' gia' aperto in questa pagina.
    const gara = await apriLink('?c=ateneo:70035');
    await attendi(800);
    await gara.valuta(`(() => {
      const vero = window.fetch;
      let sblocca;
      const appeso = new Promise((ok) => { sblocca = ok; });
      window.__sblocca = sblocca;
      window.fetch = (url, ...resto) => String(url).endsWith('corsi/70026.sqlite') && !String(url).includes('magistrali')
        ? appeso.then(() => new Response('', { status: 404 }))
        : vero(url, ...resto);
      const imposta = (classe, valore) => {
        const s = document.querySelector('.colonna-scheda .' + classe);
        s.value = valore; s.dispatchEvent(new Event('change'));
      };
      imposta('sel-tipo', 'corso');
      imposta('sel-codice', '70026');
      imposta('sel-corso', '0580106203100003');
      imposta('sel-corso', '0580107303400001');
      return true;
    })()`);
    await aspettaInPagina(gara.valuta,
      `document.querySelectorAll('#tabella-head th')[1].textContent.includes('meccanica') &&
       !document.querySelector('#griglia-voti [data-motivo="caricamento"]')`, 'magistrale caricata nella gara');
    await gara.valuta(`(() => { window.__sblocca(); return true; })()`);
    await attendi(800);
    const esitoGara = await gara.valuta(`(() => {
      const c = document.querySelector('#accordion-filtri input[type=checkbox]');
      c.click(); c.click();
      const cella = document.querySelector('#griglia-voti .voti-riga[data-indicatore="retribuzione"] .voto');
      return { testa: document.querySelectorAll('#tabella-head th')[1].textContent,
               voto: cella?.querySelector('[data-voto]')?.dataset.voto ?? null,
               motivo: cella?.querySelector('[data-motivo]')?.dataset.motivo ?? null };
    })()`);
    gara.chiudi();
    verifica('un download fallito delle triennali non mette l\'errore sulla magistrale dello stesso ateneo',
      !esitoGara.testa.includes('Impossibile') && esitoGara.voto !== null, JSON.stringify(esitoGara));

    // Sfratto dalla memoria con una magistrale a schermo: si aprono altri
    // cinque atenei e si ridisegna; la magistrale in uso resta aperta e la
    // colonna non torna in «caricamento».
    const sfrattoLm = await apriLink(`?c=${MECCANICA_LM}&c=ateneo:70026`);
    await aspettaCorsi(sfrattoLm);
    const esitoSfratto = await sfrattoLm.valuta(`(async () => {
      const m = await import('../js/db-corsi.js');
      for (const c of ['70097', '70099', '70110', '70137', '70153']) await m.caricaAteneoCorsi(c);
      const ch = document.querySelector('#accordion-filtri input[type=checkbox]');
      ch.click(); ch.click();
      await new Promise((r) => setTimeout(r, 500));
      return { inMemoria: m.ateneiInMemoria(),
               caricamento: !!document.querySelector('#griglia-voti [data-motivo="caricamento"]') };
    })()`);
    sfrattoLm.chiudi();
    verifica('liberando la memoria la magistrale a schermo resta aperta',
      esitoSfratto.inMemoria.includes('magistrali:70026') && esitoSfratto.inMemoria.length === 4 &&
        !esitoSfratto.caricamento, JSON.stringify(esitoSfratto));

    await caricaSuTelefono(POCHI);
    await aspettaCorsi(telefono);
    const tel = await leggiPochi(telefono);
    verifica('pochi dati sul telefono: le celle senza voto spariscono, le domande con un voto restano',
      tel.righe.length === 2 && tel.trattiniVisibili === 0 && tel.righeVuote === 0 && tel.righeVisibili === 6,
      JSON.stringify(tel));
    await caricaSuTelefono('?c=corso:70117:0580706203600003');
    await aspettaCorsi(telefono);
    const solo = await leggiPochi(telefono);
    verifica('sul telefono, con il solo corso di Scienze politiche, restano la riga in cima e le due domande di studio',
      JSON.stringify(solo.righe) === JSON.stringify([RIGA_POLITICHE]) && solo.righeVuote === 4 && solo.righeVisibili === 2 &&
      telefono.erroriConsole.length === 0, JSON.stringify({ ...solo, errori: telefono.erroriConsole }));
    telefono.chiudi();

    // --- 9e. Rifiniture dalla revisione web-design-guidelines (26 ott 2026) ---
    // Caricamento ed errore annunciati; skip link fuori schermo finche' non
    // ha il fuoco; barra del browser del colore dello sfondo, anche dopo il
    // pulsante del tema; pop-up che non trascinano la pagina; suggerimenti
    // di ricerca con «…» ma nome accessibile senza. Una scheda headless non
    // e' «attiva» e non applica :focus: l'emulazione del fuoco la rende tale.
    await invia('Emulation.setFocusEmulationEnabled', { enabled: true });
    const rifiniture = await valuta(`(() => {
      scrollTo(0, 0);
      const salta = document.querySelector('a.salta');
      const sopra = salta.getBoundingClientRect().bottom;
      salta.focus();
      const visibile = salta.getBoundingClientRect().top;
      salta.blur();
      const fondo = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      const barre = () => [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content);
      const prima = { fondo: fondo(), barre: barre() };
      document.getElementById('tema').click();
      const dopo = { fondo: fondo(), barre: barre() };
      document.getElementById('tema').click();
      const campo = document.querySelector('.colonna-scheda .campo-entita .tendina-bottone');
      campo.click();
      const input = document.querySelector('.tendina-cerca input');
      const ricerca = { segnaposto: input.placeholder, nome: input.getAttribute('aria-label') };
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return {
        stato: [document.getElementById('stato-caricamento').getAttribute('role'), document.getElementById('stato-caricamento').getAttribute('aria-live')],
        errore: document.getElementById('area-errore').getAttribute('role'),
        salta: { href: salta.getAttribute('href'), sopra: Math.round(sopra), visibile: Math.round(visibile), bersaglio: !!document.getElementById('contenuto') },
        prima, dopo, ricerca,
        trascina: getComputedStyle(document.getElementById('dlg-colonna')).overscrollBehaviorY,
      };
    })()`);
    await invia('Emulation.setFocusEmulationEnabled', { enabled: false });
    verifica('caricamento ed errore annunciati, skip link nascosto finche\' non ha il fuoco',
      rifiniture.stato[0] === 'status' && rifiniture.stato[1] === 'polite' && rifiniture.errore === 'alert' &&
      rifiniture.salta.href === '#contenuto' && rifiniture.salta.bersaglio && rifiniture.salta.sopra <= 0 && rifiniture.salta.visibile >= 0,
      JSON.stringify(rifiniture));
    verifica('la barra del browser ha lo sfondo della pagina, anche dopo il pulsante del tema',
      rifiniture.prima.barre.length === 2 && rifiniture.prima.barre.every((b) => b === rifiniture.prima.fondo) &&
      rifiniture.dopo.fondo !== rifiniture.prima.fondo && rifiniture.dopo.barre.every((b) => b === rifiniture.dopo.fondo),
      JSON.stringify({ prima: rifiniture.prima, dopo: rifiniture.dopo }));
    verifica('pop-up che non trascinano la pagina; ricerca con «…» e nome accessibile senza',
      rifiniture.trascina === 'contain' && rifiniture.ricerca.segnaposto === "Cerca un ateneo o un'area…" &&
      rifiniture.ricerca.nome === "Cerca un ateneo o un'area", JSON.stringify({ trascina: rifiniture.trascina, ricerca: rifiniture.ricerca }));
    // Con «riduci animazioni» la tendina si apre senza scivolare.
    await invia('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const ridotto = await valuta(`(() => {
      document.querySelector('.colonna-scheda .campo-entita .tendina-bottone').click();
      const animazione = getComputedStyle(document.querySelector('.tendina')).animationName;
      document.querySelector('.tendina-cerca input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return animazione;
    })()`);
    await invia('Emulation.setEmulatedMedia', { features: [] });
    const normale = await valuta(`(() => {
      document.querySelector('.colonna-scheda .campo-entita .tendina-bottone').click();
      const animazione = getComputedStyle(document.querySelector('.tendina')).animationName;
      document.querySelector('.tendina-cerca input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return animazione;
    })()`);
    verifica('con «riduci animazioni» la tendina non scivola, senza si',
      ridotto === 'none' && normale === 'tendina-entra', `ridotto ${ridotto}, normale ${normale}`);

    // --- 9f. Contatore di visite (GoatCounter) ---
    // Il tag c'e' e punta all'account; il piede lo dice. In prova GoatCounter
    // non si raggiunge (--host-resolver-rules), quindi window.goatcounter non
    // esiste e la pagina va lo stesso; con un contatore finto, scegliere un
    // ateneo conta un evento col suo nome.
    const contatore = await valuta(`(async () => {
      const tag = document.querySelector('script[data-goatcounter]');
      const assente = typeof window.goatcounter === 'undefined';
      const chiamate = [];
      window.goatcounter = { count: (o) => chiamate.push(o) };
      document.querySelector('.colonna-scheda .campo-entita .tendina-bottone').click();
      [...document.querySelectorAll('.tendina-lista li[role="option"]')].find((li) => li.textContent.trim() === 'Roma Tre').click();
      await new Promise((r) => setTimeout(r, 100));
      delete window.goatcounter;
      return { url: tag?.dataset.goatcounter, src: tag?.getAttribute('src'), async: tag?.async, assente, chiamate,
               piede: document.querySelector('.chiusura').textContent.replace(/\\s+/g, ' ').includes('Visite contate in forma anonima con GoatCounter, senza cookie.') };
    })()`);
    // The entry queue (arrivo:/pronto:) may flush into the fake counter too:
    // only the pick itself is checked here, the entry events have their own test.
    const sceltaContata = contatore.chiamate.filter((c) => !/^(arrivo|pronto):/.test(c.path));
    verifica('il contatore c\'e\', non si raggiunge in prova, e scegliere Roma Tre conta «ateneo: Roma Tre»',
      contatore.url === 'https://matchuni.goatcounter.com/count' && contatore.src === 'https://gc.zgo.at/count.js' && contatore.async &&
      contatore.assente && contatore.piede && sceltaContata.length === 1 &&
      sceltaContata[0].path === 'ateneo: Roma Tre' && sceltaContata[0].event === true,
      JSON.stringify(contatore));

    // --- 9g. La landing (/): redirect dei vecchi link, link vivi, fonte visibile, tema scuro ---
    // Aggiunta il 29 nov 2026 con la nuova home: prima di allora «/» era lo
    // strumento, adesso e' una pagina a se' e i vecchi link (?c=..., #scheda/...)
    // devono continuare ad aprire lo strumento.
    const BASE_HOME = new URL('../', INDIRIZZO).href;
    const home = await apriScheda('about:blank');
    await home.invia('Page.enable');
    const vai = async (suffisso) => {
      await home.invia('Page.navigate', { url: BASE_HOME + suffisso });
      await attendi(600);
      await aspettaInPagina(home.valuta, `document.readyState === 'complete'`, `landing ${suffisso || '/'}`);
      return home.valuta(`({ path: location.pathname, search: location.search, hash: location.hash })`);
    };
    const QUERY_CONFRONTO = '?c=corso:70027:0580206203100001&c=corso:70002:0720106203100010';
    const nudo = await vai('');
    verifica('la home «/» resta la landing: nessun redirect, un solo h1 col titolo',
      !nudo.path.includes('confronta') &&
      await home.valuta(`document.querySelectorAll('h1').length === 1 && /Lavoro e stipendi/.test(document.querySelector('h1').textContent)`),
      JSON.stringify(nudo));

    const vecchio = await vai(QUERY_CONFRONTO + '&vista=completa');
    verifica('un vecchio link «/?c=…» porta allo strumento tenendo i parametri',
      vecchio.path.endsWith('/confronta/') && vecchio.search === QUERY_CONFRONTO + '&vista=completa', JSON.stringify(vecchio));
    const scheda1 = await vai('#scheda/70027');
    verifica('un vecchio link «/#scheda/…» porta allo strumento tenendo l\'ancora',
      scheda1.path.endsWith('/confronta/') && scheda1.hash === '#scheda/70027', JSON.stringify(scheda1));
    const social = await vai('?fbclid=abc&utm_source=x');
    verifica('un link da social («?fbclid», «?utm_…») resta sulla landing',
      !social.path.includes('confronta'), JSON.stringify(social));
    const ancore = [];
    for (const a of ['#voto', '#dati', '#clash', '#come', '#contatti']) ancore.push((await vai(a)).path);
    verifica('le ancore della landing (#come, #voto, #dati, #clash, #contatti) non fanno redirect',
      ancore.every((x) => !x.includes('confronta')), ancore.join(' '));

    await vai('');
    const rotti = await home.valuta(`(async () => {
      const esito = [];
      for (const a of document.querySelectorAll('a[href]')) {
        const h = a.getAttribute('href');
        if (/^(mailto:|#)/.test(h)) continue;
        const u = new URL(a.href);
        const r = await fetch(u.href.split('#')[0], { method: 'GET' });
        if (!r.ok) esito.push(h + ' ' + r.status);
      }
      return esito;
    })()`);
    verifica('ogni link della landing risponde (niente 404 verso confronta/, clash/, link profondi)',
      rotti.length === 0, rotti.join(', '));

    const link = await home.valuta(`(() => {
      const f = document.querySelector('a.win__act');
      const u = new URL(f.href);
      const c = u.searchParams.getAll('c');
      return { c, vista: u.searchParams.get('vista'), da: u.searchParams.get('da'),
        tutti: [...document.querySelectorAll('a[href*="confronta/?c="]')].every(a => new URL(a.href).searchParams.get('da') === 'home') };
    })()`);
    verifica('il link «Apri questo confronto» ha i due corsi, vista=completa e da=home; i link ai Clash hanno da=home',
      link.c.length === 2 && link.vista === 'completa' && link.da === 'home' && link.tutti, JSON.stringify(link));

    const fonte = await home.valuta(`(() => {
      const t = document.body.innerText;
      return { fonte: /AlmaLaurea/.test(t), studente: /progetto indipendente di uno studente/i.test(t), licenza: /citazione della fonte/i.test(t) };
    })()`);
    verifica('la landing dice da dove vengono i dati e che e\' un progetto indipendente di uno studente',
      fonte.fonte && fonte.studente && fonte.licenza, JSON.stringify(fonte));

    // Il difetto del 29 nov 2026: in tema scuro il footer aveva testo scuro su
    // fondo scuro e la fonte AlmaLaurea non si leggeva.
    await home.valuta(`localStorage.setItem('almalaurea-tema', 'scuro')`);
    await vai('');
    const contrasti = await home.valuta(`(() => {
      const c = document.createElement('canvas'); c.width = c.height = 1;
      const x = c.getContext('2d', { willReadFrequently: true });
      const rgb = (col) => { x.clearRect(0, 0, 1, 1); x.fillStyle = '#000'; x.fillStyle = col; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const rapporto = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
      const fondo = rgb(getComputedStyle(document.getElementById('contatti')).backgroundColor);
      const out = {};
      for (const sel of ['.footer__lede', '.footer__legal p', '.close__word']) {
        const el = document.querySelector('#contatti ' + sel);
        out[sel] = el ? +rapporto(rgb(getComputedStyle(el).color), fondo).toFixed(1) : 0;
      }
      return { tono: document.documentElement.dataset.tone, out };
    })()`);
    verifica('in tema scuro il testo del footer (fonte AlmaLaurea, «di uno studente», nome) si legge: contrasto almeno 4,5:1',
      contrasti.tono === 'dark' && Object.values(contrasti.out).every((v) => v >= 4.5), JSON.stringify(contrasti));
    await home.valuta(`localStorage.removeItem('almalaurea-tema')`);

    verifica('nessun errore nella console della landing', home.erroriConsole.length === 0, home.erroriConsole.join(' / '));
    home.chiudi();

    // --- 10. Console pulita ---
    await attendi(300);
    verifica('nessun errore nella console del browser',
      scheda.erroriConsole.length === 0, scheda.erroriConsole.join(' / '));

  } finally {
    scheda?.chiudi();
    if (chrome && chrome.exitCode === null) {
      // Wait for Chrome to exit before deleting its profile, or it may still
      // be writing into the directory being removed.
      const uscito = new Promise((ok) => chrome.once('exit', ok));
      chrome.kill();
      await Promise.race([uscito, attendi(5000)]);
    }
    server?.kill();
    rmSync(PROFILO, { recursive: true, force: true });
  }

  console.log(`\n${passati} passati, ${falliti} falliti`);
  process.exit(falliti === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('ERRORE:', e.message);
  process.exit(1);
});
