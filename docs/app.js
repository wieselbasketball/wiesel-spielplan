// Wiesel Spielplan – gemeinsame Logik für Hauptseite (data-mode="view") und Admin (data-mode="admin")
import { firebaseConfig, PORTAL_EMAIL, ADMIN_EMAIL } from './firebase-config.js?v=27';
const IST_ADMIN = e => e === ADMIN_EMAIL;

// public = ohne Login, ohne Kampfgericht · view = Coaches (Login, KG lesen) · admin = Sportwart (KG + Import)
const MODE = ['admin', 'public'].includes(document.body.dataset.mode) ? document.body.dataset.mode : 'view';
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
// Separate App für Schiri-Quittungen (Repo wieselbasketball/sr-quittung); Direktlink je Spiel: #quittung/<matchId>
const SR_QUITTUNG_URL = 'https://quittung.wieselplus.de/';
// Team-API der Website (Control Panel): liefert u. a. die Trainer je Team – für „wen anrufen, wenn das KG nicht kommt“
const TEAMS_API = 'https://weddinger-wiesel.de/wp-json/wiesel/v1/teams?aktiv=1';
let COACHES = {}; // Teamname (wie im Portal) -> Trainer-Text
const HALLEN = [['alle', 'Alle Heimspiele'], ['Wiesenstraße', 'Nur Wiesenstraße'], ['Putbusser Straße', 'Nur Putbusser']];
const TAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const heute = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in lokaler Zeit

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let SPIELE = [], TEAMS = [], KG = {}, fb = null, AKTUELL = [];
// DBB = Spiele vom Verband (spiele.json), MANUELL = per Admin-Import angelegte Spiele (Firestore „spiele“)
let DBB = [], MANUELL = [], ALLE = [], CP_TEAMS = [];
// Admin-Notizen je Spiel (Firestore „notizen“, nur Admin lesbar); NOTIZ_OFFEN = gerade bearbeitete Spiel-ID
let NOTIZ = {}, NOTIZ_OFFEN = null;
// Kampfgericht „auf Vorbehalt“ (Feld vorbehalt:true in „einteilung“): VB = Spiel-IDs mit Vorbehalt.
// Nur Admins bekommen solche Einträge zu sehen; Coaches sehen dort kein KG, bis ein Admin bestätigt.
let VB = new Set(), ADMIN_USER = false;
// Neue Einträge gleich auf Vorbehalt setzen (Admin-Schalter, auf diesem Gerät gemerkt)
const NEU_VB = () => { try { return localStorage.getItem('kgNeuVorbehalt') === '1'; } catch { return false; } };
const vbFeld = () => NEU_VB() ? { vorbehalt: true } : {};
// heim: 'alle' | Hallenname | '' (keine Heimspiele)
// kg: '' = alle, '__offen' = ohne Kampfgericht, '__vb' = auf Vorbehalt (nur Admin), sonst Teamname (wer KG macht)
const state = { heim: 'alle', team: new Set(), kg: new Set(), auswaerts: false, ansicht: localStorage.getItem('ansicht') === 'hallen' ? 'hallen' : 'zeitlich' };

