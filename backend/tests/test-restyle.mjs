// Verifiche senza browser per l'integrazione dell'anteprima approvata.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { CONFIG_FILTRI } from '../../frontend/public/js/config-filtri.js';
import { CONFIG_CAMPI, unita, formattaValore, normalizza } from '../../frontend/public/js/presentazione-campi.js';
import { GRUPPI_CORSO } from '../../frontend/public/js/gruppi-corso.js';

const publicUrl = new URL('../../frontend/public/', import.meta.url);
const read = (file) => readFileSync(new URL(file, publicUrl), 'utf8');
let checks = 0;
function test(name, fn) { fn(); checks++; console.log(`PASS ${name}`); }

test('115 domande e 484 opzioni conservate, senza duplicati o query alterate', () => {
  const official = Object.values(CONFIG_FILTRI).flat();
  const pro = Object.values(CONFIG_CAMPI).flat();
  assert.equal(official.length, 115);
  assert.equal(pro.length, official.length);
  assert.equal(new Set(pro.map((v) => v.id)).size, official.length);
  const keys = (questions) => questions.flatMap((v) => v.indicatori.map((i) =>
    JSON.stringify([v.indagine, v.categoriaDi?.[i] ?? v.categoria, i]))).sort();
  assert.equal(keys(official).length, 484);
  assert.deepEqual(keys(pro), keys(official));
  for (const q of pro) assert.ok(q.nome && q.label && q.macroUfficiale);
});

test('11 gruppi, lavoro per primo, Totale prima delle ripartizioni', () => {
  assert.equal(Object.keys(CONFIG_CAMPI).length, 11);
  assert.equal(Object.keys(CONFIG_CAMPI)[0], 'Trovano lavoro?');
  const q = Object.values(CONFIG_CAMPI).flat().find((v) => v.id === 'tasso_di_occupazione');
  assert.equal(q.indicatori[0], 'Totale');
});

test('unità e numeri: percentuali, euro, mesi, anni e voto su 110', () => {
  assert.equal(formattaValore(38.5, { tipo: 'pct' }), '38,5%');
  assert.equal(formattaValore(1572, { tipo: 'euro' }), '1.572 €');
  assert.equal(formattaValore(0, { tipo: 'pct' }), '0,0%');
  assert.equal(formattaValore(102.7, unita({ label: '' }, 'Voto di laurea (medie, in 110-mi)')), '102,7/110');
  assert.equal(formattaValore(4.2, unita({ label: 'Durata (medie, in anni)' }, 'Totale')), '4,2 anni');
  assert.equal(formattaValore(3.1, unita({ label: 'Tempi (medie, in mesi)' }, 'Totale')), '3,1 mesi');
  assert.equal(normalizza('Università'), 'universita');
});

test('tutti i Clash correnti hanno un gruppo MUR e conservano i link ai corsi', () => {
  const clash = JSON.parse(read('clash/elenco.json')).clash;
  assert.ok(clash.length >= 69);
  assert.equal(new Set(clash.map((c) => c.id)).size, clash.length);
  for (const c of clash) {
    const g = GRUPPI_CORSO[c.a.ateneo]?.[c.a.corso] ?? GRUPPI_CORSO[c.b.ateneo]?.[c.b.corso];
    assert.ok(Number(g) >= 1 && Number(g) <= 15, c.id);
    assert.ok(c.a.corso && c.b.corso && c.a.ateneo && c.b.ateneo);
  }
});

test('classificazione Clash, incluso il gruppo mancante, eseguita sul modulo reale', () => {
  const code = read('js/clash.js');
  const begin = code.indexOf('const AREE =');
  const end = code.indexOf('const el =');
  const context = { GRUPPI_CORSO, document: { getElementById() {} }, Intl };
  vm.createContext(context);
  vm.runInContext(code.slice(begin, end) + '\nglobalThis.area = areaDi;', context);
  for (const c of JSON.parse(read('clash/elenco.json')).clash) assert.notEqual(context.area(c).id, 'altri', c.id);
  assert.equal(context.area({ a: {}, b: {} }).id, 'altri');
});

test('una barretta percentuale conserva il segnale di campione piccolo', () => {
  // Eseguiamo la funzione di produzione con un elemento DOM minimo: il bug
  // dipendeva dal confronto dell'intera className dopo l'aggiunta di con-barra.
  const app = read('js/app.js');
  const fn = app.slice(app.indexOf('function creaCellaValore('), app.indexOf('\n/**', app.indexOf('function creaCellaValore(')));
  const context = {
    document: { createElement() {
      const td = { className: '', dataset: {}, style: { setProperty() {} } };
      td.classList = {
        add(name) { td.className += ` ${name}`; },
        contains(name) { return td.className.split(/\s+/).includes(name); },
      };
      return td;
    } },
    campionePiccolo: (c) => c !== null && c < 40,
    testoCampione: (c) => `${c} risposte`,
    formattaValore, processData: () => 'Campione piccolo',
  };
  vm.createContext(context);
  vm.runInContext(fn + '\nglobalThis.cell = creaCellaValore;', context);
  const cell = context.cell({ valore: 31.8, valore_raw: '31,8' }, 22, { tipo: 'pct' }, 0);
  assert.ok(cell.classList.contains('con-barra'));
  assert.ok(cell.classList.contains('cella-campione-piccolo'));
  assert.equal(cell.textContent, '31,8%');
  assert.ok(!context.cell({ valore: null }, 22, { tipo: 'pct' }, 0).classList.contains('cella-campione-piccolo'));
  assert.ok(!context.cell({ valore: 50 }, 52, { tipo: 'pct' }, 0).classList.contains('cella-campione-piccolo'));
});

test('un link con otto colonne ne apre quattro e scarta i codici inventati', () => {
  const app = read('js/app.js');
  const a = app.indexOf('function colonneDaIndirizzo(');
  const fn = app.slice(a, app.indexOf('\n/**', a));
  const limit = Number(/const MAX_COLONNE = (\d+)/.exec(app)[1]);
  assert.equal(limit, 4);
  const context = {
    MAX_COLONNE_LINK: limit, codiciAteneo: ['70001', '70002'],
    codiciGruppo: ['11'], NOMI_CORSO: { '70001': { '123': 'Corso reale' } },
  };
  vm.createContext(context);
  vm.runInContext(fn + '\nglobalThis.columns = colonneDaIndirizzo;', context);
  const query = new URLSearchParams();
  for (let i = 0; i < 8; i++) query.append('c', 'ateneo:70001');
  assert.equal(context.columns(query).length, 4);
  assert.equal(context.columns(new URLSearchParams('c=ateneo:99999&c=corso:70001:123')).length, 1);
});

test('tre pagine con favicon e contatore, palette di produzione senza data-prova', () => {
  for (const file of ['index.html', 'clash/index.html', 'confronta/index.html']) {
    const html = read(file);
    assert.match(html, /rel="icon"/);
    assert.match(html, /data-goatcounter="https:\/\/matchuni.goatcounter.com\/count"/);
    assert.ok(!html.includes('data-prova'));
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((x) => x[1]);
    assert.equal(new Set(ids).size, ids.length, file);
  }
  assert.match(read('assets/brand.css'), /prefers-color-scheme: dark/);
  assert.match(read('confronta/index.html'), />Pro<\/span>/);
});

console.log(`\n${checks} controlli di integrazione passati.`);
