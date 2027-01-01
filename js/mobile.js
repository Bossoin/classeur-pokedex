// Le Classeur — version mobile
// Deux façons de l'utiliser :
//  • « Connecté au PC » : la page est servie par serve.js (Lancer_mobile.bat) sur le Wi-Fi de la maison.
//    Même collection, mêmes photos, même cache que la version ordinateur.
//  • « Autonome » : la page est ouverte sans le serveur (hébergée ailleurs). La collection est gardée
//    dans le téléphone et les données TCGdex sont demandées directement à l'API.
{
const DEX = window.POKEDEX, TOTAL = DEX.length;
const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(4, '0');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = v => v == null ? '—' : v.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: v < 10 ? 2 : 0, maximumFractionDigits: 2 });
const GEN_NAMES = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'];
const GEN_REGIONS = ['Kanto', 'Johto', 'Hoenn', 'Sinnoh', 'Unys', 'Kalos', 'Alola', 'Galar', 'Paldea'];
const PRESETS = [
  { cols: 2, rows: 2, label: '4', sub: '2 × 2' },
  { cols: 3, rows: 3, label: '9', sub: '3 × 3' },
  { cols: 4, rows: 3, label: '12', sub: '4 × 3' },
  { cols: 4, rows: 4, label: '16', sub: '4 × 4' },
];

let col = {}, fmt = { cols: 3, rows: 3, startRight: false }, prefs = { lang: 'fr' };
const perPage = () => fmt.cols * fmt.rows;
const pageCount = () => Math.ceil(TOTAL / perPage());
const isOwned = n => !!col[n]?.owned;

// =====================================================================
// Stockage : serveur du PC ou téléphone seul
// =====================================================================
const TCG = 'https://api.tcgdex.net/v2';
const CARD_LANGS = ['fr', 'en', 'de', 'es', 'it', 'pt', 'ja', 'zh-tw', 'zh-cn', 'id', 'th'];
const SET_LANGS = [...CARD_LANGS, 'ko'];
const LOCAL_KEY = 'classeur-mobile-v1';

// petit magasin clé → valeur dans IndexedDB (photos et cache TCGdex en mode autonome)
const kv = (() => {
  let dbp;
  const open = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('classeur-mobile', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const run = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const t = db.transaction('kv', mode), q = fn(t.objectStore('kv'));
    t.oncomplete = () => res(q.result); t.onerror = () => rej(t.error);
  }));
  return {
    get: k => run('readonly', s => s.get(k)).catch(() => undefined),
    set: (k, v) => run('readwrite', s => s.put(v, k)),
    del: k => run('readwrite', s => s.delete(k)).catch(() => {}),
  };
})();

async function getJSON(url, tries = 2) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 600)); }
  }
}

const Store = {
  mode: 'local',
  photoUrls: new Map(), // mode autonome : id de photo → URL blob:
  async init() {
    try {
      const r = await fetch('api/collection', { cache: 'no-store' });
      if (r.ok && (r.headers.get('content-type') || '').includes('json')) {
        this.mode = 'server';
        return r.json();
      }
    } catch {}
    this.mode = 'local';
    let d = {};
    try { d = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}'); } catch {}
    if (!d.collection) { const k = await kv.get('collection'); if (k) d = k; }
    for (const c of Object.values(d.collection || {})) if (c.card?.photo) {
      const b = await kv.get('photo:' + c.card.id);
      if (b) this.photoUrls.set(c.card.id, URL.createObjectURL(b));
    }
    return d;
  },
  async save(doc) {
    if (this.mode === 'server') {
      const r = await fetch('api/collection', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc) });
      if (!r.ok) throw new Error(r.status);
      return;
    }
    const s = JSON.stringify(doc);
    try { localStorage.setItem(LOCAL_KEY, s); } catch {}
    await kv.set('collection', doc); // copie de secours (localStorage peut être vidé par le navigateur)
  },
  photoSrc(card) {
    if (!card?.photo) return null;
    return this.mode === 'server' ? `photos/${encodeURIComponent(card.id)}.jpg?v=${card.photoV || 0}` : this.photoUrls.get(card.id) || null;
  },
  async putPhoto(id, blob, fromSync) {
    if (this.mode === 'server') {
      const r = await fetch(`api/photo/${id}`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      if (!r.ok) throw new Error(r.status);
      return;
    }
    await kv.set('photo:' + id, blob);
    if (!fromSync) Sync.pushPhoto(id, blob);
    const old = this.photoUrls.get(id); if (old) URL.revokeObjectURL(old);
    this.photoUrls.set(id, URL.createObjectURL(blob));
  },
  dropPhoto(id) {
    if (this.mode === 'server') return fetch(`api/photo/${id}`, { method: 'DELETE' }).catch(() => {});
    const old = this.photoUrls.get(id); if (old) URL.revokeObjectURL(old);
    this.photoUrls.delete(id); Sync.dropPhoto(id); return kv.del('photo:' + id);
  },
  // ----- données TCGdex (même format que le cache du serveur) -----
  sets(refresh) {
    if (this.mode === 'server') return getJSON('api/tcg/sets' + (refresh ? '?refresh=1' : ''));
    return localBundle('sets', SET_LANGS, l => `${l}/sets`, refresh);
  },
  pokemon(n, refresh) {
    if (this.mode === 'server') return getJSON(`api/tcg/pokemon/${n}` + (refresh ? '?refresh=1' : ''));
    return localBundle('pk:' + n, CARD_LANGS, l => `${l}/cards?dexId=eq:${n}`, refresh);
  },
  async card(lang, id, refresh) {
    if (this.mode === 'server') return (await getJSON(`api/tcg/card/${lang}/${encodeURIComponent(id)}` + (refresh ? '?refresh=1' : ''))).data;
    const key = `card:${lang}:${id}`, old = await kv.get(key);
    if (old && !refresh) return old.data;
    try { const data = await getJSON(`${TCG}/${lang}/cards/${encodeURIComponent(id)}`); kv.set(key, { date: new Date().toISOString(), data }).catch(() => {}); return data; }
    catch (e) { if (old) return old.data; throw e; }
  },
};
// même logique que bundle() dans serve.js, mais côté téléphone
async function localBundle(key, langs, pathFor, refresh) {
  const old = await kv.get('tcg:' + key);
  const todo = refresh || !old ? langs : (old.failed || []);
  if (!todo.length) return old;
  const out = { ...(old?.langs || {}) }, failed = [];
  await Promise.all(todo.map(async l => { try { out[l] = await getJSON(`${TCG}/${pathFor(l)}`); } catch { failed.push(l); } }));
  if (failed.length === todo.length && old) return { ...old, stale: true };
  if (failed.length === langs.length) throw new Error('TCGdex ne répond pas');
  const doc = { date: refresh || !old ? new Date().toISOString() : old.date, langs: out, failed };
  kv.set('tcg:' + key, doc).catch(() => {});
  return doc;
}