// ---------- Daten ----------
// Teamname aus dem Control Panel (cpName); nur als Notlösung aus DBB-Daten gebaut
function label(s) {
  if (s.cpName) return s.cpName;
  const n = (String(s.team).match(/(\d+)\s*$/) || [, '1'])[1];
  if (/senior/i.test(s.ak || '')) return (s.geschlecht === 'w' ? 'Damen ' : 'Herren ') + n;
  return (s.geschlecht === 'w' ? 'w' : 'm') + (s.ak || '?') + '-' + n;
}
// Reihenfolge: Herren, Damen, dann Jugend von alt nach jung – unabhängig von Groß-/Kleinschreibung (z. B. „mu12-2“ aus dem CP)
const sortKey = l => {
  const k = String(l).toLowerCase(), m = k.match(/u\s*(\d+)/);
  return (k.startsWith('herren') ? '0' : k.startsWith('damen') ? '1' : '2' + String(99 - (m ? +m[1] : 0)).padStart(2, '0')) + k;
};
const offen = h => !h || /^n\.?\s*n\.?$/i.test(h) || /terminabsprache/i.test(h);
const zeit = s => (!s.zeit || s.zeit === '23:59') ? 'offen' : s.zeit;
const fmtDay = d => { const dt = new Date(d + 'T12:00:00'); return `${TAGE[dt.getDay()]}, ${dt.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`; };
const maps = s => s.adresse && !offen(s.halle) ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.halle + ', ' + s.adresse)}` : null;

async function loadSpiele() {
  const r = await fetch('data/spiele.json?t=' + Date.now());
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  DBB = d.spiele.map(s => ({ ...s, label: label(s) }));
  rebuild();
  const st = new Date(d.stand);
  return `Stand ${st.toLocaleDateString('de-DE')}`;
}

// Verbands- und manuelle Spiele zusammenführen
function rebuild() {
  ALLE = [...DBB, ...MANUELL];
  // Gruppe innerhalb eines Tages: Heimspiele je Halle, dann alle Auswärtsspiele zusammen
  SPIELE = ALLE.filter(s => s.datum >= heute)
    .map(s => ({ ...s, gruppe: s.heimspiel ? (offen(s.halle) ? '1' : '0') + s.halle : '2' }))
    .sort((a, b) => a.datum.localeCompare(b.datum) || a.gruppe.localeCompare(b.gruppe) || String(a.zeit).localeCompare(String(b.zeit)));
  TEAMS = [...new Set(ALLE.map(s => s.label).filter(Boolean))].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  // Aktuelle Teamnamen laut Control Panel (aus dem Verbandsabruf)
  CP_TEAMS = [...new Set(DBB.map(s => s.label).filter(Boolean))].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  if (MODE === 'admin') refreshDatalists();
}

// Firestore-Dokument eines manuellen Spiels -> Spiel-Objekt wie aus spiele.json
function fromDoc(id, d) {
  return { id: 'm_' + id, docId: id, manuell: true, datum: d.datum, zeit: d.zeit || '', label: d.team, team: d.team,
    heim: d.heim, gast: d.gast, heimspiel: !!d.heimspiel, halle: d.halle || '', adresse: d.adresse || '', liga: d.liga || '', abgesagt: false };
}

// ---------- Anzeige ----------
function kgHtml(s) {
  if (MODE === 'public') return '';
  // Abgesagt / Verzicht: kein Kampfgericht nötig
  if (s.abgesagt || s.verzicht) return `<div class="kg entfaellt"><b>Kampfgericht</b><span class="val">entfällt</span>${KG[s.id] ? `<span class="coach">war: ${esc(KG[s.id])}</span>` : ''}</div>`;
  const v = KG[s.id] || '', vb = v && VB.has(String(s.id));
  const cls = `kg${v ? '' : ' offen'}${vb ? ' vorbehalt' : ''}`;
  if (!fb) return MODE === 'admin' ? `<div class="kg offen"><b>Kampfgericht</b><select disabled><option>folgt</option></select></div>` : '';
  if (MODE === 'view') return `<div class="${cls}"><b>Kampfgericht</b><span class="val">${v ? esc(v) : 'offen'}</span>${vb ? '<span class="vb-tag">Vorbehalt</span>' : ''}${coachHtml(v)}</div>`;
  const vbHtml = !v ? '' : vb
    ? `<span class="vb-tag">Vorbehalt</span><button type="button" class="vb-btn" data-vb-ok="${esc(s.id)}" title="Vorbehalt aufheben: Coaches sehen das Kampfgericht dann">bestätigen</button>`
    : `<button type="button" class="vb-btn leise" data-vb-set="${esc(s.id)}" title="Auf Vorbehalt setzen: Coaches sehen das Kampfgericht dann nicht">auf Vorbehalt</button>`;
  const opts = ['<option value="">offen</option>', ...TEAMS.map(t => `<option${t === v ? ' selected' : ''}>${esc(t)}</option>`)];
  // Gespeicherter Name, den es im Control Panel nicht (mehr) gibt: kenntlich machen statt still ans Ende zu hängen
  const alt = v && CP_TEAMS.length && !CP_TEAMS.includes(v);
  const altOpt = `<option selected value="${esc(v)}">${esc(v)}${alt ? ' (alter Name)' : ''}</option>`;
  if (v && !TEAMS.includes(v)) opts.splice(1, 0, altOpt);
  else if (alt) opts[opts.findIndex(o => o.includes(' selected>'))] = altOpt;
  return `<div class="${cls}" id="kg-${s.id}"><b>Kampfgericht</b><select data-id="${s.id}">${opts.join('')}</select>${vbHtml}${coachHtml(v)}<span class="saved" id="ok-${s.id}"></span></div>`;
}
// Coach des spielenden Teams (nur Coach/Admin), steht unter dem Spiel
const teamCoach = s => MODE !== 'public' && COACHES[s.label] ? `<span class="team-coach">Coach ${esc(s.label)}: ${esc(COACHES[s.label])}</span>` : '';
const coachHtml = team => team && COACHES[team] ? `<span class="coach">Coach: ${esc(COACHES[team])}</span>` : '';

// Trainer je Team aus dem Control Panel laden (nur Coach/Admin; Fehler = einfach ohne Namen)
async function loadCoaches() {
  try {
    const d = await fetch(TEAMS_API).then(r => r.ok ? r.json() : Promise.reject(r.status));
    const map = {};
    for (const t of d.teams || []) {
      const tr = Array.isArray(t.trainer) ? t.trainer.map(x => x?.name ?? x).filter(Boolean).join(', ') : String(t.trainer ?? '').trim();
      if (t.name && tr) map[t.name] = tr;
    }
    COACHES = map;
    if (SPIELE.length) update();
  } catch (e) { console.warn('Trainer nicht geladen:', e); }
}

const manTag = s => !s.manuell || MODE === 'public' ? '' : ` <span class="tag-man">manuell</span>` +
  (MODE === 'admin' && fb ? ` <button class="del" type="button" data-del="${esc(s.docId)}" title="Manuell angelegtes Spiel löschen">löschen</button>` : '');

// Link in die SR-Quittungs-App: nur Coach/Admin, nur Verbands-Heimspiele (manuelle kennt die App nicht)
const srLink = s => MODE === 'public' || s.manuell || s.abgesagt || s.verzicht ? ''
  : ` <a class="sr-link" href="${SR_QUITTUNG_URL}#quittung/${encodeURIComponent(s.id)}" target="_blank" rel="noopener" title="SR-Quittung">SR-Quittung ↗</a>`;

// Notiz je Spiel – nur im Admin, z. B. kurze Absprachen zwischen den Admins
function notizHtml(s) {
  if (MODE !== 'admin' || !fb) return '';
  const id = esc(s.id), t = NOTIZ[s.id];
  if (NOTIZ_OFFEN === String(s.id)) return `<div class="notiz edit"><textarea id="nz-text" rows="2" maxlength="1000" placeholder="Notiz zu diesem Spiel (nur für Admins sichtbar)">${esc(t || '')}</textarea>
    <div class="nz-btns"><button type="button" class="primary" data-nz-save="${id}">Speichern</button><button type="button" data-nz-cancel>Abbrechen</button><span class="imp-msg" id="nz-msg"></span></div></div>`;
  return t ? `<div class="notiz"><span class="nz-t">💬 ${esc(t)}</span><button type="button" class="nz-edit" data-nz-open="${id}">bearbeiten</button></div>`
    : `<div class="notiz leer"><button type="button" class="nz-edit" data-nz-open="${id}">💬 Notiz</button></div>`;
}
function notizEvents() {
  document.querySelectorAll('[data-nz-open]').forEach(b => b.addEventListener('click', () => {
    NOTIZ_OFFEN = b.dataset.nzOpen; renderList(); $('#nz-text')?.focus();
  }));
  $('[data-nz-cancel]')?.addEventListener('click', () => { NOTIZ_OFFEN = null; renderList(); });
  $('[data-nz-save]')?.addEventListener('click', async e => {
    const id = e.target.dataset.nzSave, text = $('#nz-text').value.trim(), msg = $('#nz-msg');
    const { doc, setDoc, deleteDoc, serverTimestamp } = fb.fs;
    e.target.disabled = true; msg.className = 'imp-msg'; msg.textContent = 'speichert …';
    try {
      const ref = doc(fb.db, 'notizen', String(id));
      if (text) await setDoc(ref, { text, geaendert: serverTimestamp() }); else await deleteDoc(ref);
      if (text) NOTIZ[id] = text; else delete NOTIZ[id];
      NOTIZ_OFFEN = null; update();
    } catch (err) {
      console.error(err); e.target.disabled = false; msg.className = 'imp-msg err';
      msg.textContent = /permission/.test(err?.code || '') ? 'Keine Berechtigung – bitte Firestore-Regeln für „notizen“ ergänzen.' : `Fehler (${err?.code || err?.message || 'unbekannt'}).`;
    }
  });
}

// Halle am Spiel (Ansicht „Zeitlich“ – dort gibt es keine Hallen-Überschriften)
const hallenTag = s => { const m = maps(s), h = offen(s.halle) ? 'Halle offen' : s.halle;
  return `<span class="hallen-tag">${m ? `<a href="${m}" target="_blank" rel="noopener">${esc(h)}</a>` : esc(h)}</span>`; };
// Ergebnis aus Wiesel-Sicht (grün = Sieg, rot = Niederlage); „0:0“ = noch nicht eingetragen
function ergHtml(s) {
  const m = /^(\d+)\s*:\s*(\d+)$/.exec(s.ergebnis || '');
  if (!m || (m[1] === '0' && m[2] === '0')) return '';
  const a = +m[1], b = +m[2], wir = s.heimspiel ? a : b, die = s.heimspiel ? b : a;
  return ` <span class="erg ${wir > die ? 'sieg' : wir < die ? 'nied' : ''}">${a}:${b}</span>`;
}
function card(s) {
  if (!s.heimspiel) {
    const m = maps(s);
    const halle = offen(s.halle) ? 'Halle noch offen' : (m ? `<a href="${m}" target="_blank" rel="noopener">${esc(s.halle)}</a>` : esc(s.halle));
    return `<div class="card away${s.abgesagt || s.verzicht ? ' abgesagt' : ''}">
    <div class="time">${esc(zeit(s))}</div>
    <div class="match"><span class="badge">${esc(s.label)}</span>${esc(s.heim)} – ${esc(s.gast)}${s.abgesagt ? ' (abgesagt)' : s.verzicht ? ' (Verzicht – fällt aus)' : ''}${ergHtml(s)}</div>
    <div class="meta">${esc(s.liga)}${s.liga ? ' · ' : ''}${halle}${manTag(s)}${teamCoach(s)}</div>
    ${notizHtml(s)}
  </div>`;
  }
  return `<div class="card${s.abgesagt || s.verzicht ? ' abgesagt' : ''}">
    <div class="time">${esc(zeit(s))}</div>
    <div class="match"><span class="badge">${esc(s.label)}</span>${esc(s.heim)} – ${esc(s.gast)}${s.abgesagt ? ' (abgesagt)' : s.verzicht ? ' (Verzicht – fällt aus)' : ''}${ergHtml(s)}</div>
    <div class="meta">${state.ansicht === 'zeitlich' ? hallenTag(s) : ''}${esc(s.liga)}${manTag(s)}${srLink(s)}${teamCoach(s)}</div>
    ${kgHtml(s)}
    ${notizHtml(s)}
  </div>`;
}

// offene Auswahllisten merken, weil die Filter bei jeder Änderung neu gezeichnet werden
const MULTI_OFFEN = new Set();
// Klick außerhalb schließt die Liste
document.addEventListener('click', e => {
  document.querySelectorAll('details.multi[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
});
function renderFilters() {
  const halls = HALLEN.map(([v, t]) => `<label class="chip${v === 'alle' ? ' chip-alle' : ''}"><input type="checkbox" data-halle="${esc(v)}"${state.heim === v ? ' checked' : ''}> ${t}</label>`).join('');
  // Mehrfachauswahl: aufklappbare Liste mit Haken; leer = alle
  const multi = (id, titel, alle, opts, sel) => {
    const n = sel.size, erst = opts.find(([v]) => sel.has(v));
    const sum = !n ? alle : n === 1 ? `${titel}: ${esc(erst ? erst[1] : '')}` : `${titel}: ${n} ausgewählt`;
    return `<details class="multi${n ? ' aktiv' : ''}" id="${id}"${MULTI_OFFEN.has(id) ? ' open' : ''}><summary>${sum}</summary><div class="multi-list">
      <label class="multi-alle"><input type="checkbox" data-multi-alle${!n ? ' checked' : ''}> ${alle}</label>
      ${opts.map(([v, t]) => `<label><input type="checkbox" value="${esc(v)}"${sel.has(v) ? ' checked' : ''}> ${esc(t)}</label>`).join('')}
    </div></details>`;
  };
  const teamSel = multi('f-team', 'Spiele', 'Spiele: alle Teams', TEAMS.map(t => [t, t]), state.team);
  const kgSel = fb ? multi('f-kg', 'Kampfgericht', 'Kampfgericht: alle',
    [['__offen', 'noch offen'], ...(ADMIN_USER ? [['__vb', 'auf Vorbehalt']] : []), ...TEAMS.map(t => [t, t])], state.kg) : '';
  const aus = `<label class="chip away-chip"><input type="checkbox" id="f-aus"${state.auswaerts ? ' checked' : ''}> Auswärtsspiele</label>`;
  const ansicht = `<div class="ansicht" role="group" aria-label="Ansicht">${[['zeitlich', 'Zeitlich'], ['hallen', 'Nach Hallen']].map(([v, t]) =>
    `<button type="button" data-ansicht="${v}" aria-pressed="${state.ansicht === v}">${t}</button>`).join('')}</div>`;
  $('#filters').innerHTML = `<div class="halls">${halls}${aus}</div>${ansicht}${teamSel}${kgSel}`;
  document.querySelectorAll('[data-ansicht]').forEach(b => b.addEventListener('click', () => {
    state.ansicht = b.dataset.ansicht; try { localStorage.setItem('ansicht', state.ansicht); } catch {}
    update();
  }));
  // Halle anhaken = nur diese Halle; Haken wieder wegnehmen = zurück zu allen Heimspielen
  // Halle anhaken = nur diese Halle; Halle abhaken = wieder alle Heimspiele;
  // „Alle Heimspiele“ abhaken = gar keine Heimspiele (z. B. um nur Auswärtsspiele zu sehen)
  document.querySelectorAll('[data-halle]').forEach(cb => cb.addEventListener('change', () => {
    const v = cb.dataset.halle;
    state.heim = cb.checked ? v : (v === 'alle' ? '' : 'alle');
    update();
  }));
  [['#f-team', state.team], ['#f-kg', state.kg]].forEach(([id, set]) => {
    const d = $(id); if (!d) return;
    d.addEventListener('toggle', () => { d.open ? MULTI_OFFEN.add(d.id) : MULTI_OFFEN.delete(d.id); });
    d.addEventListener('change', e => {
      const cb = e.target;
      if (cb.hasAttribute('data-multi-alle')) set.clear();
      else cb.checked ? set.add(cb.value) : set.delete(cb.value);
      update();
    });
  });
  $('#f-aus').addEventListener('change', e => { state.auswaerts = e.target.checked; update(); });
}

function update() {
  renderFilters();
  if (!NOTIZ_OFFEN) renderList(); // offene Notiz nicht beim Tippen wegzeichnen
  if (MODE === 'admin' && fb) { renderAltNamen(); renderAnsetzungen(); renderVorbehalt(); }
  // Coach-Info oben im Coach-Bereich: auf Davids Wunsch (17.12.2026) wieder ausgeblendet; zum Einschalten renderCoachInfo() hier aufrufen
}

// ---------- Alte Teamnamen (z. B. nach Umbenennung im Control Panel) ----------
// Kampfgerichte und eigene Spiele speichern den Teamnamen als Text. Heißt ein Team im CP inzwischen anders,
// zeigt der Admin hier die alten Namen und ersetzt sie auf Knopfdruck überall durch den neuen.
function altNamen() {
  if (!CP_TEAMS.length) return [];
  const bekannt = new Set(CP_TEAMS), m = new Map();
  const eintrag = n => { if (!m.has(n)) m.set(n, { name: n, kg: [], spiele: [] }); return m.get(n); };
  for (const [id, v] of Object.entries(KG)) if (v && !bekannt.has(v)) eintrag(v).kg.push(id);
  for (const s of MANUELL) if (s.team && !bekannt.has(s.team)) eintrag(s.team).spiele.push(s.docId);
  return [...m.values()].sort((a, b) => sortKey(a.name).localeCompare(sortKey(b.name)));
}
// Vorschlag: gleicher Name ohne Groß-/Kleinschreibung, Leerzeichen und Bindestriche, sonst Name mit angehängter Nummer (mU12 -> mU12-1)
function vorschlag(alt) {
  const n = x => x.toLowerCase().replace(/[\s-]/g, '');
  return CP_TEAMS.find(t => n(t) === n(alt)) || CP_TEAMS.find(t => n(t) === n(alt) + '1') || '';
}
function renderAltNamen() {
  const ziel = $('#alt-namen'); if (!ziel) return;
  if (ziel.contains(document.activeElement) || ziel.dataset.busy) return; // beim Bearbeiten nicht neu zeichnen
  const liste = altNamen();
  if (!liste.length) { ziel.innerHTML = ''; return; }
  const opts = alt => `<option value="">– neuen Namen wählen –</option>` + CP_TEAMS.map(t => `<option${t === vorschlag(alt) ? ' selected' : ''}>${esc(t)}</option>`).join('');
  ziel.innerHTML = `<div class="note alt-namen"><b>Teamnamen, die es im Control Panel nicht mehr gibt</b>
    <p class="small">Wahrscheinlich wurde das Team im CP umbenannt. Wähle den neuen Namen – dann wird er überall ersetzt. Eigene Spiele für Teams ohne Verbandsspiele (z. B. Freundschaftsspiele) kannst du so lassen.</p>
    ${liste.map((x, i) => `<div class="alt-row"><span><b>${esc(x.name)}</b> <span class="small">(${[
      x.kg.length && `${x.kg.length}× Kampfgericht`, x.spiele.length && `${x.spiele.length} eigene${x.spiele.length === 1 ? 's Spiel' : ' Spiele'}`].filter(Boolean).join(', ')})</span></span>
      <select data-alt="${i}">${opts(x.name)}</select><button type="button" data-umb="${i}">ersetzen</button><span class="imp-msg" id="alt-msg-${i}"></span></div>`).join('')}</div>`;
  ziel.querySelectorAll('[data-umb]').forEach(b => b.addEventListener('click', async () => {
    const i = +b.dataset.umb, x = liste[i], neu = ziel.querySelector(`[data-alt="${i}"]`).value, msg = $('#alt-msg-' + i);
    if (!neu) { msg.className = 'imp-msg err'; msg.textContent = 'Bitte neuen Namen wählen.'; return; }
    const { doc, writeBatch, serverTimestamp } = fb.fs;
    ziel.dataset.busy = '1'; b.disabled = true; msg.className = 'imp-msg'; msg.textContent = 'ersetzt …';
    try {
      const ops = [...x.kg.map(id => ['einteilung', id, { kg: neu, geaendert: serverTimestamp() }]),
                   ...x.spiele.map(id => ['spiele', id, { team: neu }])];
      for (let j = 0; j < ops.length; j += 400) {
        const batch = writeBatch(fb.db);
        for (const [col, id, daten] of ops.slice(j, j + 400)) batch.set(doc(fb.db, col, String(id)), daten, { merge: true });
        await batch.commit();
      }
      delete ziel.dataset.busy;
      for (const id of x.kg) KG[id] = neu;
      update();
    } catch (err) {
      delete ziel.dataset.busy; console.error(err); b.disabled = false;
      msg.className = 'imp-msg err'; msg.textContent = `Fehler (${err?.code || err?.message || 'unbekannt'}).`;
    }
  }));
}

function renderList() {
  // Nichts angehakt = alle Heim- und Auswärtsspiele
  const nichts = !state.heim && !state.auswaerts;
  const heimSel = nichts ? 'alle' : state.heim, ausSel = nichts || state.auswaerts;
  // Hallenfilter gilt für Heimspiele; Auswärtsspiele kommen per Haken dazu
  const list = AKTUELL = SPIELE.filter(s =>
    (s.heimspiel ? (heimSel === 'alle' || s.halle === heimSel) : ausSel) &&
    (!state.team.size || state.team.has(s.label)) &&
    // Kampfgericht-Filter betrifft nur Heimspiele
    (!state.kg.size || (s.heimspiel && ((state.kg.has('__offen') && !KG[s.id] && !s.abgesagt && !s.verzicht) || (state.kg.has('__vb') && VB.has(String(s.id))) || (!!KG[s.id] && state.kg.has(KG[s.id]))))));
  const heim = list.filter(s => s.heimspiel), aus = list.length - heim.length;
  const offenCount = fb ? heim.filter(s => !KG[s.id] && !s.abgesagt && !s.verzicht).length : 0;
  const vbCount = ADMIN_USER ? heim.filter(s => VB.has(String(s.id))).length : 0;
  const zaehler = [
    heimSel && `${heim.length} Heimspiel${heim.length === 1 ? '' : 'e'}`,
    ausSel && `${aus} Auswärtsspiel${aus === 1 ? '' : 'e'}`,
    fb && heimSel && `${offenCount} ohne KG`, vbCount && `${vbCount} auf Vorbehalt`].filter(Boolean).join(' · ');
  $('#count').innerHTML = `<span>${esc(zaehler)}</span>` + (list.length
    ? `<span class="export"><button id="ex-csv" type="button">Excel</button><button id="ex-print" type="button">Drucken / PDF</button></span>` : '');
  $('#ex-csv')?.addEventListener('click', exportCsv);
  $('#ex-print')?.addEventListener('click', () => window.print());
  let html = '', lastDay = '', lastHall = null;
  if (state.ansicht === 'hallen') {
    // Nach Hallen: je Wochenende (Woche Mo–So) erst die Halle, darin Tag und Uhrzeit; danach „Halle noch offen“ und Auswärts
    const woche = d => { const dt = new Date(d + 'T12:00:00'); dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7)); return dt.toLocaleDateString('sv-SE'); };
    const kurz = d => new Date(d + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' });
    const wochen = new Map();
    for (const s of list) { const w = woche(s.datum); if (!wochen.has(w)) wochen.set(w, []); wochen.get(w).push(s); }
    for (const [, spiele] of [...wochen].sort((a, b) => a[0].localeCompare(b[0]))) {
      spiele.sort((a, b) => a.gruppe.localeCompare(b.gruppe) || a.datum.localeCompare(b.datum) || String(a.zeit).localeCompare(String(b.zeit)));
      const tage = [...new Set(spiele.map(s => s.datum))].sort();
      const titel = tage.length === 1 ? fmtDay(tage[0]) : `${kurz(tage[0])} – ${kurz(tage[tage.length - 1])}`;
      html += `<h2 class="day${tage.includes(heute) ? ' today' : ''}">${titel}</h2>`;
      lastHall = null;
      for (const s of spiele) {
        if (s.gruppe !== lastHall) {
          const m = maps(s);
          html += !s.heimspiel ? `<h3 class="hall away">Auswärts</h3>` : offen(s.halle) ? `<h3 class="hall">Halle noch offen</h3>`
            : `<h3 class="hall">${m ? `<a href="${m}" target="_blank" rel="noopener">${esc(s.halle)}</a>` : esc(s.halle)}</h3>`;
          lastHall = s.gruppe; lastDay = '';
        }
        if (tage.length > 1 && s.datum !== lastDay) { html += `<div class="tag-sub">${fmtDay(s.datum)}${s.datum === heute ? ' · heute' : ''}</div>`; lastDay = s.datum; }
        html += card(s);
      }
    }
  } else for (const s of [...list].sort((a, b) => a.datum.localeCompare(b.datum) || String(a.zeit).localeCompare(String(b.zeit)) || a.gruppe.localeCompare(b.gruppe))) {
    // Zeitlich: je Tag streng nach Uhrzeit, die Halle steht am Spiel
    if (s.datum !== lastDay) {
      html += `<h2 class="day${s.datum === heute ? ' today' : ''}">${fmtDay(s.datum)}${s.datum === heute ? ' · heute' : ''}</h2>`;
      lastDay = s.datum;
    }
    html += card(s);
  }
  if (!list.length) html = `<div class="empty">Keine Spiele für diese Auswahl.</div>`;
  $('#list').innerHTML = html;
  if (MODE === 'admin' && fb) {
    document.querySelectorAll('.kg select[data-id]').forEach(sel => sel.addEventListener('change', () => saveKg(sel)));
    document.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => deleteManual(b.dataset.del)));
    document.querySelectorAll('[data-vb-set],[data-vb-ok]').forEach(b => b.addEventListener('click', async () => {
      const id = b.dataset.vbSet || b.dataset.vbOk, ok = $('#ok-' + id);
      b.disabled = true;
      try { await setVorbehalt([id], !!b.dataset.vbSet); }
      catch (e) { console.error(e); b.disabled = false; if (ok) { ok.className = 'saved err'; ok.textContent = 'Fehler'; } }
    }));
    notizEvents();
  }
}

// ---------- Export ----------
// Exportiert genau die gerade gefilterte Liste
function exportCsv() {
  const kopf = ['Datum', 'Tag', 'Uhrzeit', 'Team', 'Team-Coach', 'Heim', 'Gast', 'Heim/Auswärts', 'Liga', 'Halle', 'Adresse', 'Kampfgericht', 'KG-Coach', 'Status'];
  const zelle = v => { const t = String(v ?? ''); return /[;"\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const zeilen = AKTUELL.map(s => {
    const dt = new Date(s.datum + 'T12:00:00');
    return [dt.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }), TAGE[dt.getDay()], zeit(s), s.label, COACHES[s.label] || '', s.heim, s.gast,
      s.heimspiel ? 'Heim' : 'Auswärts', s.liga, offen(s.halle) ? 'offen' : s.halle, offen(s.halle) ? '' : s.adresse,
      s.heimspiel && fb ? (KG[s.id] ? KG[s.id] + (VB.has(String(s.id)) ? ' (Vorbehalt)' : '') : 'offen') : '', s.heimspiel && fb ? (COACHES[KG[s.id]] || '') : '', s.abgesagt ? 'abgesagt' : s.verzicht ? 'Verzicht' : ''];
  });
  // Semikolon + BOM, damit Excel (deutsch) Umlaute und Spalten richtig erkennt
  const csv = '\ufeff' + [kopf, ...zeilen].map(z => z.map(zelle).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `wiesel-spielplan-${heute}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- Import (nur Admin) ----------
