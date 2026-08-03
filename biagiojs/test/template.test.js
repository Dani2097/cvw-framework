import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileTemplate } from '../src/core/template.js';

test('template statico: output byte-identico (trimmato)', () => {
  const src = '<section class="hero"><h1>Ciao</h1><p>Testo</p></section>';
  assert.equal(compileTemplate(src)({}), src);
});

test('template statico: preserva formattazione e attributi verbatim', () => {
  const src = '  <a class="cat" data-x="1" href="/x/">Vai</a>  ';
  assert.equal(compileTemplate(src)({}), src.trim());
});

test('{expr}: interpolazione semplice', () => {
  const r = compileTemplate('<h1>{title}</h1>')({ title: 'Oro' });
  assert.equal(r, '<h1>Oro</h1>');
});

test('{expr}: espressioni, non solo variabili', () => {
  const r = compileTemplate('<p>{a + b}</p>')({ a: 2, b: 3 });
  assert.equal(r, '<p>5</p>');
});

test('{expr}: accesso a proprietà annidate', () => {
  const r = compileTemplate('<span>{c.title}</span>')({ c: { title: 'Anelli' } });
  assert.equal(r, '<span>Anelli</span>');
});

test('{expr}: auto-escape XSS di default', () => {
  const r = compileTemplate('<div>{v}</div>')({ v: '<img src=x onerror=alert(1)>' });
  assert.equal(r, '<div>&lt;img src=x onerror=alert(1)&gt;</div>');
});

test('{@raw}: bypassa l\'escaping per HTML fidato', () => {
  const r = compileTemplate('<div>{@raw v}</div>')({ v: '<b>ok</b>' });
  assert.equal(r, '<div><b>ok</b></div>');
});

test('{{t:key}}: i18n resta letterale per il passo a valle', () => {
  const r = compileTemplate('<h1>{{t:home.title}}</h1>')({});
  assert.equal(r, '<h1>{{t:home.title}}</h1>');
});

test('interpolazione negli attributi', () => {
  const r = compileTemplate('<a href="/collections/{h}/">x</a>')({ h: 'anelli' });
  assert.equal(r, '<a href="/collections/anelli/">x</a>');
});

test('attributo interpolato: escape del valore', () => {
  const r = compileTemplate('<a title="{t}">x</a>')({ t: 'a"b' });
  assert.equal(r, '<a title="a&quot;b">x</a>');
});

test(':if truthy → reso', () => {
  const r = compileTemplate('<p :if="show">ciao</p>')({ show: true });
  assert.equal(r, '<p>ciao</p>');
});

test(':if falsy → stringa vuota', () => {
  const r = compileTemplate('<p :if="show">ciao</p>')({ show: false });
  assert.equal(r, '');
});

test(':if rimuove solo l\'attributo direttiva, tiene gli altri', () => {
  const r = compileTemplate('<p :if="ok" class="x">ciao</p>')({ ok: true });
  assert.equal(r, '<p class="x">ciao</p>');
});

test(':each ripete l\'elemento con scope dell\'item', () => {
  const r = compileTemplate('<li :each="x in items">{x}</li>')({ items: ['a', 'b', 'c'] });
  assert.equal(r, '<li>a</li><li>b</li><li>c</li>');
});

test(':each con indice', () => {
  const r = compileTemplate('<li :each="(x, i) in items">{i}:{x}</li>')({ items: ['a', 'b'] });
  assert.equal(r, '<li>0:a</li><li>1:b</li>');
});

test(':each su oggetti con attributi interpolati', () => {
  const tpl = '<a class="cat" :each="c in cats" href="/c/{c.handle}/">{c.title}</a>';
  const r = compileTemplate(tpl)({ cats: [{ handle: 'anelli', title: 'Anelli' }, { handle: 'collane', title: 'Collane' }] });
  assert.equal(r, '<a class="cat" href="/c/anelli/">Anelli</a><a class="cat" href="/c/collane/">Collane</a>');
});

test(':each su lista vuota / null → nulla', () => {
  const t = compileTemplate('<li :each="x in items">{x}</li>');
  assert.equal(t({ items: [] }), '');
  assert.equal(t({ items: null }), '');
});