// =====================================================================
// Sauvegarde automatique sur GitHub (dépôt PRIVÉ, à toi)
// La clé d'accès reste dans ce téléphone : elle n'est jamais dans le code ni sur le site.
// Fichiers dans le dépôt : collection.json + photos/<id>.jpg
// =====================================================================
const SYNC_KEY = 'classeur-github';
const b64utf8 = s => { const u = new TextEncoder().encode(s); let t = ''; for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(t); };
const utf8b64 = b => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), c => c.charCodeAt(0)));
const blob64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
const Sync = {
  cfg: null, sha: {}, busy: Promise.resolve(), pending: null, conflict: null,
  load() { try { this.cfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null'); } catch { this.cfg = null; } },
  get on() { return Store.mode === 'local' && !!this.cfg?.token; },
  async api(path, opts = {}, raw) {
    const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repo)}${path}`, {
      ...opts, cache: 'no-store',
      headers: { Authorization: `Bearer ${this.cfg.token}`, Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    if (r.status === 404) return null;
    if (!r.ok) { const e = new Error('GitHub ' + r.status); e.status = r.status; throw e; }
    return raw ? r.blob() : r.json();
  },
  async getFile(p) { const f = await this.api(`/contents/${p}`); if (f) this.sha[p] = f.sha; else delete this.sha[p]; return f; },
  async putFile(p, content, message) {
    for (let i = 0; i < 2; i++) {
      if (!(p in this.sha)) await this.getFile(p);
      try {
        const r = await this.api(`/contents/${p}`, { method: 'PUT', body: JSON.stringify({ message, content, sha: this.sha[p] }) });
        this.sha[p] = r.content.sha; return;
      } catch (e) { if (i || ![409, 422].includes(e.status)) throw e; delete this.sha[p]; } // sha périmé : on relit et on réessaie
    }
  },
  async delFile(p) {
    if (!(p in this.sha)) await this.getFile(p);
    if (!this.sha[p]) return;
    await this.api(`/contents/${p}`, { method: 'DELETE', body: JSON.stringify({ message: 'Photo retirée', sha: this.sha[p] }) }).catch(() => {});
    delete this.sha[p];
  },
  // file d'attente : une opération GitHub à la fois
  run(fn) { this.busy = this.busy.then(fn).then(() => this.ok(), e => this.fail(e)); return this.busy; },
  ok() { localStorage.setItem(SYNC_KEY + '-last', new Date().toISOString()); this.render(); },
  fail(e) {
    this.err = e.status === 401 ? 'Clé refusée ou expirée : recrée une clé et reconnecte-toi.'
      : e.status === 403 ? 'La clé n\'a pas le droit d\'écrire dans ce dépôt (Contents : Read and write).'
      : 'GitHub injoignable : la sauvegarde sera refaite au prochain changement.';
    this.render();
  },
  pushCollection(doc) {
    if (!this.on || this.conflict) return;
    clearTimeout(this.pending);
    this.pending = setTimeout(() => this.run(async () => {
      this.err = null;
      await this.putFile('collection.json', b64utf8(JSON.stringify(doc, null, 1)), `Collection : ${Object.keys(doc.collection).length} Pokémon`);
    }), 1500);
  },
  pushPhoto(id, blob) { if (this.on) this.run(async () => this.putFile(`photos/${id}.jpg`, await blob64(blob), 'Photo de carte')); },
  dropPhoto(id) { if (this.on) this.run(() => this.delFile(`photos/${id}.jpg`)); },
  // remplace la collection du téléphone par celle de GitHub (photos comprises)
  async applyRemote(doc) {
    col = doc.collection || {}; fmt = { ...fmt, ...(doc.format || {}) }; prefs = { ...prefs, ...(doc.prefs || {}) };
    localSaved = doc.saved || null; applyFade();
    await Store.save({ collection: col, format: fmt, prefs, saved: localSaved });
    for (const c of Object.values(col)) if (c.card?.photo && !Store.photoUrls.has(c.card.id)) {
      try { const b = await this.api(`/contents/photos/${encodeURIComponent(c.card.id)}.jpg`, {}, true); if (b) await Store.putPhoto(c.card.id, b, true); } catch {}
    }
    refresh();
  },
  async pushAll() {
    await this.putFile('collection.json', b64utf8(JSON.stringify(currentDoc(), null, 1)), 'Première sauvegarde du téléphone');
    for (const c of Object.values(col)) if (c.card?.photo) {
      const b = await kv.get('photo:' + c.card.id);
      if (b) await this.putFile(`photos/${c.card.id}.jpg`, await blob64(b), 'Photo de carte');
    }
  },
  async connect(owner, repo, token) {
    this.cfg = { owner: owner.trim(), repo: repo.trim(), token: token.trim() }; this.sha = {}; this.err = null; this.conflict = null;
    this.render('Connexion…');
    try {
      const info = await this.api('');
      if (!info) throw Object.assign(new Error(), { status: 404 });
      if (!info.private) { this.cfg = null; return this.render(null, 'Ce dépôt est public : tout le monde verrait ta collection. Choisis un dépôt privé.'); }
      localStorage.setItem(SYNC_KEY, JSON.stringify(this.cfg));
      await this.reconcile(true);
    } catch (e) {
      this.cfg = null;
      this.render(null, e.status === 404 ? 'Dépôt introuvable : vérifie le nom du compte, du dépôt, et que la clé y a accès.'
        : e.status === 401 ? 'Clé refusée : vérifie que tu l\'as copiée en entier.' : 'Connexion impossible (' + (e.message || 'réseau') + ').');
    }
  },
  // compare le téléphone et GitHub au démarrage ou à la connexion
  async reconcile(first) {
    const f = await this.getFile('collection.json');
    const remote = f ? JSON.parse(utf8b64(f.content)) : null;
    const nLocal = Object.keys(col).length, nRemote = Object.keys(remote?.collection || {}).length;
    if (!remote) { await this.run(() => this.pushAll()); return toast('Collection sauvegardée sur GitHub'); }
    if (!nLocal) { await this.applyRemote(remote); this.ok(); return toast(`Collection récupérée depuis GitHub : ${nRemote} Pokémon`); }
    if (remote.saved && remote.saved === localSaved) return this.ok();
    if (!first && remote.saved && localSaved && remote.saved > localSaved) { await this.applyRemote(remote); this.ok(); return toast('Collection mise à jour depuis GitHub'); }
    if (!first && remote.saved && localSaved && remote.saved < localSaved) return this.pushCollection(currentDoc());
    this.conflict = { remote, nLocal, nRemote }; this.render();
  },
  async choose(useRemote) {
    const { remote } = this.conflict; this.conflict = null;
    if (useRemote) { await this.applyRemote(remote); this.ok(); toast('Collection de GitHub reprise'); }
    else { await this.run(() => this.pushAll()); toast('Collection du téléphone envoyée sur GitHub'); }
  },
  disconnect() { localStorage.removeItem(SYNC_KEY); this.cfg = null; this.sha = {}; this.conflict = null; this.err = null; this.render(); toast('Sauvegarde GitHub désactivée'); },
  render(busy, error) {
    const box = $('#sync-box'); if (!box) return;
    if (Store.mode !== 'local') { box.innerHTML = '<p class="hint">Sur le PC, la collection est déjà enregistrée dans le dossier du Classeur.</p>'; return; }
    if (!this.cfg?.token || busy || error) {
      const c = this.cfg || {};
      box.innerHTML = `<p class="hint">Ta collection et tes photos sont copiées automatiquement dans un dépôt GitHub <b>privé</b> à toi. Sur un nouveau téléphone, reconnecte-toi ici pour tout retrouver.</p>
        <form class="manual" id="sync-form">
          <div class="mgrid">
            <label>Compte GitHub<input name="owner" value="${esc(c.owner || '')}" placeholder="ton-pseudo-github" autocomplete="off" autocapitalize="off" required></label>
            <label>Dépôt privé<input name="repo" value="${esc(c.repo || 'classeur-pokedex-donnees')}" autocomplete="off" autocapitalize="off" required></label>
          </div>
          <label>Clé d'accès (commence par github_pat_)<input name="token" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required></label>
          ${error ? `<p class="hint warn">${esc(error)}</p>` : ''}
          <div class="mact" style="margin-top:12px"><button class="btn primary" type="submit" ${busy ? 'disabled' : ''}>${busy ? esc(busy) : 'Connecter'}</button></div>
          <p class="hint" style="margin-top:10px">Pas encore de clé ? <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener" style="color:var(--lavande)">Créer une clé sur GitHub ↗</a> : accès à ce dépôt seulement, permission « Contents : Read and write ».</p>
        </form>`;
      return;
    }
    const last = localStorage.getItem(SYNC_KEY + '-last');
    box.innerHTML = this.conflict ? `<p class="hint warn">Le téléphone et GitHub ont chacun une collection différente. Laquelle garder ?</p>
        <button class="row" id="sync-remote">⬇ Reprendre celle de GitHub (${this.conflict.nRemote} Pokémon${this.conflict.remote.saved ? ', du ' + new Date(this.conflict.remote.saved).toLocaleDateString('fr-FR') : ''})</button>
        <button class="row" id="sync-local">⬆ Garder celle du téléphone (${this.conflict.nLocal} Pokémon) et l'envoyer</button>`
      : `<p class="hint">✓ Connecté à <b>${esc(this.cfg.owner)}/${esc(this.cfg.repo)}</b>${last ? ' · dernière sauvegarde ' + new Date(last).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : ''}</p>
        ${this.err ? `<p class="hint warn">${esc(this.err)}</p>` : ''}
        <button class="row" id="sync-now">↻ Sauvegarder maintenant</button>
        <button class="row" id="sync-off">Déconnecter ce téléphone</button>`;
  },
};
let localSaved = null;
const currentDoc = () => ({ collection: col, format: fmt, prefs, saved: localSaved });
document.addEventListener('submit', e => {
  if (e.target.id !== 'sync-form') return;
  e.preventDefault(); const f = new FormData(e.target);
  Sync.connect(f.get('owner'), f.get('repo'), f.get('token'));
});
document.addEventListener('click', e => {
  if (e.target.id === 'sync-now') { Sync.err = null; Sync.run(() => Sync.pushAll()).then(() => toast(Sync.err || 'Sauvegardé sur GitHub')); }
  if (e.target.id === 'sync-off') Sync.disconnect();
  if (e.target.id === 'sync-remote') Sync.choose(true);
  if (e.target.id === 'sync-local') Sync.choose(false);
});

