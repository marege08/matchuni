import { GRUPPI_CORSO } from './gruppi-corso.js';

const AREE = [
  { id: 'ing', nome: 'Ingegneria e Architettura', gruppi: ['11', '12'], linea: 'M4 34 L20 8 L36 34 L52 8 L68 34 L84 8 L100 34 L116 8' },
  { id: 'sci', nome: 'Scienze e Informatica', gruppi: ['9', '10'], linea: 'M4 22 C 14 2, 26 2, 36 22 S 58 42, 68 22 S 90 2, 100 22 S 116 38, 120 30' },
  { id: 'sal', nome: 'Medicina e Salute', gruppi: ['13', '14', '15'], linea: 'M2 24 H38 L46 24 L54 4 L64 40 L72 14 L80 24 H120' },
  { id: 'soc', nome: 'Economia, Legge e Società', gruppi: ['5', '6', '7', '8'], linea: 'M2 38 H22 V30 H44 V22 H62 V26 H82 V12 H102 V4 H120' },
  { id: 'let', nome: 'Lettere e Formazione', gruppi: ['1', '2', '3', '4'], linea: 'M2 28 C 16 28, 20 6, 32 8 C 44 10, 34 36, 24 30 C 14 24, 44 18, 58 22 C 72 26, 70 6, 82 8 C 94 10, 84 36, 74 30 C 64 24, 96 18, 120 22' },
];
const $ = (id) => document.getElementById(id);
const norm = (t) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const mese = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' });
const ALTRI = { id: 'altri', nome: 'Altri corsi', gruppi: [], linea: 'M4 22 H120' };
// L'elenco dei video è aggiornato separatamente: ricaviamo il gruppo dai
// codici dei corsi, senza richiedere nuovi campi al generatore dei Clash.
const areaDi = (c) => {
  const gruppo = c.gruppo ?? GRUPPI_CORSO[c.a.ateneo]?.[c.a.corso] ?? GRUPPI_CORSO[c.b.ateneo]?.[c.b.corso];
  return AREE.find((a) => a.gruppi.includes(String(gruppo))) ?? ALTRI;
};
const el = (tag, cls, testo) => { const n = document.createElement(tag); if (cls) n.className = cls; if (testo != null) n.textContent = testo; return n; };
const VS = 'M24 4 L10 30 L24 30 L8 60';

function scheda(c, ancora = true) {
  const a = el('a', 'cc');
  if (ancora) a.id = c.id; a.dataset.area = areaDi(c).id;
  a.href = `../confronta/?c=corso:${encodeURIComponent(c.a.ateneo)}:${encodeURIComponent(c.a.corso)}&c=corso:${encodeURIComponent(c.b.ateneo)}:${encodeURIComponent(c.b.corso)}&da=clash`;
  const top = el('div', 'cc__top'); top.append(el('b', '', c.titolo), el('span', 'cc__tipo', c.tipo));
  const vs = el('div', 'cc__vs'); vs.append(el('strong', '', c.a.nome));
  vs.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 32 64" aria-label="contro"><path d="${VS}"/></svg>`);
  vs.append(el('strong', '', c.b.nome));
  const giu = el('div', 'cc__giu'); giu.append(el('span', '', 'Apri il confronto'));
  const d = new Date(c.uscito.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  if (!isNaN(d)) { const t = el('time', '', mese.format(d)); t.dateTime = d.toISOString(); giu.append(t); }
  a.append(top, vs, giu);
  return a;
}

let tutti = [], areaScelta = null, corsoScelto = null;

function mostraArea(id, corso) {
  areaScelta = id; corsoScelto = null;
  for (const b of $('ch-aree').children) b.setAttribute('aria-pressed', String(b.dataset.area === id));
  const box = $('ch-corsi'); box.dataset.area = id; box.replaceChildren();
  const area = AREE.find((a) => a.id === id);
  const conteggi = new Map();
  for (const c of tutti) if (areaDi(c) === area) conteggi.set(c.titolo, (conteggi.get(c.titolo) || 0) + 1);
  const corsi = [...conteggi].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'it'));
  for (const [nome, n] of corsi) {
    const b = el('button', 'ch-corso', nome); b.type = 'button'; b.dataset.corso = nome; b.setAttribute('aria-pressed', 'false');
    b.append(el('span', '', n)); b.addEventListener('click', () => mostraCorso(nome));
    box.append(b);
  }
  box.hidden = false; $('ch-scelta').hidden = true;
  mostraCorso(corso ?? (corsi.length === 1 ? corsi[0][0] : null));
}