const UNSER = 'Weddinger Wiesel';
const norm = t => String(t ?? '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
// Spalten der CSV: Schlüssel -> mögliche Überschriften (normalisiert)
const SPALTEN = {
  datum: ['datum', 'date'], zeit: ['uhrzeit', 'zeit', 'anpfiff', 'beginn'], team: ['team', 'mannschaft'],
  ha: ['heimauswaerts', 'heimaus', 'ort', 'heimodergast', 'ha'], gegner: ['gegner'], heim: ['heim', 'heimteam'], gast: ['gast', 'gastteam'],
  halle: ['halle', 'spielort'], adresse: ['adresse', 'anschrift'], liga: ['liga', 'anlass', 'wettbewerb'], kg: ['kampfgericht', 'kg'],
};
const BEISPIEL = [
  ['Datum', 'Uhrzeit', 'Team', 'Heim/Auswärts', 'Gegner', 'Halle', 'Adresse', 'Liga', 'Kampfgericht'],
  ['17.01.2027', '10:00', 'wU10', 'Heim', 'BG Zehlendorf 1', 'Putbusser Straße', 'Putbusser Straße 1, 13355 Berlin', 'Mini wu10 Anfänger Rückrunde', 'mU12'],
  ['24.01.2027', '12:30', 'Herren 2', 'Auswärts', 'TuS Lichterfelde 3', 'Ostpreußendamm', 'Ostpreußendamm 63, 12207 Berlin', 'Freundschaftsspiel', ''],
];

function hallenListe() {
  const m = new Map();
  for (const s of ALLE) if (s.halle && !offen(s.halle) && !m.has(s.halle)) m.set(s.halle, s.adresse || '');
  return m;
}
function refreshDatalists() {
  const dt = $('#dl-teams'), dh = $('#dl-hallen'), kg = $('#if-kg');
  if (dt) dt.innerHTML = TEAMS.map(t => `<option value="${esc(t)}">`).join('');
  if (dh) dh.innerHTML = [...hallenListe().keys()].sort().map(h => `<option value="${esc(h)}">`).join('');
  if (kg) { const v = kg.value; kg.innerHTML = '<option value="">offen</option>' + TEAMS.map(t => `<option${t === v ? ' selected' : ''}>${esc(t)}</option>`).join(''); }
}

function parseDatum(t) {
  t = String(t ?? '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (!m) return null;
  const y = m[3].length === 2 ? '20' + m[3] : m[3];
  const iso = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return isNaN(new Date(iso + 'T12:00:00')) ? null : iso;
}
function parseZeit(t) {
  t = String(t ?? '').trim().toLowerCase().replace(/\s*uhr$/, '').replace('.', ':');
  if (!t || t === 'offen' || t === '-') return '';
  const m = t.match(/^(\d{1,2}):(\d{2})$/);
  return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}
function parseHa(t) {
  const n = norm(t);
  if (['heim', 'h', 'heimspiel'].includes(n)) return true;
  if (['auswaerts', 'a', 'aus', 'auswaertsspiel', 'gast'].includes(n)) return false;
  return null;
}

// Eine Eingabe (Formular oder CSV-Zeile) prüfen und in ein Spiel-Objekt für Firestore umwandeln
function pruefe(roh) {
  const fehler = [];
  const datum = parseDatum(roh.datum); if (!datum) fehler.push('Datum fehlt/ungültig');
  const zeitV = parseZeit(roh.zeit); if (zeitV === null) fehler.push('Uhrzeit ungültig (z. B. 14:30)');
  const team = String(roh.team ?? '').trim(); if (!team) fehler.push('Team fehlt');
  let heimspiel = roh.ha === undefined || roh.ha === '' ? null : parseHa(roh.ha);
  let heim = String(roh.heim ?? '').trim(), gast = String(roh.gast ?? '').trim(), gegner = String(roh.gegner ?? '').trim();
  if (heimspiel === null && (heim || gast)) heimspiel = /wiesel/i.test(heim) ? true : /wiesel/i.test(gast) ? false : null;
  if (heimspiel === null) fehler.push('Heim/Auswärts fehlt');
  if (!gegner && heimspiel !== null) gegner = heimspiel ? gast : heim;
  if (!gegner) fehler.push('Gegner fehlt');
  if (heimspiel !== null && gegner) {
    const wir = `${UNSER} ${team}`.trim();
    if (!heim || !gast) { heim = heimspiel ? wir : gegner; gast = heimspiel ? gegner : wir; }
  }
  let kg = String(roh.kg ?? '').trim(); if (norm(kg) === 'offen') kg = '';
  const halle = String(roh.halle ?? '').trim();
  const adresse = String(roh.adresse ?? '').trim() || hallenListe().get(halle) || '';
  const spiel = { datum, zeit: zeitV || '', team, heimspiel: !!heimspiel, heim, gast, halle, adresse, liga: String(roh.liga ?? '').trim() };
  const warn = [];
  if (team && !TEAMS.includes(team)) warn.push(`Team „${team}“ ist neu`);
  if (kg && !heimspiel) { warn.push('Kampfgericht bei Auswärtsspiel ignoriert'); kg = ''; }
  if (kg && !TEAMS.includes(kg)) warn.push(`KG-Team „${kg}“ ist neu`);
  // Doppelt = gleiches Team am gleichen Tag zur gleichen Uhrzeit
  const key = `${datum}|${norm(team)}|${zeitV || ''}`;
  const doppelt = !fehler.length && ALLE.some(s => `${s.datum}|${norm(s.label)}|${s.zeit === '23:59' ? '' : s.zeit || ''}` === key);
  return { spiel, kg, fehler, warn, key, doppelt };
}

async function speichere(eintraege) {
  const { collection, doc, writeBatch, serverTimestamp } = fb.fs;
  for (let i = 0; i < eintraege.length; i += 200) {
    const batch = writeBatch(fb.db);
    for (const e of eintraege.slice(i, i + 200)) {
      const ref = doc(collection(fb.db, 'spiele'));
      batch.set(ref, { ...e.spiel, erstellt: serverTimestamp() });
      if (e.kg) batch.set(doc(fb.db, 'einteilung', 'm_' + ref.id), { kg: e.kg, geaendert: serverTimestamp(), ...vbFeld() });
    }
    await batch.commit();
  }
}

async function deleteManual(docId) {
  const s = MANUELL.find(x => x.docId === docId);
  if (!s || !confirm(`Spiel löschen?\n\n${fmtDay(s.datum)} ${zeit(s)} · ${s.label}: ${s.heim} – ${s.gast}`)) return;
  const { doc, deleteDoc } = fb.fs;
  try { await deleteDoc(doc(fb.db, 'spiele', docId)); await deleteDoc(doc(fb.db, 'einteilung', 'm_' + docId)); }
  catch (e) { alert('Löschen fehlgeschlagen: ' + (e.code || e.message)); }
}

function renderImport() {
  if ($('#imp')) return;
  const spaltenInfo = [
    ['Datum', 'ja', '17.01.2027 oder 2027-01-17'], ['Uhrzeit', 'nein', '10:00 (leer = offen)'],
    ['Team', 'ja', 'Teamname wie im Portal, z. B. wU10'], ['Heim/Auswärts', 'ja*', 'Heim oder Auswärts'],
    ['Gegner', 'ja*', 'z. B. BG Zehlendorf 1'], ['Halle', 'nein', 'z. B. Putbusser Straße'], ['Adresse', 'nein', 'wird bei bekannten Hallen ergänzt'],
    ['Liga', 'nein', 'z. B. Freundschaftsspiel'], ['Kampfgericht', 'nein', 'Team, nur bei Heimspielen'],
  ];
  $('#note').innerHTML = `<div id="imp-warn"></div><div id="alt-namen"></div>
  <details id="imp" class="imp"><summary>＋ Spiele hinzufügen / importieren</summary>
    <div class="imp-tabs"><button type="button" data-tab="form" class="on">Einzeln eintragen</button><button type="button" data-tab="csv">CSV-Datei importieren</button></div>
    <form id="imp-form" class="imp-form" autocomplete="off">
      <label>Datum*<input type="date" id="if-datum" required></label>
      <label>Uhrzeit<input type="time" id="if-zeit"></label>
      <label>Team*<input id="if-team" list="dl-teams" required placeholder="z. B. wU10"></label>
      <label>Heim/Auswärts*<select id="if-ha"><option value="Heim">Heim</option><option value="Auswärts">Auswärts</option></select></label>
      <label class="wide">Gegner*<input id="if-gegner" required placeholder="z. B. BG Zehlendorf 1"></label>
      <label>Halle<input id="if-halle" list="dl-hallen" placeholder="z. B. Wiesenstraße"></label>
      <label>Adresse<input id="if-adresse" placeholder="bei bekannten Hallen automatisch"></label>
      <label>Liga / Anlass<input id="if-liga" placeholder="z. B. Freundschaftsspiel"></label>
      <label>Kampfgericht<select id="if-kg"></select></label>
      <div class="imp-actions wide"><button type="submit" class="primary">Spiel speichern</button><span id="if-msg" class="imp-msg"></span></div>
    </form>
    <div id="imp-csv" hidden>
      <p>Eine Zeile pro Spiel, erste Zeile = Spaltenüberschriften. Trennzeichen Semikolon oder Komma. Die Reihenfolge der Spalten ist egal, weitere Spalten werden ignoriert – auch eine Datei aus „Excel“-Export lässt sich wieder einlesen.</p>
      <table class="imp-fmt"><tr><th>Spalte</th><th>Pflicht</th><th>Beispiel / Hinweis</th></tr>
        ${spaltenInfo.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join('')}</table>
      <p class="small">* Statt „Heim/Auswärts“ und „Gegner“ gehen auch die Spalten „Heim“ und „Gast“ (wie im Export).</p>
      <div class="imp-actions"><button type="button" id="ic-beispiel">Beispieldatei herunterladen</button>
        <label class="file-btn">CSV-Datei auswählen<input type="file" id="ic-file" accept=".csv,text/csv,text/plain" hidden></label></div>
      <div id="ic-preview"></div>
    </div>
  </details>
  <datalist id="dl-teams"></datalist><datalist id="dl-hallen"></datalist>`;
  refreshDatalists();

  document.querySelectorAll('.imp-tabs button').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.imp-tabs button').forEach(x => x.classList.toggle('on', x === b));
    $('#imp-form').hidden = b.dataset.tab !== 'form'; $('#imp-csv').hidden = b.dataset.tab !== 'csv';
  }));
  $('#if-halle').addEventListener('change', e => { const a = hallenListe().get(e.target.value); if (a && !$('#if-adresse').value) $('#if-adresse').value = a; });
  $('#if-ha').addEventListener('change', e => { $('#if-kg').disabled = e.target.value !== 'Heim'; });

  $('#imp-form').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#if-msg');
    const p = pruefe({ datum: $('#if-datum').value, zeit: $('#if-zeit').value, team: $('#if-team').value, ha: $('#if-ha').value,
      gegner: $('#if-gegner').value, halle: $('#if-halle').value, adresse: $('#if-adresse').value, liga: $('#if-liga').value,
      kg: $('#if-ha').value === 'Heim' ? $('#if-kg').value : '' });
    if (p.fehler.length) { msg.className = 'imp-msg err'; msg.textContent = p.fehler.join(', '); return; }
    if (p.doppelt && !confirm(`${p.spiel.team} hat am ${fmtDay(p.spiel.datum)} um ${p.spiel.zeit || '(ohne Uhrzeit)'} schon ein Spiel. Trotzdem speichern?`)) return;
    msg.className = 'imp-msg'; msg.textContent = 'speichert …';
    try {
      await speichere([p]);
      msg.textContent = `Gespeichert: ${fmtDay(p.spiel.datum)} ${p.spiel.team} – ${p.spiel.heimspiel ? 'gegen' : 'bei'} ${p.spiel.heimspiel ? p.spiel.gast : p.spiel.heim}` + (p.warn.length ? ` (${p.warn.join(', ')})` : '');
      ['#if-zeit', '#if-gegner'].forEach(id => { $(id).value = ''; }); $('#if-kg').value = '';
    } catch (err) { msg.className = 'imp-msg err'; msg.textContent = 'Fehler: ' + (err.code || err.message); }
  });

  $('#ic-beispiel').addEventListener('click', () => {
    const csv = '﻿' + BEISPIEL.map(z => z.join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'wiesel-spiele-import-beispiel.csv'; document.body.appendChild(a); a.click(); a.remove();
  });
  $('#ic-file').addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    zeigeVorschau(parseCsv(await f.text()), f.name);
    e.target.value = '';
  });
}