let saveT, saving = Promise.resolve();
function save() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    localSaved = new Date().toISOString();
    const doc = currentDoc();
    saving = saving.then(() => Store.save(doc)).then(() => setOffline(false)).catch(() => setOffline(true));
    Sync.pushCollection(doc);
  }, 250);
}
function setOffline(off) {
  let b = $('#offline');
  if (!off) return b?.remove();
  if (b) return;
  b = document.createElement('div'); b.id = 'offline';
  b.textContent = Store.mode === 'server'
    ? '⚠ Le PC ne répond pas : tes modifications ne sont pas enregistrées. Vérifie que Lancer_mobile.bat tourne et que tu es sur le même Wi-Fi.'
    : '⚠ Impossible d\'enregistrer dans ce téléphone (mode navigation privée ?). Pense à sauvegarder ta collection.';
  document.body.prepend(b);
}
const cardImg = (card, q = 'low') => Store.photoSrc(card) || (card?.image ? `${card.image}/${q}.webp` : null);
const dropPhoto = n => { const c = col[n]?.card; if (c?.photo) Store.dropPhoto(c.id); };

// Cardmarket
const CM_LANG = { en: 1, fr: 2, de: 3, es: 4, it: 5, 'zh-cn': 6, ja: 7, pt: 8, ko: 10, 'zh-tw': 11 };
const cmUrl = (idProduct, lang) => `https://www.cardmarket.com/fr/Pokemon/Products?idProduct=${encodeURIComponent(idProduct)}${CM_LANG[lang] ? '&language=' + CM_LANG[lang] : ''}`;
// offres Near Mint (ou mieux) dans la langue de la carte, triées du moins cher au plus cher
const cmNmUrl = (idProduct, lang) => cmUrl(idProduct, lang) + '&minCondition=2&sortBy=price_asc';
const cmSearch = q => `https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(q)}`;

// =====================================================================
// Interface
// =====================================================================
const state = { view: 'binder', page: 0, filter: 'all', q: '' };

function renderStats() {
  const owned = DEX.filter(p => isOwned(p.n));
  $('#st-owned').textContent = owned.length;
  $('#st-pct').textContent = (owned.length / TOTAL * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %';
  $('#st-value').textContent = eur(owned.reduce((s, p) => s + (col[p.n].price?.eur || 0), 0));
  $('#gens').innerHTML = GEN_NAMES.map((g, i) => {
    const list = DEX.filter(p => p.g === i + 1), have = list.filter(p => isOwned(p.n)).length;
    return `<button class="gen ${have === list.length ? 'done' : ''}" data-gen="${i + 1}">
      <b>Gén. ${g}</b><small>${GEN_REGIONS[i]} · ${have}/${list.length}</small>
      <div class="bar"><i style="width:${have / list.length * 100}%"></i></div></button>`;
  }).join('');
}

function slotHTML(p) {
  if (!p) return `<div class="slot empty"></div>`;
  const c = col[p.n];
  if (c?.owned) {
    const im = cardImg(c.card);
    const inner = im ? `<img class="cardimg" loading="lazy" src="${esc(im)}" alt="${esc(p.fr)}">`
      : `<div class="noncard"><b>#${pad(p.n)}</b><img loading="lazy" src="${LineArt.artUrl(p.n)}" alt=""><small>${esc(p.fr)}</small></div>`;
    return `<button class="slot owned" data-n="${p.n}">${inner}<div class="check">✓</div>${c.price?.eur != null ? `<div class="badge">${eur(c.price.eur)}</div>` : ''}</button>`;
  }
  const st = prefs.style || 'color';
  if (st === 'color' && window.TYPES) {
    const ts = TYPES.dex[p.n - 1].map(t => TYPES.names[t]);
    return `<button class="slot missing" data-n="${p.n}"><div class="divider col" style="--t1:${ts[0][1]}">
      <div class="num">${pad(p.n)}</div><div class="name">${esc(p.fr)}</div>
      <div class="draw"><img loading="lazy" src="${LineArt.artUrl(p.n)}" alt=""></div>
      <div class="types">${ts.map(([nm, c]) => `<i style="background:${c}">${nm}</i>`).join('')}</div></div></button>`;
  }
  return `<button class="slot missing" data-n="${p.n}"><div class="divider">
    <div class="num">${pad(p.n)}</div><div class="name">${esc(p.fr)}</div>
    <div class="draw"><img data-line="${p.n}" data-style="${st === 'gray' ? 'gray' : 'line'}" alt=""></div></div></button>`;
}
// style des intercalaires du classeur (même choix que la page à imprimer)
const ART_STYLES = [['color', 'Couleur officielle'], ['line', 'Dessin au trait'], ['gray', 'Niveaux de gris']];
// transparence des intercalaires des Pokémon manquants (0 à 99 %)
const fadeOf = () => Number.isFinite(+prefs.fade) ? Math.max(0, Math.min(99, +prefs.fade)) : 50;
function applyFade() {
  document.body.style.setProperty('--fade', fadeOf() / 100);
  const r = $('#fade'); if (r) { r.value = fadeOf(); $('#fade-val').textContent = fadeOf() + ' %'; }
}
document.addEventListener('input', e => { if (e.target.id === 'fade') { prefs.fade = +e.target.value; applyFade(); save(); } });
function renderArtStyle() {
  applyFade();
  const cur = prefs.style || 'color';
  $('#art-styles').innerHTML = ART_STYLES.map(([v, l]) => `<button class="chip ${v === cur ? 'on' : ''}" data-art="${v}">${l}</button>`).join('');
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-art]'); if (!b) return;
  prefs.style = b.dataset.art; save(); renderArtStyle(); renderBinder(); if (state.view === 'grid') renderGrid();
});

