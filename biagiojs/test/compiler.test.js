import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileCvw, loadBiagioFile } from '../src/compiler.js';
import { renderOrder, hydrationPlan } from '../src/core/scheduler.js';

const SRC = `
<page title="T" description="D" sitemapPriority="0.7" />
<component id="hero" seo="1" conversion="0.8" cpu="2">
  <template><h1>Ciao</h1></template>
</component>
<component id="cta" conversion="1" interaction="0.9">
  <template><button id="b">Vai</button></template>
  <script hydrate>
    el.querySelector('#b').addEventListener('click', () => el.dataset.done = '1');
  </script>
</component>
<component id="stock" conversion="0.9" interaction="0.6" client="/islands/x.js" props='{"n":5}'>
  <template><div>…</div></template>
</component>
<style>body{margin:0}</style>
`;

test('compileCvw: page, componenti, pesi e domOrder', () => {
  const def = compileCvw(SRC).default();
  assert.equal(def.page.title, 'T');
  assert.equal(def.page.sitemapPriority, 0.7);
  assert.match(def.head, /<style>body\{margin:0\}<\/style>/);
  const hero = def.graph.get('hero');
  assert.equal(hero.seoWeight, 1);
  assert.equal(hero.cpuCost, 2);
  assert.equal(hero.domOrder, 0);
  assert.equal(def.graph.get('cta').domOrder, 1);
});

test('compileCvw: script hydrate diventa funzione, client diventa modulo', () => {
  const def = compileCvw(SRC).default();
  assert.equal(typeof def.graph.get('cta').hydrate, 'function');
  assert.equal(def.graph.get('stock').clientModule, '/islands/x.js');
  assert.deepEqual(def.graph.get('stock').clientProps, { n: 5 });
  // scheduler li tratta come isole
  const plan = hydrationPlan(def.graph);
  const interactive = [...plan.eager, ...plan.lazy].map(x => x.node.id);
  assert.ok(interactive.includes('cta'));
  assert.ok(interactive.includes('stock'));
});

test('compileCvw: il rendering segue il valore business, non il file', () => {
  const def = compileCvw(SRC).default();
  assert.equal(renderOrder(def.graph)[0].id, 'cta');
});

test('compileCvw: errori chiari', () => {
  assert.throws(() => compileCvw('<component id="x"><template>y</template></component>'), /manca il tag <page/);
  assert.throws(() => compileCvw('<page title="t" /><component id="x">no template</component>'), /senza <template>/);
});