// CSV einlesen: BOM entfernen, Trennzeichen erkennen, Anführungszeichen beachten
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const ersteZeile = text.split(/\r?\n/)[0] || '';
  const sep = (ersteZeile.match(/;/g) || []).length >= (ersteZeile.match(/,/g) || []).length ? ';' : ',';
  const zeilen = []; let zeile = [], feld = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { feld += '"'; i++; } else inQ = false; } else feld += c; }
    else if (c === '"') inQ = true;
    else if (c === sep) { zeile.push(feld); feld = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; zeile.push(feld); zeilen.push(zeile); zeile = []; feld = ''; }
    else feld += c;
  }
  if (feld || zeile.length) { zeile.push(feld); zeilen.push(zeile); }
  const daten = zeilen.filter(z => z.some(f => f.trim()));
  if (!daten.length) return { fehler: 'Die Datei ist leer.' };
  const kopf = daten[0].map(norm);
  const idx = {};
  for (const [k, namen] of Object.entries(SPALTEN)) { const i = kopf.findIndex(h => namen.includes(h)); if (i >= 0) idx[k] = i; }
  if (idx.datum === undefined || idx.team === undefined) return { fehler: 'Spalten „Datum“ und „Team“ nicht gefunden – bitte die Überschriften wie in der Beispieldatei verwenden.' };
  const gesehen = new Set();
  const rows = daten.slice(1).map((z, n) => {
    const roh = {}; for (const [k, i] of Object.entries(idx)) roh[k] = z[i];
    const p = pruefe(roh); p.zeile = n + 2;
    p.inDatei = !p.fehler.length && gesehen.has(p.key); gesehen.add(p.key);
    return p;
  });
  return { rows };
}

function zeigeVorschau(res, name) {
  const box = $('#ic-preview');
  if (res.fehler) { box.innerHTML = `<div class="imp-msg err">${esc(res.fehler)}</div>`; return; }
  const ok = res.rows.filter(r => !r.fehler.length && !r.doppelt && !r.inDatei);
  const status = r => r.fehler.length ? `<span class="st err">Fehler: ${esc(r.fehler.join(', '))}</span>`
    : r.doppelt ? '<span class="st skip">schon vorhanden – wird übersprungen</span>'
    : r.inDatei ? '<span class="st skip">doppelt in der Datei – übersprungen</span>'
    : `<span class="st ok">OK${r.warn.length ? ' · ' + esc(r.warn.join(', ')) : ''}</span>`;
  box.innerHTML = `<p><b>${esc(name)}</b>: ${res.rows.length} Zeilen, davon <b>${ok.length}</b> importierbar.</p>
    <div class="imp-table-wrap"><table class="imp-prev"><tr><th>Zeile</th><th>Datum</th><th>Zeit</th><th>Team</th><th>Spiel</th><th>Halle</th><th>KG</th><th>Status</th></tr>
    ${res.rows.map(r => `<tr class="${r.fehler.length ? 'err' : r.doppelt || r.inDatei ? 'skip' : ''}"><td>${r.zeile}</td><td>${r.spiel.datum ? esc(fmtDay(r.spiel.datum)) : ''}</td><td>${esc(r.spiel.zeit || '')}</td><td>${esc(r.spiel.team)}</td><td>${esc(r.spiel.heim)} – ${esc(r.spiel.gast)}</td><td>${esc(r.spiel.halle)}</td><td>${esc(r.kg)}</td><td>${status(r)}</td></tr>`).join('')}
    </table></div>
    <div class="imp-actions">${ok.length ? `<button type="button" class="primary" id="ic-go">${ok.length} Spiel${ok.length === 1 ? '' : 'e'} importieren</button>` : ''}<span id="ic-msg" class="imp-msg"></span></div>`;
  $('#ic-go')?.addEventListener('click', async () => {
    const btn = $('#ic-go'), msg = $('#ic-msg');
    btn.disabled = true; msg.className = 'imp-msg'; msg.textContent = 'importiert …';
    try { await speichere(ok); btn.remove(); msg.textContent = `${ok.length} Spiel${ok.length === 1 ? '' : 'e'} importiert.`; }
    catch (err) { btn.disabled = false; msg.className = 'imp-msg err'; msg.textContent = 'Fehler: ' + (err.code || err.message); }
  });
}

// ---------- Orgamail-Generator (nur Admin) ----------
// Baut die wöchentliche Orgamail an die Coaches für eine Woche (Mo–So) aus Spielplan + Kampfgerichten.
// Vorlage (Anrede, Hallen-Hinweise, Schluss) liegt in Firestore „notizen/_orgamail“ (nur Admin), sonst Standard.
// Platzhalter in den Hallen-Hinweisen: {hallendienst} = wer auf- und abschließt (erstes bzw. letztes Heimteam des Tages).
const ORGA_STANDARD = {
  anrede: 'Liebe Coaches,\n\nEs folgt die Orgamail für das kommende Wochenende.',
  hallen: {
    'Wiesenstraße': '{hallendienst}\n\nAchtet beim Aufbau auf die Anleitung aus der Coaches-Cloud!\n\nBitte beachtet wie immer eure KG-Ansetzungen.',
    'Putbusser Straße': '',
  },
  schluss: 'Viel Spaß und Erfolg euch allen!\n\nFreundlicher Gruß,\n\nSamuel',
};
let ORGA_MO = null; // Freitag des gewählten Zeitraums Fr–Do (YYYY-MM-DD)
const orgaVorlage = () => { try { const v = JSON.parse(NOTIZ._orgamail || 'null'); return v ? { ...ORGA_STANDARD, ...v, hallen: { ...ORGA_STANDARD.hallen, ...(v.hallen || {}) } } : ORGA_STANDARD; } catch { return ORGA_STANDARD; } };
const isoTag = d => d.toLocaleDateString('sv-SE');
const plusTage = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return isoTag(d); };
// Standard: Woche des nächsten Sonntags ab heute (So zählt noch zum laufenden Wochenende)
// Zeitraum: Freitag bis Donnerstag (Wochenende + Wochentagsspiele danach, bis zur nächsten Orgamail).
// Standard: von Fr–So das laufende Wochenende, sonst das kommende.
function orgaStartMontag() { const d = new Date(heute + 'T12:00:00'); const wt = d.getDay(); d.setDate(d.getDate() + (wt >= 5 ? 5 - wt : wt === 0 ? -2 : 5 - wt)); return isoTag(d); }
const WOTAG_LANG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const datumDE = s => { const [y, m, d] = s.datum.split('-'); return `${d}.${m}.${y}${zeit(s) === 'offen' ? '' : ' ' + s.zeit}`; };
const kgText = s => !KG[s.id] ? 'offen' : VB.has(String(s.id)) ? 'offen' : KG[s.id];