// dessin noir & blanc chargé quand l'emplacement devient visible
const lineIO = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) {
    const img = e.target; lineIO.unobserve(img);
    LineArt.get(+img.dataset.line, 200, img.dataset.style || 'line').then(src => img.src = src).catch(() => {});
  }
}, { rootMargin: '200px' });
const hydrate = root => root.querySelectorAll('img[data-line]:not([src])').forEach(i => lineIO.observe(i));

// ---------- Classeur : une page par écran, on glisse pour tourner ----------
// sur ordinateur (écran large) : double page comme un vrai classeur ouvert
const WIDE = matchMedia('(min-width: 900px)');
const perView = () => WIDE.matches ? 2 : 1;
const offset = () => WIDE.matches && fmt.startRight ? 1 : 0; // verso de la couverture laissé vide
function renderBinder() {
  const pp = perPage(), n = pageCount();
  $('#binder').style.setProperty('--cols', fmt.cols);
  $('#binder').style.setProperty('--rows', fmt.rows);
  const blank = msg => `<div class="page blank"><div class="sheetp"><div class="blank-msg">${msg}</div></div><div class="pageno-in">&nbsp;</div></div>`;
  let html = offset() ? blank('<img src="assets/icones/icon-192.png" alt="">Pokédex national') : '';
  for (let k = 0; k < n; k++) {
    const list = DEX.slice(k * pp, k * pp + pp);
    html += `<div class="page" data-k="${k}"><div class="sheetp"><div class="pockets" style="--cols:${fmt.cols}">
      ${Array.from({ length: pp }, (_, i) => slotHTML(list[i])).join('')}</div></div>
      <div class="pageno-in">page ${k + 1} · #${pad(list[0].n)} → #${pad(list[list.length - 1].n)}</div></div>`;
  }
  if (WIDE.matches && (n + offset()) % 2) html += blank('Fin du classeur');
  $('#pages').innerHTML = html;
  hydrate($('#pages'));
  requestAnimationFrame(() => goPage(state.page, false));
}
function goPage(k, smooth = true) {
  state.page = Math.max(0, Math.min(pageCount() - 1, k));
  let i = state.page + offset();
  if (WIDE.matches) i -= i % 2;
  const w = $('#pages').children[0]?.offsetWidth || 0; // toutes les pages ont la même largeur
  $('#pages').scrollTo({ left: i * w, behavior: smooth ? 'smooth' : 'instant' });
  updatePager();
}
function updatePager() {
  const n = pageCount();
  if (WIDE.matches) {
    let i = state.page + offset(); i -= i % 2;
    const a = Math.max(1, i - offset() + 1), b = Math.min(n, i - offset() + 2);
    $('#pageno').textContent = `${a === b ? 'page ' + a : `pages ${a}–${b}`} / ${n}`;
    $('#prev').disabled = i === 0; $('#next').disabled = i + 2 >= n + offset();
    const sl = $('#page-slider');
    sl.max = Math.ceil((n + offset()) / 2) - 1;
    if (!sliding) sl.value = i / 2;
    return;
  }
  $('#pageno').textContent = `page ${state.page + 1} / ${n}`;
  $('#prev').disabled = state.page === 0; $('#next').disabled = state.page >= n - 1;
}
let scrollT;
$('#pages').addEventListener('scroll', () => {
  clearTimeout(scrollT);
  scrollT = setTimeout(() => {
    const w = $('#pages').children[0]?.offsetWidth;
    if (w) { state.page = Math.max(0, Math.min(pageCount() - 1, Math.round($('#pages').scrollLeft / w) - offset())); updatePager(); }
  }, 60);
}, { passive: true });
WIDE.addEventListener('change', () => renderBinder());
// sur PC : barre à cliquer-glisser pour parcourir le classeur (une position = une double page)
let sliding = false;
$('#page-slider').addEventListener('input', e => { sliding = true; goPage(Math.max(0, +e.target.value * 2 - offset()), false); });
$('#page-slider').addEventListener('change', () => { sliding = false; updatePager(); });
function goToNumber(n) {
  closeSheets();
  if (state.q) { state.q = ''; $('#search').value = ''; }
  setView('binder');
  goPage(Math.floor((n - 1) / perPage()));
  const el = document.querySelector(`#pages .slot[data-n="${n}"]`);
  if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
  window.scrollTo({ top: $('#binder').offsetTop - 70, behavior: 'smooth' });
}

