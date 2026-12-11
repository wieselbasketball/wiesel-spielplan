// Wiesel Spielplan – gemeinsame Logik für Hauptseite (data-mode="view") und Admin (data-mode="admin")
import { firebaseConfig, PORTAL_EMAIL, ADMIN_EMAIL } from './firebase-config.js?v=17';

const MODE = document.body.dataset.mode === 'admin' ? 'admin' : 'view';
const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
const HALLEN = [['alle', 'Alle Heimspiele'], ['Wiesenstraße', 'Nur Wiesenstraße'], ['Putbusser Straße', 'Nur Putbusser']];
const TAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const heute = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in lokaler Zeit

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let SPIELE = [], TEAMS = [], KG = {}, fb = null, AKTUELL = [];
// heim: 'alle' | Hallenname | '' (keine Heimspiele)
// kg: '' = alle, '__offen' = ohne Kampfgericht, sonst Teamname (wer KG macht)
const state = { heim: 'alle', team: '', kg: '', auswaerts: false };

// ---------- Daten ----------
// Teamname aus dem Control Panel (cpName); nur als Notlösung aus DBB-Daten gebaut
function label(s) {
  if (s.cpName) return s.cpName;
  const n = (String(s.team).match(/(\d+)\s*$/) || [, '1'])[1];
  if (/senior/i.test(s.ak || '')) return (s.geschlecht === 'w' ? 'Damen ' : 'Herren ') + n;
  return (s.geschlecht === 'w' ? 'w' : 'm') + (s.ak || '?') + '-' + n;
}
const sortKey = l => {
  const m = l.match(/U(\d+)/);
  return (l.startsWith('Herren') ? '0' : l.startsWith('Damen') ? '1' : '2' + String(99 - (m ? +m[1] : 0)).padStart(2, '0')) + l;
};
const offen = h => !h || /^n\.?\s*n\.?$/i.test(h) || /terminabsprache/i.test(h);
const zeit = s => (!s.zeit || s.zeit === '23:59') ? 'offen' : s.zeit;
const fmtDay = d => { const dt = new Date(d + 'T12:00:00'); return `${TAGE[dt.getDay()]}, ${dt.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })}`; };
const maps = s => s.adresse && !offen(s.halle) ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.halle + ', ' + s.adresse)}` : null;

async function loadSpiele() {
  const r = await fetch('data/spiele.json?t=' + Date.now());
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  // Gruppe innerhalb eines Tages: Heimspiele je Halle, dann alle Auswärtsspiele zusammen
  SPIELE = d.spiele.filter(s => s.datum >= heute)
    .map(s => ({ ...s, label: label(s), gruppe: s.heimspiel ? (offen(s.halle) ? '1' : '0') + s.halle : '2' }))
    .sort((a, b) => a.datum.localeCompare(b.datum) || a.gruppe.localeCompare(b.gruppe) || String(a.zeit).localeCompare(String(b.zeit)));
  TEAMS = [...new Set(d.spiele.map(label))].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  const st = new Date(d.stand);
  return `Stand ${st.toLocaleDateString('de-DE')}`;
}

// ---------- Anzeige ----------
function kgHtml(s) {
  const v = KG[s.id] || '';
  const cls = `kg${v ? '' : ' offen'}`;
  if (!fb) return MODE === 'admin' ? `<div class="kg offen"><b>Kampfgericht</b><select disabled><option>folgt</option></select></div>` : '';
  if (MODE === 'view') return `<div class="${cls}"><b>Kampfgericht</b><span class="val">${v ? esc(v) : 'offen'}</span></div>`;
  const opts = ['<option value="">offen</option>', ...TEAMS.map(t => `<option${t === v ? ' selected' : ''}>${esc(t)}</option>`)];
  if (v && !TEAMS.includes(v)) opts.push(`<option selected>${esc(v)}</option>`);
  return `<div class="${cls}" id="kg-${s.id}"><b>Kampfgericht</b><select data-id="${s.id}">${opts.join('')}</select><span class="saved" id="ok-${s.id}"></span></div>`;
}

function card(s) {
  if (!s.heimspiel) {
    const m = maps(s);
    const halle = offen(s.halle) ? 'Halle noch offen' : (m ? `<a href="${m}" target="_blank" rel="noopener">${esc(s.halle)}</a>` : esc(s.halle));
    return `<div class="card away${s.abgesagt ? ' abgesagt' : ''}">
    <div class="time">${esc(zeit(s))}</div>
    <div class="match"><span class="badge">${esc(s.label)}</span>${esc(s.heim)} – ${esc(s.gast)}${s.abgesagt ? ' (abgesagt)' : ''}</div>
    <div class="meta">${esc(s.liga)} · ${halle}</div>
  </div>`;
  }
  return `<div class="card${s.abgesagt ? ' abgesagt' : ''}">
    <div class="time">${esc(zeit(s))}</div>
    <div class="match"><span class="badge">${esc(s.label)}</span>${esc(s.heim)} – ${esc(s.gast)}${s.abgesagt ? ' (abgesagt)' : ''}</div>
    <div class="meta">${esc(s.liga)}</div>
    ${kgHtml(s)}
  </div>`;
}

function renderFilters() {
  const halls = HALLEN.map(([v, t]) => `<label class="chip"><input type="checkbox" data-halle="${esc(v)}"${state.heim === v ? ' checked' : ''}> ${t}</label>`).join('');
  const teamSel = `<select id="f-team"><option value="">Spiele: alle Teams</option>${TEAMS.map(t => `<option${t === state.team ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const kgSel = fb ? `<select id="f-kg"><option value="">Kampfgericht: alle</option><option value="__offen"${state.kg === '__offen' ? ' selected' : ''}>Kampfgericht: noch offen</option>${TEAMS.map(t => `<option value="${esc(t)}"${t === state.kg ? ' selected' : ''}>Kampfgericht: ${esc(t)}</option>`).join('')}</select>` : '';
  const aus = `<label class="chip away-chip"><input type="checkbox" id="f-aus"${state.auswaerts ? ' checked' : ''}> Auswärtsspiele</label>`;
  $('#filters').innerHTML = `<div class="halls">${halls}${aus}</div>${teamSel}${kgSel}`;
  // Halle anhaken = nur diese Halle; Haken wieder wegnehmen = zurück zu allen Heimspielen
  // Halle anhaken = nur diese Halle; Halle abhaken = wieder alle Heimspiele;
  // „Alle Heimspiele“ abhaken = gar keine Heimspiele (z. B. um nur Auswärtsspiele zu sehen)
  document.querySelectorAll('[data-halle]').forEach(cb => cb.addEventListener('change', () => {
    const v = cb.dataset.halle;
    state.heim = cb.checked ? v : (v === 'alle' ? '' : 'alle');
    update();
  }));
  $('#f-team').addEventListener('change', e => { state.team = e.target.value; update(); });
  $('#f-aus').addEventListener('change', e => { state.auswaerts = e.target.checked; update(); });
  $('#f-kg')?.addEventListener('change', e => { state.kg = e.target.value; update(); });
}

function update() {
  renderFilters(); renderList();
}

function renderList() {
  // Nichts angehakt = alle Heim- und Auswärtsspiele
  const nichts = !state.heim && !state.auswaerts;
  const heimSel = nichts ? 'alle' : state.heim, ausSel = nichts || state.auswaerts;
  // Hallenfilter gilt für Heimspiele; Auswärtsspiele kommen per Haken dazu
  const list = AKTUELL = SPIELE.filter(s =>
    (s.heimspiel ? (heimSel === 'alle' || s.halle === heimSel) : ausSel) &&
    (!state.team || s.label === state.team) &&
    // Kampfgericht-Filter betrifft nur Heimspiele
    (!state.kg || (s.heimspiel && (state.kg === '__offen' ? !KG[s.id] : KG[s.id] === state.kg))));
  const heim = list.filter(s => s.heimspiel), aus = list.length - heim.length;
  const offenCount = fb ? heim.filter(s => !KG[s.id]).length : 0;
  const zaehler = [
    heimSel && `${heim.length} Heimspiel${heim.length === 1 ? '' : 'e'}`,
    ausSel && `${aus} Auswärtsspiel${aus === 1 ? '' : 'e'}`,
    fb && heimSel && `${offenCount} ohne KG`].filter(Boolean).join(' · ');
  $('#count').innerHTML = `<span>${esc(zaehler)}</span>` + (list.length
    ? `<span class="export"><button id="ex-csv" type="button">Excel</button><button id="ex-print" type="button">Drucken / PDF</button></span>` : '');
  $('#ex-csv')?.addEventListener('click', exportCsv);
  $('#ex-print')?.addEventListener('click', () => window.print());
  let html = '', lastDay = '', lastHall = null;
  for (const s of list) {
    if (s.datum !== lastDay) {
      html += `<h2 class="day${s.datum === heute ? ' today' : ''}">${fmtDay(s.datum)}${s.datum === heute ? ' · heute' : ''}</h2>`;
      lastDay = s.datum; lastHall = null;
    }
    if ((heimSel === 'alle' || ausSel) && s.gruppe !== lastHall) {
      const m = maps(s);
      html += !s.heimspiel ? `<h3 class="hall away">Auswärts</h3>`
        : offen(s.halle) ? `<h3 class="hall">Halle noch offen</h3>`
        : `<h3 class="hall">${m ? `<a href="${m}" target="_blank" rel="noopener">${esc(s.halle)}</a>` : esc(s.halle)}</h3>`;
      lastHall = s.gruppe;
    }
    html += card(s);
  }
  if (!list.length) html = `<div class="empty">Keine Spiele für diese Auswahl.</div>`;
  $('#list').innerHTML = html;
  if (MODE === 'admin' && fb) document.querySelectorAll('.kg select[data-id]').forEach(sel => sel.addEventListener('change', () => saveKg(sel)));
}

// ---------- Export ----------
// Exportiert genau die gerade gefilterte Liste
function exportCsv() {
  const kopf = ['Datum', 'Tag', 'Uhrzeit', 'Team', 'Heim', 'Gast', 'Heim/Auswärts', 'Liga', 'Halle', 'Adresse', 'Kampfgericht', 'Status'];
  const zelle = v => { const t = String(v ?? ''); return /[;"\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const zeilen = AKTUELL.map(s => {
    const dt = new Date(s.datum + 'T12:00:00');
    return [dt.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }), TAGE[dt.getDay()], zeit(s), s.label, s.heim, s.gast,
      s.heimspiel ? 'Heim' : 'Auswärts', s.liga, offen(s.halle) ? 'offen' : s.halle, offen(s.halle) ? '' : s.adresse,
      s.heimspiel && fb ? (KG[s.id] || 'offen') : '', s.abgesagt ? 'abgesagt' : ''];
  });
  // Semikolon + BOM, damit Excel (deutsch) Umlaute und Spalten richtig erkennt
  const csv = '\ufeff' + [kopf, ...zeilen].map(z => z.map(zelle).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `wiesel-spielplan-${heute}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- Firebase ----------
async function saveKg(sel) {
  const id = sel.dataset.id, v = sel.value, ok = $('#ok-' + id);
  const { doc, setDoc, deleteDoc, serverTimestamp } = fb.fs;
  ok.className = 'saved'; ok.textContent = 'speichert …';
  try {
    const ref = doc(fb.db, 'einteilung', String(id));
    if (v) await setDoc(ref, { kg: v, geaendert: serverTimestamp() }); else await deleteDoc(ref);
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
    ? `<a class="alt-login" href="./">Doch nur Coach? Zurück zur Coach-Anmeldung</a>`
    : `<a class="alt-login" href="admin.html">Du bist schuld, wenn keiner am Kampfgericht sitzt? → Admin-Login</a>`;
  $('#login').innerHTML = `<h2>${MODE === 'admin' ? 'Admin-Login' : 'Coach-Anmeldung'}</h2>
    <form id="lf"><input type="password" id="pw" placeholder="Passwort" autocomplete="current-password" autofocus>
    <div class="err">${esc(fehler)}</div><button>Anmelden</button></form>${unten}`;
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
  fb = { auth, fs, authObj: auth.getAuth(app), db: fs.getFirestore(app), unsub: null };
  $('#stand').textContent = standText;
  auth.onAuthStateChanged(fb.authObj, user => {
    fb.unsub?.(); fb.unsub = null;
    if (!user) return showLogin();
    if (MODE === 'admin' && user.email !== ADMIN_EMAIL) { auth.signOut(fb.authObj); return showLogin('Kein Admin-Zugang.'); }
    $('#login').hidden = true; $('#app').hidden = false;
    $('#stand').innerHTML = `${esc(standText)}<button id="logout">Abmelden</button>`;
    $('#logout').addEventListener('click', () => auth.signOut(fb.authObj));
    fb.unsub = fs.onSnapshot(fs.collection(fb.db, 'einteilung'), snap => {
      KG = {}; snap.forEach(d => { KG[d.id] = d.data().kg; });
      // Beim Bearbeiten nicht unter den Fingern neu zeichnen
      if (MODE === 'admin' && document.activeElement?.tagName === 'SELECT') return;
      update();
    }, err => { console.error(err); $('#list').innerHTML = `<div class="empty">Einteilung konnte nicht geladen werden (${esc(err.code || err.message)}).</div>`; });
    update();
  });
}

// ---------- Start ----------
try {
  const standText = await loadSpiele();
  if (firebaseConfig) {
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