function orgaDaten(mo = ORGA_MO) {
  const bis = plusTage(mo, 6);
  const woche = ALLE.filter(s => s.datum >= mo && s.datum <= bis && !s.abgesagt && !s.verzicht)
    .sort((a, b) => a.datum.localeCompare(b.datum) || zeit(a).localeCompare(zeit(b)));
  const heim = {}, reihen = ['Wiesenstraße', 'Putbusser Straße'];
  for (const s of woche.filter(s => s.heimspiel)) { const h = offen(s.halle) ? 'Halle offen' : s.halle; (heim[h] = heim[h] || []).push(s); }
  const hallen = [...reihen.filter(h => heim[h]), ...Object.keys(heim).filter(h => !reihen.includes(h)).sort()];
  return { bis, heim, hallen, aus: woche.filter(s => !s.heimspiel) };
}
// Lücke > 3 h zwischen zwei Anwurfzeiten = Halle zwischendurch leer → Schlüsselübergabe klären
const minuten = s => { const m = /^(\d+):(\d+)/.exec(s.zeit || ''); return m ? +m[1] * 60 + +m[2] : null; };
// Hat die Halle am Vortag / Folgetag auch Heimspiele? Dann bleibt aufgebaut (kein Abbau am Vortag, kein Aufbau am Folgetag).
const hallenTagBelegt = (halle, tag) => ALLE.some(s => s.heimspiel && s.halle === halle && s.datum === tag && !s.abgesagt && !s.verzicht);
function dienstInfo(sp) {
  const t = sp[0].datum, wt = WOTAG_LANG[new Date(t + 'T12:00:00').getDay()];
  const bloecke = [[sp[0]]];
  for (let i = 1; i < sp.length; i++) {
    const a = minuten(sp[i - 1]), b = minuten(sp[i]);
    if (a != null && b != null && b - a > 180) bloecke.push([sp[i]]); else bloecke[bloecke.length - 1].push(sp[i]);
  }
  return { wt, bloecke, erst: sp[0].label, letzt: sp[sp.length - 1].label, einTeam: sp.every(s => s.label === sp[0].label),
    aufbau: !hallenTagBelegt(sp[0].halle, plusTage(t, -1)), abbau: !hallenTagBelegt(sp[0].halle, plusTage(t, 1)) };
}
function hallendienst(spiele) {
  const tage = [...new Set(spiele.map(s => s.datum))], z = [];
  for (const t of tage) {
    const { wt, bloecke, erst, letzt, einTeam, aufbau, abbau } = dienstInfo(spiele.filter(s => s.datum === t));
    if (einTeam) {
      z.push(`Die ${erst} schließt die Halle am ${wt} auf${aufbau ? ', baut auf' : ''}${abbau ? ', baut nach dem Spiel ab' : ''} und schließt dann ab.${abbau ? '' : ' Der Aufbau bleibt für den nächsten Tag stehen.'}`);
      continue;
    }
    z.push(aufbau ? `Die ${erst} baut und schließt die Halle am ${wt} auf.` : `Die ${erst} schließt die Halle am ${wt} auf (der Aufbau steht noch vom Vortag).`);
    if (bloecke.length === 1) z.push(`Die Schlüsselübergaben am ${wt} sind alle klar.`);
    for (let i = 1; i < bloecke.length; i++) {
      const vorher = bloecke[i - 1][bloecke[i - 1].length - 1].label, nachher = bloecke[i][0].label;
      z.push(`Die Schlüsselübergabe am ${wt} zwischen ${vorher} und ${nachher} muss geklärt werden.`);
    }
    z.push(abbau ? `Die ${letzt} baut ab und schließt die Halle am ${wt} ab.` : `Die ${letzt} schließt die Halle am ${wt} ab (nicht abbauen, am nächsten Tag wird weitergespielt).`);
  }
  return z.join('\n\n');
}
function orgaTabelle(kopf, zeilen) {
  const td = 'style="border:1px solid #999;padding:3px 6px;text-align:left;vertical-align:top"';
  return {
    html: `<table style="border-collapse:collapse;font-size:13px"><tr>${kopf.map(k => `<th ${td}>${esc(k)}</th>`).join('')}</tr>${zeilen.map(r => `<tr>${r.map(c => `<td ${td}>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`,
    text: [kopf, ...zeilen].map(r => r.join('\t')).join('\n'),
  };
}
const absatzHtml = t => t.trim() ? t.trim().split(/\n\s*\n/).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') : '';
// nurTabellen: nur Überschriften + Tabellen (als Anhang unter der Bilder-Mail)
function orgaBauen(nurTabellen = false) {
  const d = orgaDaten(), teile = [];
  const feld = id => nurTabellen ? '' : ($('#' + id)?.value ?? '');
  teile.push({ t: feld('om-anrede') });
  for (const h of d.hallen) {
    teile.push({ t: `Heimspiele in der ${h}:` });
    // Kampfgericht-Spalte nur, wenn in dieser Halle mindestens ein KG eingetragen ist (Minis meist ohne)
    const mitKg = d.heim[h].some(s => KG[s.id]);
    teile.push({ tab: orgaTabelle(['Datum', 'Halle', 'Nr.', 'Liga', 'Heim', 'Gast', ...(mitKg ? ['Kampfgericht'] : [])],
      d.heim[h].map(s => [datumDE(s), offen(s.halle) ? 'offen' : s.halle, s.spielNr ?? '', s.liga || '', s.heim, s.gast, ...(mitKg ? [kgText(s)] : [])])) });
    teile.push({ t: feld('om-h-' + h) });
  }
  if (d.aus.length) {
    teile.push({ t: 'Auswärtsspiele:' });
    teile.push({ tab: orgaTabelle(['Datum', 'Halle', 'Nr.', 'Liga', 'Heim', 'Gast'],
      d.aus.map(s => [datumDE(s), offen(s.halle) ? 'offen' : s.halle, s.spielNr ?? '', s.liga || '', s.heim, s.gast])) });
  }
  teile.push({ t: feld('om-schluss') });
  const html = teile.map(x => x.tab ? (nurTabellen ? x.tab.html.replace('font-size:13px', 'font-size:11px') : x.tab.html) : nurTabellen ? (x.t.trim() ? `<p style="font-size:12px;margin:10px 0 4px"><b>${esc(x.t.trim())}</b></p>` : '') : absatzHtml(x.t)).join('');
  const text = teile.map(x => x.tab ? x.tab.text : x.t.trim()).filter(Boolean).join('\n\n\n');
  return { html: `<div style="font-family:Arial,sans-serif;font-size:14px">${html}</div>`, text, d };
}
function orgaVorschau() {
  const { html, d } = orgaBauen();
  $('#om-vorschau').innerHTML = html;
  const offenN = Object.values(d.heim).flat().filter(s => !KG[s.id]).length, vbN = Object.values(d.heim).flat().filter(s => KG[s.id] && VB.has(String(s.id))).length;
  $('#om-warn').textContent = [offenN ? `${offenN} Heimspiel${offenN === 1 ? '' : 'e'} ohne Kampfgericht` : '', vbN ? `${vbN} Kampfgericht${vbN === 1 ? '' : 'e'} auf Vorbehalt (in der Mail als „offen“)` : ''].filter(Boolean).join(' · ');
}
function orgaFelder() {
  const v = orgaVorlage(), d = orgaDaten();
  const von = new Date(ORGA_MO + 'T12:00:00'), bis = new Date(d.bis + 'T12:00:00');
  $('#om-woche').textContent = `${TAGE[von.getDay()]} ${von.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} – ${TAGE[bis.getDay()]} ${bis.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
  $('#om-felder').innerHTML = `<label class="wide">Anrede und Einleitung<textarea id="om-anrede" rows="3">${esc(v.anrede)}</textarea></label>
    ${d.hallen.map(h => `<label class="wide">Hinweise ${esc(h)} <span class="small">(unter der Tabelle)</span><textarea id="om-h-${esc(h)}" data-halle="${esc(h)}" rows="6">${esc((v.hallen[h] ?? '').replace('{hallendienst}', hallendienst(d.heim[h])))}</textarea></label>`).join('')}
    ${d.hallen.length ? '' : '<p class="wide small">In dieser Woche gibt es keine Heimspiele.</p>'}
    <label class="wide">Schluss und Gruß<textarea id="om-schluss" rows="4">${esc(v.schluss)}</textarea></label>
    <label class="wide">Link zur Aufbau-Anleitung (Coaches-Cloud) <span class="small">– kommt in den Kurztext zu den Bildern</span><input id="om-cloud" type="url" placeholder="https://…" value="${esc(v.cloud || '')}"></label>`;
  $('#om-felder').querySelectorAll('textarea').forEach(t => t.addEventListener('input', orgaVorschau));
  orgaVorschau();
  orgaBilderZeigen();
}
// ---------- Orgamail als Bilder (Coach-Info zum Teilen, z. B. in der Coaches-Gruppe) ----------
// Je Halle und Tag ein Bild mit Zeitstrahl (Aufbau, Spiele mit KG, Schlüsselübergaben, Abbau) + ein Bild Auswärtsspiele.
// Aufbau/Abbau nur für Hallen, deren Vorlage {hallendienst} enthält (wie im Mailtext).
const KURZ_HALLE = { 'Wiesenstraße': 'Wiesenstraße', 'Putbusser Straße': 'Putbusser' };
function orgaBloecke(sp) {
  const b = [[sp[0]]];
  for (let i = 1; i < sp.length; i++) {
    const a = minuten(sp[i - 1]), c = minuten(sp[i]);
    if (a != null && c != null && c - a > 180) b.push([sp[i]]); else b[b.length - 1].push(sp[i]);
  }
  return b;
}
function bildText(ctx, t, max) { // kürzt mit … auf max Pixel
  if (ctx.measureText(t).width <= max) return t;
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}
function rundRect(ctx, x, y, w, h, r, fill, stroke) {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 3; ctx.stroke(); }
}
// Ein Bild mit einer oder mehreren Spalten (z. B. Samstag | Sonntag). spalten: [{kopf, eintraege, weiter}]
// eintraege: [{art:'dienst'|'spiel'|'schluessel'|'tag', ...}]; weiter = Pfeil von dieser Spalte zur nächsten (Aufbau bleibt stehen)
const BILD_F = (w, s, f = "'Barlow Condensed'") => `${w} ${s}px ${f}, Barlow, Arial, sans-serif`;
const eintragHoehe = e => e.art === 'spiel' ? 150 : e.art === 'tag' ? 84 : 104;
function zeichneSpalte(ctx, x0, y, eintraege) {
  const W = 1080, PAD = 56, LX = x0 + 150, KX = x0 + 230, KW = W - 230 - PAD, F = BILD_F;
  const yStart = y;
  for (const e of eintraege) {
    const h = eintragHoehe(e);
    if (e.art === 'tag') {
      rundRect(ctx, x0 + PAD, y + 8, W - 2 * PAD, h - 16, 14, '#111');
      ctx.font = F(800, 44); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(e.text.toUpperCase(), x0 + PAD + 28, y + h / 2); ctx.textBaseline = 'alphabetic';
    } else if (e.art === 'spiel') {
      ctx.beginPath(); ctx.arc(LX, y + h / 2, 62, 0, 2 * Math.PI); ctx.fillStyle = '#C8102E'; ctx.fill();
      ctx.font = F(800, e.zeit.length > 5 ? 30 : 42); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(e.zeit, LX, y + h / 2 + 2); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      rundRect(ctx, KX, y, KW, h, 18, '#fff');
      ctx.fillStyle = e.aus ? '#111' : '#C8102E'; ctx.fillRect(KX, y + 18, 8, h - 36);
      ctx.font = F(800, 44); const tb = ctx.measureText(e.team).width + 32;
      rundRect(ctx, KX + 32, y + 22, tb, 60, 10, e.aus ? '#111' : '#C8102E');
      ctx.fillStyle = '#fff'; ctx.fillText(e.team, KX + 48, y + 68);
      ctx.font = F(700, 44); ctx.fillStyle = '#111';
      ctx.fillText(bildText(ctx, (e.aus ? 'bei ' : 'vs. ') + e.gegner, KW - tb - 80), KX + 48 + tb, y + 68);
      ctx.font = F(500, 32, 'Barlow'); ctx.fillStyle = '#555';
      ctx.fillText(bildText(ctx, e.zeile2, KW - 70), KX + 34, y + 124);
    } else {
      const gelb = e.art === 'schluessel';
      rundRect(ctx, KX, y + 6, KW, h - 12, 18, gelb ? '#FDE047' : '#fff', gelb ? '#EAB308' : '#111');
      ctx.beginPath(); ctx.arc(LX, y + h / 2, 30, 0, 2 * Math.PI); ctx.fillStyle = gelb ? '#EAB308' : '#111'; ctx.fill();
      ctx.font = '34px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(e.icon, LX, y + h / 2 + 2); ctx.textAlign = 'left';
      ctx.font = F(600, 28, 'Barlow'); ctx.fillStyle = '#555'; ctx.fillText(bildText(ctx, e.label, KW - 64), KX + 32, y + 36);
      ctx.font = F(800, 46); ctx.fillStyle = '#111'; ctx.fillText(bildText(ctx, e.text, KW - 64), KX + 32, y + 76);
      ctx.textBaseline = 'alphabetic';
    }
    y += h + 22;
  }
  return { yStart, yEnde: y, LX };
}
function zeichneBild(titel, unter, spalten) {
  const W = 1080, PAD = 56, KOPF = 260, SK = 100; // SK = Spaltenkopf (Tag)
  const mitKopf = spalten.length > 1;
  const hoehe = sp => sp.eintraege.reduce((n, e) => n + eintragHoehe(e) + 22, 0);
  const inhalt = Math.max(...spalten.map(hoehe));
  const H = KOPF + 50 + (mitKopf ? SK + 40 : 0) + inhalt + 60 + 100;
  const c = document.createElement('canvas'); c.width = W * spalten.length; c.height = H;
  const ctx = c.getContext('2d'), F = BILD_F, BW = c.width;
  ctx.fillStyle = '#f4f4f4'; ctx.fillRect(0, 0, BW, H);
  ctx.fillStyle = '#111'; ctx.fillRect(0, 0, BW, 250);
  ctx.fillStyle = '#C8102E'; ctx.fillRect(0, 250, BW, 10);
  ctx.font = F(800, 38); ctx.fillStyle = '#fff'; ctx.fillText('WEDDINGER', PAD, 82);
  const ww = ctx.measureText('WEDDINGER ').width; ctx.fillStyle = '#C8102E'; ctx.fillText('WIESEL · COACH-INFO', PAD + ww, 82);
  ctx.font = F(800, 92); ctx.fillStyle = '#fff'; ctx.fillText(bildText(ctx, titel.toUpperCase(), BW - 2 * PAD), PAD, 175);
  ctx.font = F(600, 36, 'Barlow'); ctx.fillStyle = '#bbb'; ctx.fillText(unter, PAD, 225);
  const yTop = KOPF + 40;
  const res = spalten.map((sp, i) => {
    const x0 = i * W; let y = yTop;
    if (mitKopf) {
      rundRect(ctx, x0 + PAD, y, W - 2 * PAD, SK, 16, '#111');
      ctx.font = F(800, 52); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(sp.kopf.toUpperCase(), x0 + PAD + 30, y + SK / 2 + 2); ctx.textBaseline = 'alphabetic';
      y += SK + 40;
    }
    const lx = x0 + 150;
    ctx.fillStyle = '#C8102E'; ctx.fillRect(lx - 4, y - 10, 8, hoehe(sp) + 10);
    return zeichneSpalte(ctx, x0, y, sp.eintraege);
  });
  // Pfeile: Ende jeder Spalte; mit „weiter“ zurück nach oben in die nächste Spalte
  res.forEach((r, i) => {
    ctx.fillStyle = ctx.strokeStyle = '#C8102E';
    if (spalten[i].weiter && res[i + 1]) {
      const n = res[i + 1], xm = i * W + W - 28, yu = r.yEnde + 10, yo = yTop - 22;
      ctx.lineWidth = 8; ctx.lineJoin = 'round'; ctx.beginPath();
      ctx.moveTo(r.LX, r.yEnde - 22); ctx.lineTo(r.LX, yu); ctx.lineTo(xm, yu); ctx.lineTo(xm, yo); ctx.lineTo(n.LX, yo); ctx.lineTo(n.LX, yTop - 4); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(n.LX - 18, yTop - 6); ctx.lineTo(n.LX + 18, yTop - 6); ctx.lineTo(n.LX, yTop + 20); ctx.closePath(); ctx.fill();
      ctx.font = F(700, 28, 'Barlow'); ctx.fillStyle = '#C8102E'; ctx.textAlign = 'right';
      ctx.fillText('Aufbau bleibt stehen', xm - 20, yu - 14); ctx.textAlign = 'left';
    } else {
      ctx.beginPath(); ctx.moveTo(r.LX - 18, r.yEnde - 22); ctx.lineTo(r.LX + 18, r.yEnde - 22); ctx.lineTo(r.LX, r.yEnde + 5); ctx.closePath(); ctx.fill();
    }
  });
  ctx.fillStyle = '#111'; ctx.fillRect(0, H - 100, BW, 100);
  ctx.font = F(700, 34); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
  ctx.fillText('spielplan.wieselplus.de', PAD, H - 50);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  return c;
}
// Putbusser (Minis): feste Slots 09:00 und 11:00 mit je zwei Spielen parallel; freie Plätze grau; ohne KG
function zeichnePutbusser(titel, unter, tage) {
  const W = 1080, PAD = 56, F = BILD_F, ZX = PAD, GX = PAD + 150, GAP = 20, CW = (W - GX - PAD - GAP) / 2, RH = 170, SK = 100;
  const slotsVon = sp => { const z = [...new Set(['09:00', '11:00', ...sp.map(s => zeit(s))])].sort(); return z.map(t => Object.assign(sp.filter(s => zeit(s) === t), { t })); };
  const hoehe = t => slotsVon(t.spiele).reduce((n, sl) => n + Math.max(1, Math.ceil(sl.length / 2)) * (RH + 20) + 20, 0);
  const H = 260 + 40 + SK + 40 + Math.max(...tage.map(hoehe)) + 40 + 100;
  const c = document.createElement('canvas'); c.width = W * tage.length; c.height = H;
  const ctx = c.getContext('2d'), BW = c.width;
  ctx.fillStyle = '#f4f4f4'; ctx.fillRect(0, 0, BW, H);
  ctx.fillStyle = '#111'; ctx.fillRect(0, 0, BW, 250); ctx.fillStyle = '#2563EB'; ctx.fillRect(0, 250, BW, 10);
  ctx.font = F(800, 38); ctx.fillStyle = '#fff'; ctx.fillText('WEDDINGER', PAD, 82);
  const ww = ctx.measureText('WEDDINGER ').width; ctx.fillStyle = '#C8102E'; ctx.fillText('WIESEL · COACH-INFO', PAD + ww, 82);
  ctx.font = F(800, 92); ctx.fillStyle = '#fff'; ctx.fillText(bildText(ctx, titel.toUpperCase(), BW - 2 * PAD), PAD, 175);
  ctx.font = F(600, 36, 'Barlow'); ctx.fillStyle = '#bbb'; ctx.fillText(unter, PAD, 225);
  tage.forEach((t, i) => {
    const x0 = i * W; let y = 300;
    rundRect(ctx, x0 + PAD, y, W - 2 * PAD, SK, 16, '#111');
    ctx.font = F(800, 52); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(t.kopf.toUpperCase(), x0 + PAD + 30, y + SK / 2 + 2);
    ctx.font = F(700, 30, 'Barlow'); ctx.fillStyle = '#93C5FD'; ctx.textAlign = 'right'; ctx.fillText('Minis · 2 Felder', x0 + W - PAD - 30, y + SK / 2 + 2); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    y += SK + 40;
    for (const sl of slotsVon(t.spiele)) {
      const reihen = Math.max(1, Math.ceil(sl.length / 2)), hh = reihen * (RH + 20) - 20;
      // Uhrzeit-Block links
      rundRect(ctx, x0 + ZX, y, 130, hh, 18, '#2563EB');
      ctx.font = F(800, 48); ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(sl.t, x0 + ZX + 65, y + hh / 2);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      for (let k = 0; k < reihen * 2; k++) {
        const s = sl[k], cx = x0 + GX + (k % 2) * (CW + GAP), cy = y + Math.floor(k / 2) * (RH + 20);
        if (!s) {
          ctx.save(); ctx.setLineDash([14, 10]); rundRect(ctx, cx, cy, CW, RH, 18, '#e9e9e9', '#c4c4c4'); ctx.restore();
          ctx.font = F(700, 40); ctx.fillStyle = '#aaa'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('Feld frei', cx + CW / 2, cy + RH / 2); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
          continue;
        }
        rundRect(ctx, cx, cy, CW, RH, 18, '#fff');
        ctx.fillStyle = '#2563EB'; ctx.fillRect(cx, cy + 18, 8, RH - 36);
        ctx.font = F(800, 42); const tb = Math.min(ctx.measureText(s.label).width + 28, CW - 50);
        rundRect(ctx, cx + 26, cy + 20, tb, 56, 10, '#2563EB');
        ctx.fillStyle = '#fff'; ctx.fillText(bildText(ctx, s.label, tb - 28), cx + 40, cy + 63);
        ctx.font = F(700, 38); ctx.fillStyle = '#111'; ctx.fillText(bildText(ctx, 'vs. ' + s.gast, CW - 50), cx + 28, cy + 118);
        ctx.font = F(500, 26, 'Barlow'); ctx.fillStyle = '#666'; ctx.fillText(bildText(ctx, s.liga || '', CW - 50), cx + 28, cy + 152);
      }
      y += hh + 40;
    }
  });
  ctx.fillStyle = '#111'; ctx.fillRect(0, H - 100, BW, 100);
  ctx.font = F(700, 34); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText('spielplan.wieselplus.de', PAD, H - 50);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  return c;
}
function orgaBilder(mo = ORGA_MO) {
  const d = orgaDaten(mo), v = orgaVorlage(), bilder = [];
  const datumLang = t => { const x = new Date(t + 'T12:00:00'); return `${WOTAG_LANG[x.getDay()]}, ${x.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`; };
  const kurzTag = t => { const x = new Date(t + 'T12:00:00'); return `${WOTAG_LANG[x.getDay()]}, ${x.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}`; };
  for (const h of d.hallen) {
    const mitDienst = (v.hallen[h] ?? '').includes('{hallendienst}');
    const tage = [...new Set(d.heim[h].map(s => s.datum))];
    if (h === 'Putbusser Straße') {
      if (tage.length) bilder.push({ name: 'Putbusser', canvas: zeichnePutbusser('Putbusser', tage.length === 1 ? datumLang(tage[0]) : tage.map(kurzTag).join(' + '),
        tage.map(t => ({ kopf: kurzTag(t), spiele: d.heim[h].filter(s => s.datum === t) }))) });
      continue;
    }
    const spalten = tage.map((t, ti) => {
      const sp = d.heim[h].filter(s => s.datum === t), e = [];
      const { bloecke: bl, einTeam, aufbau, abbau } = dienstInfo(sp);
      const auf = aufbau ? 'Aufschließen & Aufbau' : 'Aufschließen (Aufbau steht vom Vortag)';
      const ab = abbau ? 'Abbau & Abschließen' : 'Abschließen (nicht abbauen)';
      if (mitDienst) e.push({ art: 'dienst', icon: '🔧', label: einTeam ? `Aufschließen${aufbau ? ', Aufbau' : ''}${abbau ? ', Abbau' : ''} & Abschließen` : auf, text: sp[0].label });
      bl.forEach((b, i) => {
        if (i && mitDienst) e.push({ art: 'schluessel', icon: '🔑', label: 'Schlüsselübergabe klären', text: `${bl[i - 1][bl[i - 1].length - 1].label} → ${b[0].label}` });
        for (const s of b) e.push({ art: 'spiel', zeit: zeit(s), team: s.label, gegner: s.gast, zeile2: `Kampfgericht: ${kgText(s)}${s.liga ? ' · ' + s.liga : ''}` });
      });
      if (mitDienst && !einTeam) e.push({ art: 'dienst', icon: abbau ? '🔧' : '🔒', label: ab, text: sp[sp.length - 1].label });
      return { kopf: kurzTag(t), eintraege: e, weiter: mitDienst && !abbau && tage[ti + 1] === plusTage(t, 1) };
    });
    if (!spalten.length) continue;
    const name = KURZ_HALLE[h] || h;
    bilder.push({ name, canvas: zeichneBild(name, spalten.length === 1 ? datumLang(tage[0]) : spalten.map(s => s.kopf).join(' + '), spalten) });
  }
  if (d.aus.length) {
    const e = [];
    for (const t of [...new Set(d.aus.map(s => s.datum))]) {
      e.push({ art: 'tag', text: datumLang(t) });
      for (const s of d.aus.filter(s => s.datum === t))
        e.push({ art: 'spiel', aus: true, zeit: zeit(s), team: s.label, gegner: s.heim, zeile2: offen(s.halle) ? 'Halle noch offen' : `${s.halle}${s.adresse ? ' · ' + s.adresse : ''}` });
    }
    const von = new Date(mo + 'T12:00:00'), bis = new Date(d.bis + 'T12:00:00');
    bilder.push({ name: 'Auswärtsspiele', canvas: zeichneBild('Auswärtsspiele', `${von.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} – ${bis.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`, [{ eintraege: e }]) });
  }
  return bilder;
}
async function orgaBilderZeigen() {
  const box = $('#om-bilder'); if (!box) return;
  try { await document.fonts.load("800 40px 'Barlow Condensed'"); await document.fonts.load("600 30px Barlow"); } catch {}
  const bilder = orgaBilder();
  box.innerHTML = bilder.length ? '' : '<p class="small">In diesem Zeitraum gibt es keine Spiele.</p>';
  for (const b of bilder) {
    const fig = document.createElement('figure'); fig.className = 'om-bild';
    const url = b.canvas.toDataURL('image/png'), datei = `Coach-Info ${b.name}.png`.replace(/[\/\\:]/g, '-');
    fig.innerHTML = `<img alt="${esc(b.name)}" src="${url}"><figcaption>${esc(b.name)} <a download="${esc(datei)}" href="${url}">Herunterladen</a></figcaption>`;
    box.appendChild(fig);
  }
  ORGA_BILDER = bilder;
}
let ORGA_BILDER = [];
async function orgaBilderTeilen() {
  const msg = $('#om-msg');
  const files = await Promise.all(ORGA_BILDER.map(b => new Promise(r => b.canvas.toBlob(bl => r(new File([bl], `Coach-Info ${b.name}.png`.replace(/[\/\\:]/g, '-'), { type: 'image/png' })), 'image/png'))));
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files, text: orgaKurztext() }); } catch {}
  } else {
    files.forEach(f => { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); });
    msg.className = 'imp-msg'; msg.textContent = 'Teilen geht hier nicht – Bilder wurden heruntergeladen.';
  }
}
const orgaKurztext = () => { const v = orgaVorlage(); return `Hallo Coaches, hier die Infos fürs Wochenende.${v.cloud ? `\nAufbau-Anleitung: ${v.cloud}` : ''}\nBitte beachtet eure KG-Ansetzungen!`; };

// Coach-Bereich: oben die Coach-Info-Bilder des aktuellen bzw. kommenden Wochenendes (Fr–Do)
let CI_SIG = '';
async function renderCoachInfo() {
  if (MODE !== 'view' || !$('#note')) return;
  let box = $('#ci-box');
  if (!box) {
    box = document.createElement('details'); box.id = 'ci-box'; box.className = 'imp ci-box';
    try { box.open = localStorage.getItem('ciZu') !== '1'; } catch { box.open = true; }
    box.innerHTML = `<summary>📋 Coach-Info: Wochenende <span id="ci-datum" class="small"></span></summary><div><div class="om-bilder ci-bilder" id="ci-bilder"></div></div>`;
    $('#note').prepend(box);
    box.addEventListener('toggle', () => { try { localStorage.setItem('ciZu', box.open ? '0' : '1'); } catch {} });
  }
  const mo = orgaStartMontag(), d = orgaDaten(mo);
  const sig = mo + JSON.stringify([...Object.values(d.heim).flat(), ...d.aus].map(s => [s.id, s.zeit, s.halle, KG[s.id] || '']));
  if (sig === CI_SIG) return; CI_SIG = sig;
  try { await document.fonts.load("800 40px 'Barlow Condensed'"); await document.fonts.load("600 30px Barlow"); } catch {}
  const bis = new Date(d.bis + 'T12:00:00'), von = new Date(mo + 'T12:00:00');
  $('#ci-datum').textContent = `${von.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} – ${bis.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}`;
  const bilder = orgaBilder(mo), ziel = $('#ci-bilder');
  ziel.innerHTML = bilder.length ? '' : '<p class="small">In diesem Zeitraum gibt es keine Spiele.</p>';
  for (const b of bilder) {
    const url = b.canvas.toDataURL('image/png');
    const fig = document.createElement('figure'); fig.className = 'om-bild';
    fig.innerHTML = `<a href="${url}" target="_blank" rel="noopener"><img alt="${esc(b.name)}" src="${url}"></a><figcaption>${esc(b.name)} <a download="${esc(`Coach-Info ${b.name}.png`)}" href="${url}">Herunterladen</a></figcaption>`;
    ziel.appendChild(fig);
  }
}
function renderOrgamail() {
  if ($('#om-box')) return;
  const box = document.createElement('details');
  box.id = 'om-box'; box.className = 'imp';
  box.innerHTML = `<summary>✉️ Orgamail erstellen</summary>
    <div>
      <div class="om-nav"><button type="button" id="om-zurueck" aria-label="Woche zurück">◀</button><b id="om-woche"></b><button type="button" id="om-vor" aria-label="Woche vor">▶</button></div>
      <p class="small">Tabellen kommen aus dem Spielplan, Kampfgerichte aus der Einteilung. Wer auf- und abschließt, ist vorausgefüllt (erstes bzw. letztes Heimteam des Tages) – bitte prüfen. Texte hier ändern, dann kopieren und in die Mail einfügen.</p>
      <div class="imp-form" id="om-felder"></div>
      <div class="imp-actions"><button type="button" class="primary" id="om-kopieren">Mail mit Bildern kopieren</button><button type="button" id="om-kopieren-tab">Mail nur mit Tabellen kopieren</button><button type="button" id="om-speichern">Texte als Vorlage speichern</button><span class="imp-msg" id="om-msg"></span></div>
      <p class="om-warn" id="om-warn"></p>
      <h3 class="om-h">Bilder für Mail oder Coaches-Gruppe</h3>
      <div class="imp-actions"><button type="button" class="primary" id="om-teilen">Bilder teilen</button><button type="button" id="om-alle">Alle Bilder herunterladen</button><button type="button" id="om-text">Kurztext kopieren</button></div>
      <div class="om-bilder" id="om-bilder"></div>
      <h3 class="om-h">Mailtext mit Tabellen (Vorschau für „Mail nur mit Tabellen kopieren“)</h3>
      <div class="om-vorschau" id="om-vorschau"></div>
    </div>`;
  const vor = $('#vb-box') || $('#ans-box') || $('#skg-box') || $('#pw-box');
  vor ? $('#note').insertBefore(box, vor) : $('#note').appendChild(box);
  ORGA_MO = orgaStartMontag();
  box.addEventListener('toggle', () => { if (box.open) orgaFelder(); });
  $('#om-zurueck').addEventListener('click', () => { ORGA_MO = plusTage(ORGA_MO, -7); orgaFelder(); });
  $('#om-vor').addEventListener('click', () => { ORGA_MO = plusTage(ORGA_MO, 7); orgaFelder(); });
  $('#om-kopieren-tab').addEventListener('click', async () => {
    const { html, text } = orgaBauen(), msg = $('#om-msg');
    try {
      if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
      else await navigator.clipboard.writeText(text);
      msg.className = 'imp-msg'; msg.textContent = 'Mail mit Tabellen kopiert – jetzt einfügen.';
    } catch { msg.className = 'imp-msg err'; msg.textContent = 'Kopieren ging nicht – bitte die Vorschau unten markieren und Strg+C drücken.'; }
  });
  $('#om-teilen').addEventListener('click', orgaBilderTeilen);
  $('#om-alle').addEventListener('click', () => $('#om-bilder').querySelectorAll('a[download]').forEach((a, i) => setTimeout(() => a.click(), i * 300)));
  $('#om-text').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(orgaKurztext()); $('#om-msg').className = 'imp-msg'; $('#om-msg').textContent = 'Kurztext kopiert.'; } catch {}
  });
  $('#om-kopieren').addEventListener('click', async () => {
    const { text } = orgaBauen(), { html: tabHtml } = orgaBauen(true), msg = $('#om-msg'), v = orgaVorlage();
    // Mail = Anrede + Bilder + Gruß; Tabellen klein darunter zum Nachlesen (falls Bilder im Mailprogramm fehlen)
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px">${absatzHtml($('#om-anrede').value)}`
      + (v.cloud ? `<p>Aufbau-Anleitung: <a href="${esc(v.cloud)}">${esc(v.cloud)}</a></p>` : '')
      + ORGA_BILDER.map(b => `<p><img src="${b.canvas.toDataURL('image/png')}" alt="${esc(b.name)}" width="${b.canvas.width > 1080 ? 900 : 540}" style="max-width:100%;height:auto"></p>`).join('')
      + absatzHtml($('#om-schluss').value) + `<hr><p style="color:#666;font-size:12px">Alle Spiele zum Nachlesen:</p>${tabHtml}</div>`;
    try {
      if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
      else await navigator.clipboard.writeText(text);
      msg.className = 'imp-msg'; msg.textContent = 'Kopiert – jetzt in die Mail einfügen.';
    } catch (e) {
      // Fallback: Vorschau markieren, dann Strg+C
      const r = document.createRange(); r.selectNodeContents($('#om-vorschau')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      msg.className = 'imp-msg err'; msg.textContent = 'Automatisch kopieren ging nicht – Vorschau ist markiert, bitte Strg+C drücken.';
    }
  });
  $('#om-speichern').addEventListener('click', async () => {
    const msg = $('#om-msg'), d = orgaDaten(), alt = orgaVorlage();
    const hallen = { ...alt.hallen };
    // Hallendienst-Zeilen wieder durch den Platzhalter ersetzen, damit sie jede Woche neu berechnet werden
    $('#om-felder').querySelectorAll('textarea[data-halle]').forEach(t => {
      const h = t.dataset.halle, dienst = hallendienst(d.heim[h]);
      hallen[h] = dienst && t.value.includes(dienst) ? t.value.replace(dienst, '{hallendienst}') : t.value;
    });
    const v = { anrede: $('#om-anrede').value, schluss: $('#om-schluss').value, cloud: $('#om-cloud').value.trim(), hallen };
    try {
      const { doc, setDoc, serverTimestamp } = fb.fs;
      await setDoc(doc(fb.db, 'notizen', '_orgamail'), { text: JSON.stringify(v), geaendert: serverTimestamp() });
      msg.className = 'imp-msg'; msg.textContent = 'Vorlage gespeichert (gilt für alle Admins).';
    } catch (err) { console.error(err); msg.className = 'imp-msg err'; msg.textContent = `Fehler beim Speichern (${err?.code || err?.message || 'unbekannt'}).`; }
  });
}

// ---------- Admin-Menü: eine Leiste statt untereinander gestapelter Kästen ----------
// Die Kästen bleiben <details>; die Leiste öffnet immer genau einen davon (nochmal klicken = zu).
const ADMIN_MENU = [['imp', '＋', 'Spiele hinzufügen'], ['om-box', '✉️', 'Orgamail'], ['vb-box', '⏳', 'Vorbehalt'],
  ['ans-box', '📊', 'Ansetzungen'], ['skg-box', '🧑‍⚖️', 'KG selbst eintragen'], ['pw-box', '🔑', 'Passwörter']];
function renderAdminMenu() {
  const note = $('#note');
  if (!note || $('#admin-menu')) return;
  const boxen = ADMIN_MENU.filter(([id]) => $('#' + id));
  const nav = document.createElement('nav');
  nav.id = 'admin-menu'; nav.className = 'admin-menu'; nav.setAttribute('aria-label', 'Admin-Funktionen');
  nav.innerHTML = boxen.map(([id, ic, t]) => `<button type="button" data-box="${id}" aria-pressed="false"><span class="ic">${ic}</span>${t}${id === 'vb-box' ? ' <span class="am-zahl" id="am-vb"></span>' : ''}</button>`).join('');
  const erste = $('#' + boxen[0][0]);
  note.insertBefore(nav, erste);
  note.classList.add('mit-menu');
  const sync = () => nav.querySelectorAll('[data-box]').forEach(b => b.setAttribute('aria-pressed', String(!!$('#' + b.dataset.box)?.open)));
  nav.addEventListener('click', e => {
    const b = e.target.closest('[data-box]'); if (!b) return;
    const ziel = $('#' + b.dataset.box), auf = !ziel.open;
    boxen.forEach(([id]) => { const d = $('#' + id); if (d && d !== ziel && d.open) d.open = false; });
    ziel.open = auf; sync();
  });
  boxen.forEach(([id]) => $('#' + id).addEventListener('toggle', sync));
  // Zähler „auf Vorbehalt“ aus dem Kasten in die Leiste spiegeln
  const z = $('#vb-zahl'), az = $('#am-vb');
  if (z && az) { const k = () => { az.textContent = z.textContent; }; k(); new MutationObserver(k).observe(z, { childList: true, characterData: true, subtree: true }); }
}

// ---------- Passwörter ändern (nur Admin) ----------
// ---------- Ansetzungen: wie oft macht jedes Team Kampfgericht? (für eine faire Verteilung) ----------
function renderAnsetzungen() {
  let box = $('#ans-box');
  if (!box) {
    box = document.createElement('details');
    box.id = 'ans-box'; box.className = 'imp';
    box.innerHTML = `<summary>📊 Kampfgericht-Ansetzungen je Team</summary><div id="ans-inhalt"></div>`;
    const vor = $('#skg-box') || $('#pw-box');
    vor ? $('#note').insertBefore(box, vor) : $('#note').appendChild(box);
    box.addEventListener('toggle', () => { if (box.open) renderAnsetzungen(); });
  }
  if (!box.open) return;
  const nachId = new Map(ALLE.map(s => [String(s.id), s]));
  const z = new Map(CP_TEAMS.map(t => [t, { gesamt: 0, kommend: 0, heim: 0, heimK: 0 }]));
  const zeile = t => { if (!z.has(t)) z.set(t, { gesamt: 0, kommend: 0, heim: 0, heimK: 0 }); return z.get(t); };
  for (const [id, t] of Object.entries(KG)) {
    if (!t) continue;
    const r = zeile(t), sp = nachId.get(String(id));
    r.gesamt++; if (sp && sp.datum >= heute) r.kommend++;
  }
  for (const s of ALLE) if (s.heimspiel && !s.abgesagt && !s.verzicht && s.label) { const r = zeile(s.label); r.heim++; if (s.datum >= heute) r.heimK++; }
  const teams = [...z.keys()].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const max = Math.max(1, ...teams.map(t => z.get(t).gesamt));
  const summe = teams.reduce((n, t) => n + z.get(t).gesamt, 0);
  $('#ans-inhalt').innerHTML = `<p class="small">„Saison“ zählt vergangene und kommende Spiele, „kommend“ nur die ab heute (wie in der Liste). Heimspiele = eigene Heimspiele des Teams zum Vergleich.</p>
    <table class="ans"><thead><tr><th>Team</th><th>KG Saison</th><th>KG kommend</th><th>Heimspiele Saison</th><th>Heimspiele kommend</th><th></th></tr></thead><tbody>
    ${teams.map(t => { const r = z.get(t); return `<tr${CP_TEAMS.includes(t) ? '' : ' class="alt"'}><td>${esc(t)}${CP_TEAMS.includes(t) ? '' : ' <span class="small">(alter Name)</span>'}</td>
      <td>${r.gesamt}</td><td>${r.kommend}</td><td>${r.heim}</td><td>${r.heimK}</td><td class="bar"><span style="width:${Math.round(r.gesamt / max * 100)}%"></span></td></tr>`; }).join('')}
    </tbody><tfoot><tr><td>Summe</td><td>${summe}</td><td></td><td></td><td></td><td></td></tr></tfoot></table>`;
}

// ---------- Kampfgericht: Teams machen ihr eigenes KG ----------
// Für gewählte Teams und einen Zeitraum: bei jedem eigenen Heimspiel das Team selbst als Kampfgericht eintragen.
function renderSelbstKg() {
  if ($('#skg-box')) return;
  const box = document.createElement('details');
  box.id = 'skg-box'; box.className = 'imp';
  box.innerHTML = `<summary>🧑‍⚖️ Kampfgericht: Teams sich selbst eintragen</summary>
    <form class="imp-form" id="skg-form" autocomplete="off">
      <p class="wide small skg-hint">Bei jedem Heimspiel der gewählten Teams im Zeitraum wird das Team selbst als Kampfgericht eingetragen.</p>
      <div class="wide skg-teams" id="skg-teams"></div>
      <label>Von<input type="date" id="skg-von" required></label>
      <label>Bis<input type="date" id="skg-bis" required></label>
      <label class="wide skg-check"><input type="checkbox" id="skg-ueber"> Bereits eingetragene Kampfgerichte überschreiben</label>
      <div class="wide skg-vorschau" id="skg-vorschau"></div>
      <div class="imp-actions wide"><button type="submit" class="primary" id="skg-go" disabled>Eintragen</button><span class="imp-msg" id="skg-msg"></span></div>
    </form>`;
  $('#pw-box') ? $('#note').insertBefore(box, $('#pw-box')) : $('#note').appendChild(box);
  const f = $('#skg-form');
  $('#skg-von').value = heute;
  const zeichneTeams = () => {
    const gewaehlt = new Set([...f.querySelectorAll('.skg-teams input:checked')].map(i => i.value));
    const heimTeams = TEAMS.filter(t => ALLE.some(s => s.label === t && s.heimspiel));
    $('#skg-teams').innerHTML = `<div class="skg-alle"><button type="button" id="skg-all">alle</button><button type="button" id="skg-none">keins</button></div>` +
      heimTeams.map(t => `<label><input type="checkbox" value="${esc(t)}"${gewaehlt.has(t) ? ' checked' : ''}> ${esc(t)}</label>`).join('');
    $('#skg-all').onclick = () => { f.querySelectorAll('.skg-teams input').forEach(i => i.checked = true); vorschau(); };
    $('#skg-none').onclick = () => { f.querySelectorAll('.skg-teams input').forEach(i => i.checked = false); vorschau(); };
  };
  // Welche Spiele wären betroffen?
  const auswahl = () => {
    const teams = new Set([...f.querySelectorAll('.skg-teams input:checked')].map(i => i.value));
    const von = $('#skg-von').value, bis = $('#skg-bis').value, ueber = $('#skg-ueber').checked;
    if (!teams.size || !von || !bis || bis < von) return null;
    const spiele = ALLE.filter(s => s.heimspiel && !s.abgesagt && !s.verzicht && teams.has(s.label) && s.datum >= von && s.datum <= bis);
    const schonSelbst = spiele.filter(s => KG[s.id] === s.label);
    const fremd = spiele.filter(s => KG[s.id] && KG[s.id] !== s.label);
    const neu = spiele.filter(s => !KG[s.id] || (ueber && KG[s.id] !== s.label));
    return { spiele, schonSelbst, fremd, neu, ueber };
  };
  const vorschau = () => {
    const a = auswahl(), v = $('#skg-vorschau'), go = $('#skg-go');
    $('#skg-msg').textContent = '';
    if (!a) { v.textContent = 'Teams und Zeitraum wählen.'; go.disabled = true; go.textContent = 'Eintragen'; return; }
    const teile = [`${a.spiele.length} Heimspiel${a.spiele.length === 1 ? '' : 'e'} im Zeitraum`];
    if (a.schonSelbst.length) teile.push(`${a.schonSelbst.length} schon so eingetragen`);
    if (a.fremd.length) teile.push(a.ueber ? `${a.fremd.length} mit anderem KG werden überschrieben` : `${a.fremd.length} mit anderem KG bleiben unverändert`);
    v.innerHTML = esc(teile.join(' · ')) + (a.neu.length ? '<ul>' + a.neu.slice(0, 40).map(s =>
      `<li>${esc(fmtDay(s.datum))} ${esc(zeit(s))} · <b>${esc(s.label)}</b> – ${esc(s.gast)}${KG[s.id] ? ` <span class="small">(bisher ${esc(KG[s.id])})</span>` : ''}</li>`).join('') +
      (a.neu.length > 40 ? `<li>… und ${a.neu.length - 40} weitere</li>` : '') + '</ul>' : '');
    go.disabled = !a.neu.length;
    go.textContent = a.neu.length ? `${a.neu.length} Spiel${a.neu.length === 1 ? '' : 'e'} eintragen` : 'Nichts einzutragen';
  };
  box.addEventListener('toggle', () => { if (box.open) { zeichneTeams(); vorschau(); } });
  f.addEventListener('change', vorschau);
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const a = auswahl(); if (!a?.neu.length) return;
    const go = $('#skg-go'), msg = $('#skg-msg');
    go.disabled = true; msg.className = 'imp-msg'; msg.textContent = 'speichert …';
    const { doc, writeBatch, serverTimestamp } = fb.fs;
    try {
      for (let i = 0; i < a.neu.length; i += 400) {
        const b = writeBatch(fb.db);
        for (const s of a.neu.slice(i, i + 400)) b.set(doc(fb.db, 'einteilung', String(s.id)), { kg: s.label, geaendert: serverTimestamp(), ...vbFeld() });
        await b.commit();
      }
      for (const s of a.neu) { KG[s.id] = s.label; if (NEU_VB()) VB.add(String(s.id)); else VB.delete(String(s.id)); }
      update(); vorschau();
      msg.textContent = `${a.neu.length} Spiel${a.neu.length === 1 ? '' : 'e'} eingetragen.`;
    } catch (err) { console.error(err); msg.className = 'imp-msg err'; msg.textContent = `Fehler beim Speichern (${err?.code || err?.message || 'unbekannt'}).`; go.disabled = false; }
  });
}

const PW_FEHLER = c => /invalid-credential|wrong-password|user-not-found|invalid-login/.test(c) ? 'Aktuelles Passwort ist falsch.'
  : /weak-password/.test(c) ? 'Neues Passwort ist zu schwach.'
  : /too-many-requests/.test(c) ? 'Zu viele Versuche – bitte ein paar Minuten warten.'
  : /requires-recent-login/.test(c) ? 'Bitte ab- und wieder anmelden und erneut versuchen.'
  : `Fehler (${c || 'unbekannt'}).`;

function renderPasswort() {
  if ($('#pw-box')) return;
  const form = (id, titel, hinweis) => `
    <form class="imp-form pw-form" id="${id}" autocomplete="off">
      <h3 class="wide">${titel}</h3><p class="wide small">${hinweis}</p>
      <label class="wide">Aktuelles Passwort<input type="password" name="alt" required autocomplete="current-password"></label>
      <label>Neues Passwort<input type="password" name="neu" required minlength="8" autocomplete="new-password"></label>
      <label>Neues Passwort wiederholen<input type="password" name="neu2" required minlength="8" autocomplete="new-password"></label>
      <div class="imp-actions wide"><button type="submit" class="primary">Passwort ändern</button>
        <button type="button" class="reset-btn">Altes vergessen? Reset-Link per E-Mail</button><span class="imp-msg"></span></div>
    </form>`;
  const box = document.createElement('details');
  box.id = 'pw-box'; box.className = 'imp';
  box.innerHTML = `<summary>🔑 Passwörter ändern</summary>
    ${form('pw-coach', 'Coach-Passwort', `Für die Coach-Anmeldung. Danach müssen sich alle Coaches mit dem neuen Passwort neu anmelden – also das neue Passwort an alle weitergeben.`)}
    ${form('pw-admin', 'Admin-Passwort', `Dein eigenes Passwort für den Admin-Login.`)}`;
  $('#note').appendChild(box);
  for (const [id, email, wo] of [['#pw-coach', PORTAL_EMAIL, 'das Coach-Postfach'], ['#pw-admin', ADMIN_EMAIL, 'das Admin-Postfach']]) {
    const f = $(id);
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const msg = f.querySelector('.imp-msg'), btn = f.querySelector('button');
      const alt = f.alt.value, neu = f.neu.value, neu2 = f.neu2.value;
      const fehler = t => { msg.className = 'imp-msg err'; msg.textContent = t; };
      if (neu !== neu2) return fehler('Die neuen Passwörter stimmen nicht überein.');
      if (neu.length < 8) return fehler('Das neue Passwort muss mindestens 8 Zeichen haben.');
      if (neu === alt) return fehler('Das neue Passwort ist dasselbe wie das alte.');
      btn.disabled = true; msg.className = 'imp-msg'; msg.textContent = 'ändert …';
      try {
        await aenderePasswort(email, alt, neu);
        f.reset(); msg.textContent = 'Passwort geändert.' + (email === PORTAL_EMAIL ? ' Bitte das neue Passwort an die Coaches weitergeben.' : '');
      } catch (err) { console.error(err); fehler(PW_FEHLER(err?.code || '')); }
      finally { btn.disabled = false; }
    });
    f.querySelector('.reset-btn').addEventListener('click', async () => {
      const msg = f.querySelector('.imp-msg');
      if (!confirm(`Link zum Zurücksetzen an ${wo} schicken?`)) return;
      try { await resetMail(email); msg.className = 'imp-msg'; msg.textContent = `E-Mail an ${wo} verschickt – Link öffnen und neues Passwort setzen.`; }
      catch (err) { msg.className = 'imp-msg err'; msg.textContent = PW_FEHLER(err?.code || ''); }
    });
  }
}