// ---------- Grille ----------
function matches(p) {
  const q = state.q.trim().toLowerCase();
  if (q && !(String(p.n) === q.replace(/^#?0*/, '') || p.fr.toLowerCase().includes(q) || p.en.toLowerCase().includes(q))) return false;
  if (state.filter === 'owned' && !isOwned(p.n)) return false;
  if (state.filter === 'missing' && isOwned(p.n)) return false;
  return true;
}
function renderGrid() {
  const list = DEX.filter(matches);
  $('#grid').innerHTML = list.length ? list.map(slotHTML).join('') : `<p class="loading">Aucun Pokémon ne correspond.</p>`;
  hydrate($('#grid'));
}
function setView(v) {
  const changed = state.view !== v;
  state.view = v;
  document.body.classList.toggle('binder-mode', v === 'binder');
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === v));
  $('#binder').hidden = v !== 'binder'; $('#grid').hidden = v !== 'grid';
  if (v === 'grid') renderGrid();
  else if (changed) requestAnimationFrame(() => goPage(state.page, false));
}
function refresh() {
  renderStats();
  renderBinder();
  if (state.view === 'grid') renderGrid();
}
// met à jour un seul emplacement (évite de tout redessiner)
function refreshSlot(n) {
  renderStats();
  const p = DEX[n - 1];
  document.querySelectorAll(`.slot[data-n="${n}"]`).forEach(el => {
    const t = document.createElement('div'); t.innerHTML = slotHTML(p);
    const fresh = t.firstElementChild; el.replaceWith(fresh); hydrate(fresh.parentElement);
  });
  if (state.view === 'grid' && state.filter !== 'all') renderGrid();
}

// =====================================================================
// Fiche d'un Pokémon (choix de la carte, versions, cote)
// =====================================================================
const LANGS = [
  ['fr', 'Français'], ['en', 'Anglais'], ['de', 'Allemand'], ['es', 'Espagnol'], ['it', 'Italien'],
  ['pt', 'Portugais'], ['ja', 'Japonais'], ['ko', 'Coréen'], ['zh-tw', 'Chinois trad.'], ['zh-cn', 'Chinois simpl.'], ['id', 'Indonésien'], ['th', 'Thaï'],
];
const IS_POCKET = c => /^(P-A|P-B|[AB]\d+[a-z]?)-/.test(c.id) || /\/tcgp\//.test(c.image || '');
const JA_KO = DEX.filter(p => p.ja && p.ko).map(p => [p.ja, p.ko]).sort((a, b) => b[0].length - a[0].length);
let setsCache = null, setsFresh = false; const cardsCache = {};
const pick = { lang: 'fr', q: '', onlyImg: false, detail: null };

function allSets(refresh) {
  if (refresh) setsFresh = true;
  if (refresh || !setsCache) {
    setsCache = Store.sets(refresh).then(d => Object.fromEntries(Object.entries(d.langs)
      .map(([l, list]) => [l, Object.fromEntries((list || []).map((s, i) => [s.id, { name: s.name, order: i }]))])));
    setsCache.catch(() => setsCache = null);
  }
  return setsCache.catch(() => ({}));
}
function loadCards(n, refresh) {
  const koName = name => JA_KO.reduce((t, [ja, ko]) => t.split(ja).join(ko), name);
  if (refresh) delete cardsCache[n];
  return cardsCache[n] ||= Promise.all([Store.pokemon(n, refresh), allSets()]).then(([doc, sets]) => {
    if (doc.failed?.length) delete cardsCache[n];
    const all = Object.entries(doc.langs).flatMap(([lang, cards]) => (cards || []).filter(c => !IS_POCKET(c)).map(c => {
      const setId = c.id.slice(0, c.id.length - c.localId.length - 1), s = sets[lang]?.[setId];
      return { ...c, lang, setId, setName: s?.name || setId, order: s?.order ?? -1 };
    }));
    // coréen : déduit des extensions japonaises (même code, mêmes numéros)
    const ko = sets.ko || {}, ja = sets.ja || {};
    const lastKo = Math.max(-1, ...Object.keys(ko).map(id => ja[id]?.order ?? -1));
    const kor = all.filter(c => c.lang === 'ja' && (ko[c.setId] || (lastKo >= 0 && c.order > lastKo)))
      .map(c => ({ ...c, lang: 'ko', src: 'ja', name: koName(c.name), setName: ko[c.setId]?.name || c.setName, guess: !ko[c.setId] }));
    return { cards: all.concat(kor), date: doc.date, stale: doc.stale, failed: doc.failed || [] };
  }).catch(() => { delete cardsCache[n]; return { cards: [], err: true }; });
}

const LANG_FR = { fr: 'français', en: 'anglais', de: 'allemand', es: 'espagnol', it: 'italien', pt: 'portugais', ja: 'japonais', ko: 'coréen', 'zh-tw': 'chinois trad.', 'zh-cn': 'chinois simpl.', id: 'indonésien', th: 'thaï' };
const priceLabel = (pr, card) => pr?.nm ? `Prix NM relevé (${(card?.lang || 'fr').toUpperCase()})` : pr?.manual ? 'Cote saisie à la main' : 'Tendance Cardmarket, toutes langues (indicative)';
document.addEventListener('submit', e => {
  if (e.target.id !== 'nm-form') return;
  e.preventDefault();
  const v = new FormData(e.target).get('nm'), c = col[current];
  if (v === '' || !c) return toast('Indique le prix NM en euros');
  const prev = c.price?.nm ? c.price.prev : c.price; // on garde la cote automatique pour pouvoir y revenir
  c.price = { eur: Math.round(+v * 100) / 100, date: new Date().toISOString(), nm: true, prev: prev || null };
  save(); refreshSlot(current); reopen(); toast(`Prix NM enregistré : ${eur(c.price.eur)}`);
});
document.addEventListener('click', e => {
  if (e.target.id !== 'nm-clear') return;
  const c = col[current]; if (!c?.price?.nm) return;
  c.price = c.price.prev || { eur: null, date: new Date().toISOString() };
  save(); refreshSlot(current); reopen(); toast('Retour à la cote automatique');
});

let current = null;
async function openSheet(n) {
  current = n; pick.detail = null; pick.q = '';
  const p = DEX[n - 1];
  showSheet('#sheet');
  drawSheet(p);
  const r = await loadCards(n);
  if (current !== n) return;
  Object.assign(pick, { all: r.cards, date: r.date, stale: r.stale, err: r.err, failed: r.failed });
  renderPicker();
}
function drawSheet(p) {
  const c = col[p.n], card = c?.card;
  $('#sheet-body').innerHTML = `
  <div class="dh">
    <div class="art"><img src="${LineArt.artUrl(p.n)}" alt=""></div>
    <div><div class="num">#${pad(p.n)} · Gén. ${GEN_NAMES[p.g - 1]} (${GEN_REGIONS[p.g - 1]})</div><h2>${esc(p.fr)}</h2><div class="en">${esc(p.en)}</div></div>
  </div>
  <div class="owned-toggle">
    ${c?.owned ? `<button class="btn ok" id="tg-owned">✓ Dans le classeur</button><button class="btn" id="tg-remove">Retirer</button>`
      : `<button class="btn primary" id="tg-owned">+ Je l'ai !</button>`}
    <button class="btn" id="tg-goto">📒 Voir la page</button>
  </div>
  ${card ? `<div class="cur-card">${cardImg(card) ? `<img src="${esc(cardImg(card))}" alt="">` : ''}
    <div><small>Ma carte <i class="lang inline">${esc((card.lang || 'fr').toUpperCase())}</i></small><b>${esc(card.name)}</b>
    <small>${esc(card.setName)} · ${esc(card.localId)}${card.rarity ? ' · ' + esc(card.rarity) : ''}</small>
    ${card.variant ? `<small>Version : ${esc(card.variant)}</small>` : ''}
    <div class="price">${eur(c.price?.eur)}</div><small>${priceLabel(c.price, card)}${c.price?.date ? ' · ' + new Date(c.price.date).toLocaleDateString('fr-FR') : ''}</small></div></div>
    <form class="nm-box" id="nm-form">
      <b>Prix NM ${esc(LANG_FR[card.lang || 'fr'] || '')}</b>
      <p class="hint">${card.cmId ? 'Ouvre les offres Near Mint dans la langue de ta carte, du moins cher au plus cher, puis note le 1er prix.' : 'Cherche ta carte sur Cardmarket, filtre sur la langue et l\'état NM, puis note le 1er prix.'}</p>
      <a class="btn" target="_blank" rel="noopener" href="${card.cmId ? cmNmUrl(card.cmId, card.lang || 'fr') : cmSearch(card.name || p.en)}">${card.cmId ? 'Voir les offres NM sur Cardmarket' : 'Chercher sur Cardmarket'} ↗</a>
      <div class="nm-row"><input name="nm" type="number" inputmode="decimal" step="0.01" min="0" placeholder="1er prix NM (€)" value="${c.price?.nm ? c.price.eur ?? '' : ''}" aria-label="Premier prix NM en euros">
        <button class="btn primary" type="submit">Enregistrer</button></div>
      ${c.price?.nm ? `<button type="button" class="vback" id="nm-clear">Effacer le prix NM et revenir à la cote automatique</button>` : ''}
    </form>` : ''}
  <h3>Quelle carte as-tu ? <small id="cards-count" style="color:var(--muted);font:400 14px Inter,sans-serif;text-transform:none"></small></h3>
  <p class="hint">Choisis la langue, touche ta carte puis sa version (normale, reverse, 1re édition…).</p>
  <div class="cache-bar"><span id="cache-info">…</span><button class="linkbtn" id="pick-update">↻ Mettre à jour</button></div>
  <div class="lang-chips" id="lang-chips"></div>
  <div class="pick-tools">
    <input type="search" id="pick-q" placeholder="Extension, n° de carte…" autocomplete="off">
    <label><input type="checkbox" id="pick-img" ${pick.onlyImg ? 'checked' : ''}> Avec image</label>
  </div>
  <button class="linkbtn" id="manual-open">✎ Pas dans la liste ? L'ajouter à la main (avec photo)</button>
  <div id="variant-box"></div>
  <div class="cards" id="cards"><p class="loading">Recherche des cartes dans toutes les langues…</p></div>`;
}
function renderPicker() {
  const n = current, all = pick.all || [];
  const counts = {}; all.forEach(c => counts[c.lang] = (counts[c.lang] || 0) + 1);
  const lang = pick.lang === 'all' || counts[pick.lang] ? pick.lang : 'all';
  $('#lang-chips').innerHTML = [['all', 'Toutes'], ...LANGS].filter(([l]) => l === 'all' || counts[l])
    .map(([l, name]) => `<button class="chip ${lang === l ? 'on' : ''}" data-lang="${l}" title="${name}">
      ${l === 'all' ? 'Toutes' : l.toUpperCase()} <small>${l === 'all' ? all.length : counts[l]}</small></button>`).join('');
  const q = pick.q.trim().toLowerCase();
  const list = all.filter(c => (lang === 'all' || c.lang === lang) && (!pick.onlyImg || c.image)
      && (!q || `${c.setName} ${c.setId} ${c.localId} ${c.name}`.toLowerCase().includes(q)))
    .sort((a, b) => (b.order - a.order) || a.setId.localeCompare(b.setId) || a.lang.localeCompare(b.lang));
  const mine = col[n]?.card;
  $('#cards-count').textContent = `${list.length} cartes`;
  const d = pick.date && new Date(pick.date).toLocaleDateString('fr-FR');
  $('#cache-info').textContent = pick.err ? 'TCGdex ne répond pas et ce Pokémon n\'est pas encore en mémoire.'
    : `Liste du ${d}${pick.stale ? ' · TCGdex injoignable' : ''}${pick.failed?.length ? ` · manquent : ${pick.failed.join(', ').toUpperCase()}` : ''}`;
  // on affiche par paquets de 60 pour rester fluide sur téléphone
  const html = c => `<button class="c ${mine?.id === c.id && (mine.lang || 'fr') === c.lang ? 'sel' : ''}" data-id="${esc(c.id)}" data-lang="${esc(c.lang)}">
    ${c.image ? `<img loading="lazy" src="${esc(c.image)}/low.webp" alt="">`
      : `<div class="noimg"><b>${esc(c.name)}</b><small>${esc(c.setName)}</small><em>${esc(c.localId)}</em><small>image indisponible</small></div>`}
    <i class="lang ${c.guess ? 'guess' : ''}">${esc(c.lang.toUpperCase())}${c.guess ? '?' : ''}</i><span>${esc(c.setName)} · ${esc(c.localId)}</span></button>`;
  const box = $('#cards');
  if (!list.length) { box.innerHTML = `<p class="loading">${pick.err ? 'Impossible de charger les cartes. Vérifie ta connexion puis touche « Mettre à jour ».' : 'Aucune carte avec ces filtres.'}</p>`; return; }
  let shown = 0;
  const more = () => {
    box.querySelector('.more')?.remove();
    box.insertAdjacentHTML('beforeend', list.slice(shown, shown + 60).map(html).join(''));
    shown += 60;
    if (shown < list.length) { box.insertAdjacentHTML('beforeend', '<div class="more" style="grid-column:1/-1;height:1px"></div>'); moreIO.observe(box.querySelector('.more')); }
  };
  box.innerHTML = ''; moreFn = more; more();
}
let moreFn = null;
const moreIO = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { moreIO.unobserve(e.target); moreFn?.(); } }), { root: $('#sheet'), rootMargin: '400px' });

// ---------- versions d'une carte et cote ----------
const VLABEL = { normal: 'Normale', reverse: 'Reverse', holo: 'Holo' };
const STAMP = { '1st-edition': '1re édition', 'w-promo': 'Promo W', 'pokemon-together': 'Pokémon Together', 'snowflake': 'Flocon', 'staff': 'Staff', 'prerelease': 'Avant-première' };
function variantsOf(c) {
  const cmBase = c.pricing?.cardmarket;
  const list = (c.variants_detailed || []).map((v, i) => {
    const t = (v.type || 'normal').toLowerCase(), cm = v.pricing?.cardmarket || null;
    const holoLike = t !== 'normal' || v.foil;
    const val = cm ? (holoLike ? (cm['trend-holo'] || cm.trend) : (cm.trend || cm['trend-holo'])) : null;
    const parts = [VLABEL[t] || v.type];
    if (v.foil) parts.push(`foil ${v.foil}`);
    (v.stamp || []).forEach(s => parts.push(STAMP[s] || `tampon ${s}`));
    if (v.size && v.size.toLowerCase() !== 'standard') parts.push(v.size);
    return { i, label: parts.join(' · '), eur: val || null, date: cm?.updated, cm: cm?.idProduct || v.thirdParty?.cardmarket || null };
  });
  const seen = new Set();
  let out = list.filter(v => { const k = v.label + '|' + v.eur; return seen.has(k) ? false : seen.add(k); });
  out = out.filter(v => v.eur != null || !out.some(w => w !== v && w.label === v.label && w.eur != null));
  const total = {}, idx = {};
  out.forEach(v => total[v.label] = (total[v.label] || 0) + 1);
  out.forEach(v => { if (total[v.label] > 1) v.label += ` · variante ${idx[v.label] = (idx[v.label] || 0) + 1}`; });
  if (!out.length) out.push({ i: -1, label: 'Normale', eur: cmBase?.trend ?? cmBase?.avg ?? null, date: cmBase?.updated, cm: cmBase?.idProduct || null });
  return out;
}
function cardInfo(c, lang, v) {
  return {
    card: { id: c.id, lang, name: c.name, localId: c.localId, setName: c.set?.name, rarity: c.rarity, image: c.image, variant: v.label, variantIdx: v.i, cmId: v.cm },
    price: { eur: v.eur, date: v.date || new Date().toISOString() }
  };
}
async function showVariants(id, lang) {
  const box = $('#variant-box');
  box.innerHTML = `<p class="loading">Chargement des versions…</p>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const entry = (pick.all || []).find(x => x.id === id && x.lang === lang);
    const c = await Store.card(entry?.src || lang, id), vs = variantsOf(c);
    if (entry?.src) { c.set = { ...c.set, name: entry.setName }; c.name = entry.name; }
    const en = DEX[current - 1].en;
    pick.detail = { c, lang, vs };
    box.innerHTML = `<div class="variants"><div class="vhead">
      ${c.image ? `<img src="${esc(c.image)}/high.webp" alt="">` : ''}
      <div><b>${esc(c.name)}</b> <i class="lang inline">${esc(lang.toUpperCase())}</i>
      <small>${esc(c.set?.name)} · ${esc(c.localId)}${c.rarity ? ' · ' + esc(c.rarity) : ''}${c.illustrator ? ' · ill. ' + esc(c.illustrator) : ''}</small></div></div>
      <p class="hint" style="margin-top:10px">Quelle version as-tu ?</p>
      ${entry?.src ? `<p class="hint warn">Version coréenne déduite de l'édition japonaise (image et cote japonaises)${entry.guess ? ' — extension récente, à vérifier' : ''}.</p>` : ''}
      ${vs.map((v, k) => `<div class="vrow"><button class="vbtn" data-k="${k}"><span>${esc(v.label)}</span><b>${eur(v.eur)}</b></button>
        <a class="cm" target="_blank" rel="noopener" href="${v.cm ? cmUrl(v.cm, lang) : cmSearch(en)}">Cardmarket ↗</a></div>`).join('')}
      <button class="vback" id="v-cancel">Annuler</button></div>`;
  } catch { box.innerHTML = `<p class="loading">Impossible de charger cette carte.</p>`; }
}
function chooseVariant(k) {
  const { c, lang, vs } = pick.detail, info = cardInfo(c, lang, vs[k]);
  dropPhoto(current);
  col[current] = { owned: true, ...info }; save();
  toast(`${info.card.name} (${lang.toUpperCase()}, ${info.card.variant}) rangé · ${eur(info.price.eur)}`);
  refreshSlot(current); reopen();
}
async function fetchCard(card) {
  const lang = card.lang || 'fr', c = await Store.card(lang === 'ko' ? 'ja' : lang, card.id, true), vs = variantsOf(c);
  const v = vs.find(v => v.i === card.variantIdx) || vs.find(v => v.label === card.variant) || vs[0];
  const info = cardInfo(c, lang, v);
  info.card.setName = card.setName; info.card.name = card.name;
  return info;
}
// redessine la fiche ouverte sans perdre la liste déjà chargée
function reopen() { const keep = { ...pick }; drawSheet(DEX[current - 1]); Object.assign(pick, keep, { detail: null }); renderPicker(); }

// ---------- saisie manuelle avec photo (appareil photo du téléphone) ----------
function showManualForm() {
  const p = DEX[current - 1], cur = col[current]?.card?.manual ? col[current] : null;
  const lang = cur?.card.lang || (pick.lang === 'all' ? 'fr' : pick.lang);
  $('#variant-box').innerHTML = `<form class="manual" id="manual-form">
    <b>Ajouter ma carte à la main</b>
    <div class="mgrid">
      <label>Nom<input name="name" value="${esc(cur?.card.name || p.fr)}" required></label>
      <label>Langue<select name="lang">${LANGS.map(([l, nm]) => `<option value="${l}" ${l === lang ? 'selected' : ''}>${nm}</option>`).join('')}</select></label>
      <label>Extension<input name="set" value="${esc(cur?.card.setName || '')}" placeholder="ex. VSTAR Universe"></label>
      <label>N° de carte<input name="num" value="${esc(cur?.card.localId || '')}" placeholder="ex. 205/172"></label>
      <label>Version<input name="variant" value="${esc(cur?.card.variant || 'Normale')}"></label>
      <label>Cote (€)<input name="price" type="number" inputmode="decimal" step="0.01" min="0" value="${cur?.price?.eur ?? ''}"></label>
    </div>
    <label class="photo">📷 Photo de ma carte (facultatif)<input type="file" name="photo" accept="image/*" capture="environment"></label>
    <div class="mact"><button class="btn primary" type="submit">Ranger dans le classeur</button>
      <a class="cm" target="_blank" rel="noopener" href="${cmSearch(p.en)}">Cote sur Cardmarket ↗</a>
      <button type="button" class="vback" id="v-cancel">Annuler</button></div>
  </form>`;
  $('#variant-box').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function resizePhoto(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const w = Math.min(900, img.width), h = Math.round(img.height * w / img.width), c = document.createElement('canvas');
      c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(img.src); c.toBlob(res, 'image/jpeg', .88);
    };
    img.onerror = rej; img.src = URL.createObjectURL(file);
  });
}
document.addEventListener('submit', async e => {
  if (e.target.id !== 'manual-form') return;
  e.preventDefault();
  const f = new FormData(e.target), prev = col[current]?.card;
  const id = prev?.manual ? prev.id : `manual-${current}-${Date.now()}`;
  let photo = !!(prev?.manual && prev.photo), photoV = prev?.photoV || 0;
  const file = f.get('photo');
  if (file && file.size) {
    try { await Store.putPhoto(id, await resizePhoto(file)); photo = true; photoV = Date.now(); }
    catch { toast('Photo non enregistrée'); }
  }
  if (prev && !prev.manual) dropPhoto(current);
  const price = f.get('price') === '' ? null : +f.get('price');
  col[current] = { owned: true,
    card: { id, manual: true, photo, photoV, lang: f.get('lang'), name: f.get('name'), setName: f.get('set') || 'Extension inconnue', localId: f.get('num') || '?', variant: f.get('variant') || 'Normale' },
    price: { eur: price, date: new Date().toISOString(), manual: true } };
  save(); refreshSlot(current); reopen(); toast('Carte rangée dans le classeur');
});

// ---------- mises à jour ----------
async function updatePokemon(n) {
  const btn = $('#pick-update'); if (btn) { btn.disabled = true; btn.textContent = 'Mise à jour…'; }
  if (!setsFresh) await allSets(true);
  const r = await loadCards(n, true);
  let msg = r.err ? 'TCGdex ne répond pas, réessaie plus tard' : r.stale ? 'TCGdex injoignable : rien n\'a changé' : `${DEX[n - 1].fr} : ${r.cards.length} cartes`;
  const card = col[n]?.card;
  if (!r.err && !r.stale && card?.id && !card.manual) {
    try {
      const info = await fetchCard(card);
      if (col[n].price?.nm) col[n].price.prev = info.price; // le prix NM relevé n'est jamais écrasé
      else { col[n].price = info.price; msg += ` · cote ${eur(info.price.eur)}`; }
      save(); refreshSlot(n);
    } catch {}
  }
  toast(msg);
  if (current === n && !$('#sheet').hidden) openSheet(n);
}
async function refreshAllPrices() {
  await allSets(true);
  const ids = Object.keys(col).filter(n => col[n].card?.id && !col[n].card.manual);
  let i = 0;
  for (const n of ids) {
    toast(`Actualisation des cotes… ${++i}/${ids.length}`);
    try { const info = await fetchCard(col[n].card); if (col[n].price?.nm) col[n].price.prev = info.price; else col[n].price = info.price; } catch {}
  }
  save(); refresh(); toast(`${ids.length} cotes actualisées`);
}

// =====================================================================
// Feuilles, menu, événements
// =====================================================================
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2800); }

function showSheet(sel) {
  const wasOpen = document.querySelector('.sheet:not([hidden])');
  document.querySelectorAll('.sheet').forEach(s => s.hidden = true);
  $(sel).hidden = false; $(sel).scrollTop = 0; $(sel).style.transform = '';
  $('#sheet-bg').hidden = false; document.body.classList.add('sheet-open');
  if (!wasOpen) history.pushState({ sheet: 1 }, ''); // le bouton retour du téléphone ferme la fiche
}
function closeSheets(fromHistory) {
  if (!document.querySelector('.sheet:not([hidden])')) return;
  document.querySelectorAll('.sheet').forEach(s => s.hidden = true);
  $('#sheet-bg').hidden = true; document.body.classList.remove('sheet-open');
  current = null;
  if (!fromHistory && history.state?.sheet) history.back();
}
addEventListener('popstate', () => closeSheets(true));

// glisser la poignée vers le bas pour fermer
document.querySelectorAll('.sheet .grab').forEach(g => {
  let y0 = null; const sheet = g.closest('.sheet');
  g.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; }, { passive: true });
  g.addEventListener('touchmove', e => { if (y0 == null) return; const dy = Math.max(0, e.touches[0].clientY - y0); sheet.style.transform = `translateY(${dy}px)`; }, { passive: true });
  g.addEventListener('touchend', e => {
    const dy = (e.changedTouches[0]?.clientY ?? y0) - y0; y0 = null; sheet.style.transform = '';
    if (dy > 90) closeSheets();
  });
});

function renderFormat() {
  $('#presets').innerHTML = PRESETS.map((p, i) => `<button class="preset ${p.cols === fmt.cols && p.rows === fmt.rows ? 'on' : ''}" data-i="${i}">
    <div class="mini" style="grid-template-columns:repeat(${p.cols},1fr)">${'<i></i>'.repeat(p.cols * p.rows)}</div>
    <b>${p.label} pochettes</b><small>${p.sub}</small></button>`).join('');
  $('#fmt-right').checked = !!fmt.startRight;
  $('#fmt-info').textContent = `${perPage()} cartes par page · ${pageCount()} pages · ${Math.ceil(pageCount() / 2)} feuilles recto-verso.` +
    (Store.mode === 'server' ? ' Réglage partagé avec la version ordinateur.' : '');
}
function setFormat(patch) {
  const first = state.page * perPage() + 1;
  fmt = { ...fmt, ...patch }; save(); renderFormat();
  state.page = Math.floor((first - 1) / perPage());
  renderBinder();
}
$('#presets').addEventListener('click', e => { const b = e.target.closest('.preset'); if (b) { const p = PRESETS[+b.dataset.i]; setFormat({ cols: p.cols, rows: p.rows }); } });
$('#fmt-right').onchange = e => setFormat({ startRight: e.target.checked });

function hunt() {
  const missing = DEX.filter(p => !isOwned(p.n));
  if (!missing.length) return toast('Classeur complet ! 🎉');
  const p = missing[Math.floor(Math.random() * missing.length)];
  goToNumber(p.n); toast(`Prochaine chasse : #${pad(p.n)} ${p.fr}`);
}

document.addEventListener('click', e => {
  const t = e.target;
  const tab = t.closest('.tabbar button');
  if (tab) {
    const v = tab.dataset.tab;
    if (v === 'hunt') return hunt();
    if (v === 'menu') { renderFormat(); renderArtStyle(); Sync.render(); return showSheet('#menu'); }
    return setView(v);
  }
  const slot = t.closest('.slot[data-n]');
  if (slot) return openSheet(+slot.dataset.n);
  const gen = t.closest('.gen');
  if (gen) { const first = DEX.find(p => p.g === +gen.dataset.gen); return goToNumber(first.n); }
  const card = t.closest('.cards .c');
  if (card) return showVariants(card.dataset.id, card.dataset.lang);
  const chip = t.closest('.chip[data-lang]');
  if (chip) { pick.lang = chip.dataset.lang; prefs.lang = pick.lang; save(); return renderPicker(); }
  const vb = t.closest('.vbtn');
  if (vb) return chooseVariant(+vb.dataset.k);
  if (t.id === 'v-cancel') { $('#variant-box').innerHTML = ''; return; }
  if (t.id === 'manual-open') return showManualForm();
  if (t.id === 'pick-update') return updatePokemon(current);
  if (t.id === 'tg-owned' && !isOwned(current)) { col[current] = { owned: true }; save(); refreshSlot(current); return reopen(); }
  if (t.id === 'tg-remove') { dropPhoto(current); delete col[current]; save(); refreshSlot(current); return reopen(); }
  if (t.id === 'tg-goto') return goToNumber(current);
  if (t.id === 'sheet-bg' || t.id === 'sheet-close' || t.dataset.close) return closeSheets();
});
$('#prev').onclick = () => goPage(state.page - perView());
$('#next').onclick = () => goPage(state.page + perView());
document.querySelectorAll('#filter-seg button').forEach(b => b.onclick = () => {
  state.filter = b.dataset.filter;
  document.querySelectorAll('#filter-seg button').forEach(x => x.classList.toggle('on', x === b));
  renderGrid();
});
// taper un nom passe en grille ; « Entrée » ouvre directement le Pokémon trouvé
$('#search').addEventListener('input', e => { state.q = e.target.value; if (state.q && state.view !== 'grid') setView('grid'); else if (state.view === 'grid') renderGrid(); });
$('#search').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const q = e.target.value.trim().toLowerCase();
  const p = DEX.find(p => String(p.n) === q.replace(/^#?0*/, '')) || DEX.find(p => p.fr.toLowerCase().startsWith(q)) || DEX.find(p => p.fr.toLowerCase().includes(q));
  if (p) { e.target.blur(); openSheet(p.n); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'pick-q') { pick.q = e.target.value; renderPicker(); }
  if (e.target.id === 'pick-img') { pick.onlyImg = e.target.checked; renderPicker(); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') return closeSheets();
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (state.view === 'binder' && $('#sheet').hidden) {
    if (e.key === 'ArrowLeft') goPage(state.page - perView());
    if (e.key === 'ArrowRight') goPage(state.page + perView());
  }
});
$('#btn-refresh').onclick = () => { closeSheets(); refreshAllPrices(); };
$('#btn-export').onclick = async () => {
  const json = JSON.stringify({ collection: col, format: fmt, prefs }, null, 1);
  const name = `classeur-pokedex-${new Date().toLocaleDateString('sv-SE')}.json`;
  const file = new File([json], name, { type: 'application/json' });
  // sur téléphone : feuille de partage (Drive, mail…) ; sinon téléchargement
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (err) { if (err.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
};
$('#file-import').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.collection) { col = d.collection; if (d.format) fmt = { ...fmt, ...d.format }; } else col = d;
    save(); refresh(); closeSheets(); toast('Collection restaurée');
  } catch { toast('Fichier invalide'); }
  e.target.value = '';
};

// =====================================================================
// Démarrage
// =====================================================================
(async () => {
  const d = await Store.init();
  col = d.collection || {}; fmt = { ...fmt, ...(d.format || {}) }; prefs = { ...prefs, ...(d.prefs || {}) };
  pick.lang = prefs.lang || 'fr';
  localSaved = d.saved || null;
  $('#mode-info').textContent = 'Pokédex National';
  if (Store.mode === 'local') document.querySelectorAll('.pc-only').forEach(a => a.hidden = true);
  // appli installable et utilisable hors ligne (seulement en https, donc pas via le PC)
  // Une nouvelle version publiée est chargée au prochain lancement de l'appli, sans rien vider à la main.
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadSW = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadSW || reloaded || document.body.classList.contains('sheet-open')) return; // pas en pleine saisie
      reloaded = true; location.reload();
    });
  }
  document.body.classList.add('binder-mode');
  applyFade();
  renderStats(); renderBinder(); updatePager();
  Sync.load(); Sync.render();
  if (Sync.on) Sync.reconcile(false).catch(e => Sync.fail(e));
})();
}