function mostraCorso(nome) {
  corsoScelto = nome;
  for (const b of $('ch-corsi').children) b.setAttribute('aria-pressed', String(b.dataset.corso === nome));
  const sez = $('ch-scelta');
  if (!nome) { sez.hidden = true; return; }
  const area = AREE.find((a) => a.id === areaScelta);
  const lista = tutti.filter((c) => c.titolo === nome && areaDi(c) === area);
  sez.dataset.area = area.id;
  const br = $('ch-briciole'); br.replaceChildren(el('i'), el('span', '', area.nome), el('span', '', '›'), el('b', '', nome), el('span', '', `· ${lista.length} Clash`));
  $('ch-griglia').replaceChildren(...lista.map((c) => scheda(c)));
  sez.hidden = false;
}

function cerca() {
  const t = norm($('clash-cerca').value.trim());
  const attivo = t.length > 0;
  $('ch-risultati').hidden = !attivo; $('ch-albero').hidden = attivo; $('ch-ultimi-sez').hidden = attivo;
  if (!attivo) return;
  const trovati = tutti.filter((c) => norm(`${c.titolo} ${c.a.nome} ${c.b.nome} ${c.tipo}`).includes(t));
  $('ch-ris').replaceChildren(...trovati.map((c) => scheda(c, false)));
  $('ch-ris-n').textContent = trovati.length ? `${trovati.length} Clash trovati` : 'Nessun Clash trovato. Prova con il nome dell\'ateneo o solo una parola del corso.';
}

async function avvia() {
  try {
    const r = await fetch('elenco.json'); if (!r.ok) throw new Error();
    tutti = (await r.json()).clash || [];
  } catch { $('ch-totale').textContent = 'Non riesco a caricare i Clash.'; return; }
  if (tutti.some((c) => areaDi(c) === ALTRI)) AREE.push(ALTRI);
  $('ch-totale').textContent = `${tutti.length} Clash, divisi in ${AREE.length} aree`;
  $('ch-ultimi').replaceChildren(...tutti.slice(0, 4).map((c) => scheda(c, false)));
  for (const a of AREE) {
    const n = tutti.filter((c) => areaDi(c) === a).length;
    const b = el('button', 'ch-area'); b.type = 'button'; b.dataset.area = a.id; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<svg viewBox="0 0 124 44" aria-hidden="true"><path d="${a.linea}"/></svg>`;
    const t = el('div'); t.append(el('b', '', a.nome), el('small', '', `${n} Clash`)); b.append(t);
    b.addEventListener('click', () => (areaScelta === a.id ? (areaScelta = null, b.setAttribute('aria-pressed', 'false'), $('ch-corsi').hidden = true, $('ch-scelta').hidden = true) : mostraArea(a.id)));
    $('ch-aree').append(b);
  }
  $('clash-cerca').addEventListener('input', cerca);
  // link vecchi con l'ancora (#id): apro area e corso del Clash e lo evidenzio
  let id;
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { id = ''; }
  const c = id && tutti.find((x) => x.id === id);
  if (c) { mostraArea(areaDi(c).id, c.titolo); const n = $('ch-griglia').querySelector(`[id="${CSS.escape(id)}"]`); n?.classList.add('is-qui'); n?.scrollIntoView({ block: 'center' }); }
  // Ricerca condivisibile e apertura di un'area dai link.
  const q = new URLSearchParams(location.search);
  if (AREE.some((a) => a.id === q.get('area'))) { mostraArea(q.get('area'), q.get('corso')); }
  if (q.get('cerca')) { $('clash-cerca').value = q.get('cerca'); cerca(); }
}
avvia();