// E-Mail mit Link zum Zurücksetzen (Firebase verschickt sie an das Postfach des Benutzers)
async function resetMail(email) {
  await fb.auth.sendPasswordResetEmail(fb.authObj, email);
}

// Ändert das Passwort eines Benutzers. Eigener Admin-Benutzer: erneut bestätigen und ändern.
// Coach-Benutzer: in einer zweiten, getrennten Firebase-Instanz anmelden, damit die Admin-Sitzung bestehen bleibt.
async function aenderePasswort(email, alt, neu) {
  const a = fb.auth;
  if (email === fb.authObj.currentUser?.email) {
    const user = fb.authObj.currentUser;
    await a.reauthenticateWithCredential(user, a.EmailAuthProvider.credential(email, alt));
    await a.updatePassword(user, neu);
    return;
  }
  const zweit = fb.initializeApp(firebaseConfig, 'pw-' + Date.now());
  const zAuth = a.getAuth(zweit);
  try {
    await a.setPersistence?.(zAuth, a.inMemoryPersistence);
    const cred = await a.signInWithEmailAndPassword(zAuth, email, alt);
    await a.updatePassword(cred.user, neu);
  } finally {
    try { await a.signOut(zAuth); } catch {}
  }
}

// ---------- Kampfgericht auf Vorbehalt (nur Admin) ----------
// an = true: auf Vorbehalt setzen; an = false: bestätigen (Vorbehalt aufheben). Nur Spiele mit eingetragenem KG.
async function setVorbehalt(ids, an) {
  const { doc, writeBatch, serverTimestamp, deleteField } = fb.fs;
  ids = ids.map(String).filter(id => KG[id] && VB.has(id) !== an);
  for (let i = 0; i < ids.length; i += 400) {
    const b = writeBatch(fb.db);
    for (const id of ids.slice(i, i + 400)) b.set(doc(fb.db, 'einteilung', id), { vorbehalt: an ? true : deleteField(), geaendert: serverTimestamp() }, { merge: true });
    await b.commit();
  }
  for (const id of ids) an ? VB.add(id) : VB.delete(id);
  update();
  return ids.length;
}
function renderVorbehalt() {
  let box = $('#vb-box');
  if (!box) {
    box = document.createElement('details');
    box.id = 'vb-box'; box.className = 'imp';
    box.innerHTML = `<summary>⏳ Kampfgericht auf Vorbehalt <span class="vb-zahl" id="vb-zahl"></span></summary>
      <div><p class="small">Kampfgerichte auf Vorbehalt sehen nur Admins (gelb markiert). Coaches sehen dort kein Kampfgericht, bis ein Admin bestätigt.
        Einzelne Spiele: Knopf im Kampfgericht-Feld. Die Knöpfe hier gelten für alle Heimspiele, die gerade in der Liste stehen (Filter oben).</p>
      <div class="imp-actions"><button type="button" id="vb-alle-set"></button><button type="button" class="primary" id="vb-alle-ok"></button><span class="imp-msg" id="vb-msg"></span></div>
      <label class="skg-check vb-neu"><input type="checkbox" id="vb-neu"> Neue Einträge automatisch auf Vorbehalt setzen (auf diesem Gerät)</label></div>`;
    const vor = $('#ans-box') || $('#skg-box') || $('#pw-box');
    vor ? $('#note').insertBefore(box, vor) : $('#note').appendChild(box);
    $('#vb-neu').checked = NEU_VB();
    $('#vb-neu').addEventListener('change', e => { try { localStorage.setItem('kgNeuVorbehalt', e.target.checked ? '1' : '0'); } catch {} });
    const los = async an => {
      const ids = AKTUELL.filter(s => s.heimspiel && KG[s.id] && VB.has(String(s.id)) !== an).map(s => String(s.id)), msg = $('#vb-msg');
      if (!ids.length) return;
      msg.className = 'imp-msg'; msg.textContent = 'speichert …';
      try {
        const n = await setVorbehalt(ids, an);
        msg.textContent = an ? `${n} Kampfgericht${n === 1 ? '' : 'e'} auf Vorbehalt gesetzt.` : `${n} Vorbehalt${n === 1 ? '' : 'e'} bestätigt.`;
      } catch (err) { console.error(err); msg.className = 'imp-msg err'; msg.textContent = `Fehler beim Speichern (${err?.code || err?.message || 'unbekannt'}).`; }
    };
    $('#vb-alle-set').addEventListener('click', () => los(true));
    $('#vb-alle-ok').addEventListener('click', () => los(false));
  }
  const gesamt = SPIELE.filter(s => s.heimspiel && VB.has(String(s.id))).length;
  $('#vb-zahl').textContent = gesamt ? `(${gesamt})` : '';
  const heim = AKTUELL.filter(s => s.heimspiel && KG[s.id]);
  const nSet = heim.filter(s => !VB.has(String(s.id))).length, nOk = heim.length - nSet;
  const set = $('#vb-alle-set'), ok = $('#vb-alle-ok');
  set.textContent = !nSet ? 'Keine Kampfgerichte ohne Vorbehalt in der Liste'
    : nSet === 1 ? '1 angezeigtes Kampfgericht auf Vorbehalt' : `Alle ${nSet} angezeigten Kampfgerichte auf Vorbehalt`;
  ok.textContent = !nOk ? 'Keine Vorbehalte in der Liste' : nOk === 1 ? '1 angezeigten Vorbehalt bestätigen' : `Alle ${nOk} angezeigten Vorbehalte bestätigen`;
  set.disabled = !nSet; ok.disabled = !nOk;
}