test(':each + :if combinati: filtro per iterazione', () => {
  const tpl = '<li :each="n in nums" :if="n > 1">{n}</li>';
  const r = compileTemplate(tpl)({ nums: [1, 2, 3] });
  assert.equal(r, '<li>2</li><li>3</li>');
});

test('elementi annidati con :each interno', () => {
  const tpl = '<ul><li :each="x in items"><span>{x}</span></li></ul>';
  const r = compileTemplate(tpl)({ items: ['a', 'b'] });
  assert.equal(r, '<ul><li><span>a</span></li><li><span>b</span></li></ul>');
});

test('elementi void (img) gestiti senza tag di chiusura', () => {
  const r = compileTemplate('<figure><img src="{u}" alt="x"><figcaption>{c}</figcaption></figure>')({ u: '/a.jpg', c: 'foto' });
  assert.equal(r, '<figure><img src="/a.jpg" alt="x"><figcaption>foto</figcaption></figure>');
});

test('tag annidati con lo stesso nome: chiusura corretta', () => {
  const tpl = '<div class="out"><div class="in">{v}</div></div>';
  assert.equal(compileTemplate(tpl)({ v: 'x' }), '<div class="out"><div class="in">x</div></div>');
});

test('commenti HTML preservati verbatim', () => {
  const src = '<div><!-- nota --><p>{v}</p></div>';
  assert.equal(compileTemplate(src)({ v: 'x' }), '<div><!-- nota --><p>x</p></div>');
});

test('<include>: inserisce un partial con props interpolate', () => {
  const card = compileTemplate('<a class="card" href="/c/{handle}/">{title}</a>');
  const page = compileTemplate('<div><include src="./card.biagio" title="{c.title}" handle="{c.handle}" /></div>', { resolve: () => card });
  const r = page({ c: { title: 'Anelli', handle: 'anelli' } });
  assert.equal(r, '<div><a class="card" href="/c/anelli/">Anelli</a></div>');
});

test('<include>: una prop {expr} piena passa il valore grezzo (oggetto)', () => {
  const card = compileTemplate('<span>{item.title} — {item.price}</span>');
  const page = compileTemplate('<include src="./c.biagio" item="{p}" />', { resolve: () => card });
  assert.equal(page({ p: { title: 'Oro', price: 189 } }), '<span>Oro — 189</span>');
});

test('<include>: output del partial NON è ri-escapato (HTML fidato)', () => {
  const card = compileTemplate('<b>{title}</b>');
  const page = compileTemplate('<div><include src="./c.biagio" title="{t}" /></div>', { resolve: () => card });
  // il valore di title viene escapato dentro il partial, ma i tag del partial restano HTML
  assert.equal(page({ t: '<x>' }), '<div><b>&lt;x&gt;</b></div>');
});

test('<include> dentro :each: un partial per item', () => {
  const card = compileTemplate('<li>{c.title}</li>');
  // :each va su un elemento reale; si cicla avvolgendo l'<include>
  const wrap = compileTemplate('<ul><span :each="x in items"><include src="./c.biagio" c="{x}" /></span></ul>', { resolve: () => card });
  const r = wrap({ items: [{ title: 'A' }, { title: 'B' }] });
  assert.equal(r, '<ul><span><li>A</li></span><span><li>B</li></span></ul>');
});

test('<include>: prop booleana', () => {
  const card = compileTemplate('<a>{featured ? "★" : "-"}</a>');
  const page = compileTemplate('<include src="./c.biagio" featured />', { resolve: () => card });
  assert.equal(page({}), '<a>★</a>');
});

test('<include> senza resolver → errore chiaro', () => {
  assert.throws(() => compileTemplate('<include src="./x.biagio" />'), /richiede un resolver/);
});

test(':each valido con markup multilinea', () => {
  const tpl = `<div class="cats">
    <a class="cat" :each="c in cats" href="/c/{c.handle}/">
      <div class="name">{c.title}</div>
    </a>
  </div>`;
  const r = compileTemplate(tpl)({ cats: [{ handle: 'a', title: 'A' }] });
  assert.match(r, /<a class="cat" href="\/c\/a\/">/);
  assert.match(r, /<div class="name">A<\/div>/);
});