test('<data>: il loader popola lo scope delle espressioni :each/{expr}', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-data-'));
  try {
    const src = `<page title="Cat" description="d" />
<data>
  export const revalidate = 600;
  export default async () => ({
    cats: [{ handle: 'anelli', title: 'Anelli' }, { handle: 'collane', title: 'Collane' }],
  });
</data>
<component id="cats" seo="0.7">
  <template>
    <div class="cats"><a class="cat" :each="c in cats" href="/c/{c.handle}/">{c.title}</a></div>
  </template>
</component>`;
    writeFileSync(join(dir, 'x.page.biagio'), src);
    const mod = await loadBiagioFile(join(dir, 'x.page.biagio'));
    assert.equal(mod.revalidate, 600);                       // revalidate rilanciato dal <data>
    const def = await mod.default({});                        // default async
    const html = def.graph.get('cats').render();
    assert.match(html, /<a class="cat" href="\/c\/anelli\/">Anelli<\/a>/);
    assert.match(html, /<a class="cat" href="\/c\/collane\/">Collane<\/a>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('<data>: gli import relativi risolvono come in una pagina .js sorella', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-data-'));
  try {
    writeFileSync(join(dir, 'queries.mjs'), 'export const products = () => [{ title: "Oro 18kt" }];\n');
    const src = `<page title="P" description="d" />
<data>
  import { products } from './queries.mjs';
  export default () => ({ items: products() });
</data>
<component id="grid" seo="0.8">
  <template><ul><li :each="p in items">{p.title}</li></ul></template>
</component>`;
    writeFileSync(join(dir, 'p.page.biagio'), src);
    const mod = await loadBiagioFile(join(dir, 'p.page.biagio'));
    const def = await mod.default({});
    assert.equal(def.graph.get('grid').render(), '<ul><li>Oro 18kt</li></ul>');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('<data>: ctx (params/locale) è passato al loader', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-data-'));
  try {
    const src = `<page title="P" description="d" />
<data>export default (ctx) => ({ h: ctx.params.handle });</data>
<component id="t" seo="0.5"><template><h1>{h}</h1></template></component>`;
    writeFileSync(join(dir, 'd.page.biagio'), src);
    const mod = await loadBiagioFile(join(dir, 'd.page.biagio'));
    const def = await mod.default({ params: { handle: 'anelli-oro' } });
    assert.equal(def.graph.get('t').render(), '<h1>anelli-oro</h1>');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('<head>: contenuto arbitrario emesso nel head, prima del <style>', () => {
  const src = `<page title="T" description="d" />
<head><link rel="preconnect" href="https://fonts.gstatic.com"></head>
<component id="a" seo="1"><template><h1>x</h1></template></component>
<style>body{margin:0}</style>`;
  const def = compileCvw(src).default();
  assert.match(def.head, /<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com">/);
  // head block prima dello <style>
  assert.ok(def.head.indexOf('preconnect') < def.head.indexOf('<style>'));
});

test('<head>: dinamico dallo scope <data> (es. JSON-LD)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-head-'));
  try {
    const src = `<page title="P" description="d" />
<data>export default () => ({ ld: JSON.stringify({ '@type': 'Store', name: 'Sprovieri' }) });</data>
<head><script type="application/ld+json">{@raw ld}</script></head>
<component id="a" seo="1"><template><h1>ok</h1></template></component>`;
    writeFileSync(join(dir, 'h.page.biagio'), src);
    const mod = await loadBiagioFile(join(dir, 'h.page.biagio'));
    const def = await mod.default({});
    assert.match(def.head, /<script type="application\/ld\+json">\{"@type":"Store","name":"Sprovieri"\}<\/script>/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('<include>: partial reale con props + <data> + :each end-to-end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-inc-'));
  try {
    writeFileSync(join(dir, 'card.biagio'),
      '<a class="card" href="/p/{handle}/"><span class="badge" :if="sale">Saldo</span><div class="name">{name}</div></a>');
    const src = `<page title="Cat" description="d" />
<data>export default () => ({ items: [
  { handle: 'x1', name: 'Uno', sale: true },
  { handle: 'x2', name: 'Due', sale: false },
] });</data>
<component id="grid" seo="0.8">
  <template>
    <div class="grid"><span :each="p in items"><include src="./card.biagio" handle="{p.handle}" name="{p.name}" sale="{p.sale}" /></span></div>
  </template>
</component>`;
    writeFileSync(join(dir, 'g.page.biagio'), src);
    const mod = await loadBiagioFile(join(dir, 'g.page.biagio'));
    const html = (await mod.default({})).graph.get('grid').render();
    assert.match(html, /<a class="card" href="\/p\/x1\/"><span class="badge">Saldo<\/span><div class="name">Uno<\/div><\/a>/);
    assert.match(html, /<a class="card" href="\/p\/x2\/"><div class="name">Due<\/div><\/a>/);  // niente badge: sale=false
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('<include>: partial mancante → errore chiaro', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-inc-'));
  try {
    writeFileSync(join(dir, 'm.page.biagio'),
      '<page title="M" description="d" /><component id="a" seo="1"><template><div><include src="./nope.biagio" /></div></template></component>');
    await assert.rejects(loadBiagioFile(join(dir, 'm.page.biagio')), /partial non trovato/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('<include>: ciclo → errore chiaro', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-inc-'));
  try {
    writeFileSync(join(dir, 'loop.biagio'), '<div><include src="./loop.biagio" /></div>');
    writeFileSync(join(dir, 'c.page.biagio'),
      '<page title="C" description="d" /><component id="a" seo="1"><template><include src="./loop.biagio" /></template></component>');
    await assert.rejects(loadBiagioFile(join(dir, 'c.page.biagio')), /ciclico/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('senza <data>: loadBiagioFile resta semplice e senza revalidate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'biagio-data-'));
  try {
    writeFileSync(join(dir, 's.page.biagio'), '<page title="S" description="d" /><component id="a" seo="1"><template><h1>ciao</h1></template></component>');
    const mod = await loadBiagioFile(join(dir, 's.page.biagio'));
    assert.equal(mod.revalidate, undefined);
    const def = await mod.default({});
    assert.equal(def.graph.get('a').render(), '<h1>ciao</h1>');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