// ---------- Firebase ----------
async function saveKg(sel) {
  const id = sel.dataset.id, v = sel.value, ok = $('#ok-' + id);
  const { doc, setDoc, deleteDoc, serverTimestamp } = fb.fs;
  ok.className = 'saved'; ok.textContent = 'speichert …';
  try {
    const ref = doc(fb.db, 'einteilung', String(id));
    // Vorbehalt bleibt beim Teamwechsel erhalten; neue Einträge je nach Schalter „Neue Einträge auf Vorbehalt“
    const vb = KG[id] ? VB.has(String(id)) : NEU_VB();
    if (v) await setDoc(ref, { kg: v, geaendert: serverTimestamp(), ...(vb ? { vorbehalt: true } : {}) }); else await deleteDoc(ref);
    $('#kg-' + id)?.classList.toggle('offen', !v);
    ok.textContent = 'gespeichert';
    setTimeout(() => { if (ok.textContent === 'gespeichert') ok.textContent = ''; }, 2000);
  } catch (e) {
    ok.className = 'saved err'; ok.textContent = 'Fehler';
    console.error(e);
  }
}

function showLogin(fehler = '') {
  $('#app').hidden = true; $('#login').hidden = false;
  const unten = MODE === 'admin'
    ? `<a class="alt-login" href="coach.html">Doch nur Coach? Zurück zur Coach-Anmeldung</a>`
    : `<a class="alt-login" href="admin.html">Du bist schuld, wenn keiner am Kampfgericht sitzt? → Admin-Login</a>
       <a class="alt-login" href="./">Ohne Login: öffentlicher Spielplan (ohne Kampfgericht)</a>`;
  $('#login').innerHTML = `<h2>${MODE === 'admin' ? 'Admin-Login' : 'Coach-Anmeldung'}</h2>
    <form id="lf"><input type="password" id="pw" placeholder="Passwort" autocomplete="current-password" autofocus>
    <div class="err">${esc(fehler)}</div><button>Anmelden</button></form>
    <div id="forgot-box"></div><div class="forgot-msg" id="forgot-msg"></div>
    ${unten}`;
  // „Passwort vergessen?“ wie in der SR-Quittungs-App: erst nachfragen, dann Link schicken
  const forgotBox = (frage = false) => {
    const box = $('#forgot-box');
    box.innerHTML = frage
      ? `<div class="confirm-reset" role="group" aria-label="Passwort zurücksetzen">
           <p>${MODE === 'admin' ? 'Admin' : 'Coach'}-Passwort zurücksetzen? Der Link dafür kommt per E-Mail.</p>
           <button type="button" id="reset-ja">Ja, Link schicken</button>
           <button type="button" class="ghost" id="reset-nein">Abbrechen</button></div>`
      : `<button type="button" class="forgot" id="forgot">Passwort vergessen?</button>`;
    const m = $('#forgot-msg');
    $('#forgot')?.addEventListener('click', () => { m.textContent = ''; forgotBox(true); });
    $('#reset-nein')?.addEventListener('click', () => forgotBox(false));
    $('#reset-ja')?.addEventListener('click', async () => {
      forgotBox(false); m.className = 'forgot-msg'; m.textContent = '';
      try { await resetMail(MODE === 'admin' ? ADMIN_EMAIL : PORTAL_EMAIL); m.className = 'forgot-msg ok';
        m.textContent = 'Link zum Zurücksetzen ist per E-Mail unterwegs.'; }
      catch (err) { m.className = 'forgot-msg err'; m.textContent = PW_FEHLER(err?.code || ''); }
    });
  };
  forgotBox(false);
  $('#lf').addEventListener('submit', async e => {
    e.preventDefault();
    // Hauptseite: Portal- ODER Admin-Passwort; Admin-Seite: nur Admin-Passwort
    const pw = $('#pw').value;
    const emails = MODE === 'admin' ? [ADMIN_EMAIL] : [PORTAL_EMAIL, ADMIN_EMAIL];
    try {
      let last;
      for (const em of emails) {
        try { await fb.auth.signInWithEmailAndPassword(fb.authObj, em, pw); return; }
        catch (e) { last = e; if (!/invalid-credential|wrong-password|user-not-found|invalid-login/.test(e?.code || '')) break; }
      }
      throw last;
    }
    catch (err) {
      const c = err?.code || '';
      showLogin(/invalid-credential|wrong-password|user-not-found|invalid-login/.test(c) ? 'Passwort falsch.'
        : /too-many-requests/.test(c) ? 'Zu viele Versuche – bitte kurz warten.'
        : `Anmeldung fehlgeschlagen (${c || err?.message || 'unbekannt'}).`);
    }
  });
}

async function initFirebase(standText) {
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js'), import(FB + 'firebase-firestore.js')]);
  const app = initializeApp(firebaseConfig);
  fb = { auth, fs, initializeApp, authObj: auth.getAuth(app), db: fs.getFirestore(app), unsub: null };
  fb.authObj.languageCode = 'de'; // Reset-Mails auf Deutsch
  $('#stand').textContent = standText;
  auth.onAuthStateChanged(fb.authObj, user => {
    fb.unsub?.(); fb.unsub = null;
    if (!user) return showLogin();
    // Coach auf der Admin-Seite: NICHT abmelden (sonst ist auch die Coach-Anmeldung weg), nur Admin-Login anbieten
    if (MODE === 'admin' && !IST_ADMIN(user.email)) return showLogin('Du bist als Coach angemeldet. Für den Admin-Bereich bitte das Admin-Passwort eingeben.');
    ADMIN_USER = IST_ADMIN(user.email);
    $('#login').hidden = true; $('#app').hidden = false;
    $('#stand').innerHTML = `${esc(standText)}<button id="logout">Abmelden</button>`;
    $('#logout').addEventListener('click', () => auth.signOut(fb.authObj));
    const unsubSpiele = fs.onSnapshot(fs.collection(fb.db, 'spiele'), snap => {
      MANUELL = []; snap.forEach(d => MANUELL.push(fromDoc(d.id, d.data())));
      rebuild();
      if (MODE === 'admin' && document.activeElement?.closest?.('#list') && document.activeElement.tagName === 'SELECT') return;
      update();
    }, err => {
      console.warn('Manuelle Spiele nicht lesbar:', err);
      if (MODE === 'admin' && $('#imp-warn')) $('#imp-warn').innerHTML = `<div class="note">Manuelle Spiele können nicht geladen werden (${esc(err.code || err.message)}). Bitte die Firestore-Regeln aktualisieren.</div>`;
    });
    const unsubKg = fs.onSnapshot(fs.collection(fb.db, 'einteilung'), snap => {
      // Vorbehalt-Einträge nur für Admins; für Coaches gibt es dort (noch) kein Kampfgericht
      KG = {}; VB = new Set();
      snap.forEach(d => { const x = d.data(); if (x.vorbehalt && !ADMIN_USER) return; KG[d.id] = x.kg; if (x.vorbehalt) VB.add(d.id); });
      // Beim Bearbeiten nicht unter den Fingern neu zeichnen
      if (MODE === 'admin' && document.activeElement?.tagName === 'SELECT') return;
      update();
    }, err => { console.error(err); $('#list').innerHTML = `<div class="empty">Einteilung konnte nicht geladen werden (${esc(err.code || err.message)}).</div>`; });
    let unsubNotiz = () => {};
    if (MODE === 'admin' && IST_ADMIN(user.email)) unsubNotiz = fs.onSnapshot(fs.collection(fb.db, 'notizen'), snap => {
      NOTIZ = {}; snap.forEach(d => { NOTIZ[d.id] = d.data().text; });
      update();
    }, err => console.warn('Notizen nicht lesbar (Firestore-Regeln für „notizen“ ergänzen?):', err));
    fb.unsub = () => { unsubSpiele(); unsubKg(); unsubNotiz(); };
    if (MODE === 'admin') { renderImport(); renderSelbstKg(); renderAnsetzungen(); renderVorbehalt(); renderOrgamail(); renderPasswort(); renderAdminMenu(); }
    if (!Object.keys(COACHES).length) loadCoaches();
    update();
  });
}

// Öffentliche Seite: manuelle Spiele lesen, falls die Regeln das ohne Login erlauben – sonst still weglassen
async function initPublic() {
  try {
    const [{ initializeApp }, fs] = await Promise.all([import(FB + 'firebase-app.js'), import(FB + 'firebase-firestore.js')]);
    const db = fs.getFirestore(initializeApp(firebaseConfig));
    fs.onSnapshot(fs.collection(db, 'spiele'), snap => {
      MANUELL = []; snap.forEach(d => MANUELL.push(fromDoc(d.id, d.data())));
      rebuild(); update();
    }, () => {});
  } catch { /* ohne Firebase: nur Verbandsspiele */ }
}

// ---------- Start ----------
try {
  const standText = await loadSpiele();
  if (MODE === 'public') {
    $('#stand').innerHTML = `<a class="login-btn" href="coach.html">Anmelden</a><span class="stand-txt">${esc(standText)}</span>`;
    $('#login').hidden = true; $('#app').hidden = false;
    update();
    if (firebaseConfig) initPublic();
  } else if (firebaseConfig) {
    await initFirebase(standText);
  } else {
    $('#stand').textContent = standText;
    if (MODE === 'admin') $('#note').innerHTML = '<div class="note">Die Kampfgericht-Einteilung wird freigeschaltet, sobald Firebase eingerichtet ist.</div>';
    $('#login').hidden = true; $('#app').hidden = false;
    update();
  }
} catch (e) {
  $('#app').hidden = false; $('#login').hidden = true;
  $('#list').innerHTML = `<div class="empty">Spielplan konnte nicht geladen werden (${esc(e.message)}).</div>`;
}
