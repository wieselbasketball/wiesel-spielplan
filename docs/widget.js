/*! Wiesel Spielplan-Widget – zeigt Spiele aus dem Spielplan-Portal auf der Vereins-Website.
 *
 * Einbinden (einmal pro Seite):
 *   <script src="https://spielplan.wieselplus.de/widget.js" defer></script>
 *
 * Platzhalter:
 *   <div data-wiesel-spielplan="damen-1"></div>   → Spiele eines Teams (Slug aus dem Control Panel)
 *   <div data-wiesel-spielplan="heim"></div>      → Heimspiele des nächsten Spielwochenendes, nach Hallen
 *
 * Teamseiten mit den alten DBB-Platzhaltern (.ww-bbv-widget) werden automatisch übernommen;
 * dafür das Skript im <head> laden (vor dem DBB-Lader).
 *
 * Optional: data-anzahl="5" (Team: so viele kommende Spiele zeigen, Rest aufklappbar)
 *           data-letzte="8" (Startseite, Standard 8, "0" = aus: Umschalter „Letzte Spiele“ mit den letzten 8 Spielen aller Teams samt Ergebnis)
 * Daten: data/spiele.json (täglicher Abruf) + selbst eingetragene Spiele aus dem Portal. Kein Kampfgericht, keine Namen.
 */
(function () {
  'use strict';
  var BASIS = 'https://spielplan.wieselplus.de/';
  var MANUELL_URL = 'https://firestore.googleapis.com/v1/projects/wiesel-spielplan/databases/(default)/documents/spiele?pageSize=300';
  var TAGE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

  var CSS = '' +
    '.wsp{font-family:Barlow,system-ui,sans-serif;color:#111;font-size:15px;line-height:1.35}' +
    '.wsp *{box-sizing:border-box}.wsp [hidden]{display:none!important}' +
    '.wsp-h{font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:700;text-transform:uppercase;letter-spacing:.5px;font-size:20px;margin:0 0 10px}' +
    '.wsp-hall{font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:700;text-transform:uppercase;letter-spacing:.5px;font-size:15px;color:#666;margin:14px 0 6px}' +
    '.wsp-hall a{color:inherit}' +
    '.wsp-row{display:grid;grid-template-columns:92px 1fr auto;gap:2px 12px;align-items:center;background:#fff;border:1px solid #e5e5e5;border-left:4px solid #C8102E;border-radius:8px;padding:9px 12px;margin-bottom:6px}' +
    '.wsp-row.aus{border-left-color:#bbb}' +
    '.wsp-row.abg{opacity:.55}.wsp-row.abg .wsp-match{text-decoration:line-through}' +
    '.wsp-date{font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:700;font-size:16px;line-height:1.1}' +
    '.wsp-date small{display:block;font-family:Barlow,sans-serif;font-weight:500;font-size:13px;color:#666}' +
    '.wsp-match{font-weight:600}' +
    '.wsp-meta{grid-column:2/4;font-size:13px;color:#666}' +
    '.wsp-meta a{color:#666}' +
    '.wsp-tag{display:inline-block;font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:700;font-size:13px;letter-spacing:.3px;padding:1px 7px;border-radius:4px;background:#C8102E;color:#fff;margin-right:6px}' +
    '.wsp-row.aus .wsp-tag{background:#111}' +
    '.wsp-res{font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:700;font-size:18px;white-space:nowrap}' +
    '.wsp-res.s{color:#16a34a}.wsp-res.n{color:#C8102E}' +
    '.wsp-more{display:inline-block;margin:6px 0 0;font:inherit;font-size:14px;font-weight:600;background:none;border:0;color:#C8102E;cursor:pointer;padding:4px 0;text-decoration:underline}' +
    '.wsp-foot{margin-top:8px;font-size:13px}.wsp-foot a{color:#C8102E;font-weight:600}' +
    '.wsp-tabs{display:inline-flex;border:1px solid #e5e5e5;border-radius:8px;overflow:hidden;margin:0 0 12px}' +
    '.wsp-tabs button{font:inherit;font-size:14px;font-weight:600;padding:7px 14px;border:0;background:#fff;color:#111;cursor:pointer}' +
    '.wsp-tabs button[aria-pressed=true]{background:#111;color:#fff}' +
    '.wsp-empty{color:#666;font-size:14px;padding:6px 0}' +
    'details.wsp-tab{margin-top:10px}details.wsp-tab>summary{cursor:pointer;font-family:"Barlow Condensed",Barlow,sans-serif;font-weight:700;text-transform:uppercase;letter-spacing:.5px;font-size:16px;color:#C8102E;padding:6px 0}' +
    '@media(max-width:520px){.wsp-row{grid-template-columns:78px 1fr auto;padding:8px 10px}}';

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function heute() { return new Date().toLocaleDateString('sv-SE'); }
  function dt(d) { return new Date(d + 'T12:00:00'); }
  function tag(d) { var x = dt(d); return TAGE[x.getDay()] + ', ' + x.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }); }
  function tagLang(d) { var x = dt(d); return TAGE[x.getDay()] + ', ' + x.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }); }
  function offen(h) { return !h || /^n\.?\s*n\.?$/i.test(h) || /terminabsprache/i.test(h); }
  function zeit(s) { return !s.zeit || s.zeit === '23:59' ? 'Zeit offen' : s.zeit + ' Uhr'; }
  function karte(s) { return s.adresse && !offen(s.halle) ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(s.halle + ', ' + s.adresse) : null; }
  function halleHtml(s) {
    if (offen(s.halle)) return 'Halle noch offen';
    var m = karte(s);
    return m ? '<a href="' + m + '" target="_blank" rel="noopener">' + esc(s.halle) + '</a>' : esc(s.halle);
  }
  // Ergebnis aus Sicht der Wiesel; „0:0“ = keine Ergebnisse (z. B. Mini-Ligen)
  function ergebnis(s) {
    var m = /^(\d+)\s*:\s*(\d+)$/.exec(s.ergebnis || '');
    if (!m || (m[1] === '0' && m[2] === '0')) return '';
    var a = +m[1], b = +m[2], wir = s.heimspiel ? a : b, die = s.heimspiel ? b : a;
    return '<span class="wsp-res ' + (wir > die ? 's' : wir < die ? 'n' : '') + '">' + esc(m[1] + ':' + m[2]) + '</span>';
  }
  function row(s, mitTeam) {
    var cls = 'wsp-row' + (s.heimspiel ? '' : ' aus') + (s.abgesagt || s.verzicht ? ' abg' : '');
    var rechts = ergebnis(s); // auch am Spieltag, sobald das Ergebnis da ist
    return '<div class="' + cls + '">' +
      '<div class="wsp-date">' + tag(s.datum) + '<small>' + esc(zeit(s)) + '</small></div>' +
      '<div class="wsp-match">' + (mitTeam ? '<span class="wsp-tag">' + esc(s.cpName || s.team) + '</span>' : '<span class="wsp-tag">' + (s.heimspiel ? 'Heim' : 'Auswärts') + '</span>') +
        esc(s.heim) + ' – ' + esc(s.gast) + (s.abgesagt ? ' (abgesagt)' : s.verzicht ? ' (Verzicht)' : '') + '</div>' +
      '<div>' + rechts + '</div>' +
      '<div class="wsp-meta">' + (mitTeam ? '' : halleHtml(s) + (s.liga ? ' · ' : '')) + esc(s.liga) + '</div>' +
    '</div>';
  }
  function sortiere(a, b) { return a.datum.localeCompare(b.datum) || String(a.zeit).localeCompare(String(b.zeit)); }

  // ---------- Daten (einmal pro Seite laden) ----------
  var daten = null;
  function lade() {
    if (daten) return daten;
    var json = fetch(BASIS + 'data/spiele.json?t=' + Math.floor(Date.now() / 3e5)).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
    var man = fetch(MANUELL_URL).then(function (r) { return r.ok ? r.json() : { documents: [] }; }).catch(function () { return { documents: [] }; });
    daten = Promise.all([json, man]).then(function (x) {
      var spiele = x[0].spiele.slice(), slugVon = {};
      spiele.forEach(function (s) { if (s.cpName && s.slug) slugVon[s.cpName] = s.slug; });
      (x[1].documents || []).forEach(function (d) {
        var f = d.fields || {}, v = function (k) { var o = f[k]; return o ? (o.stringValue != null ? o.stringValue : o.booleanValue) : ''; };
        var team = v('team');
        spiele.push({ id: 'm_' + d.name.split('/').pop(), datum: v('datum'), zeit: v('zeit'), slug: slugVon[team] || '', cpName: team,
          heim: v('heim'), gast: v('gast'), heimspiel: !!v('heimspiel'), halle: v('halle'), adresse: v('adresse'), liga: v('liga'), manuell: true });
      });
      return spiele.filter(function (s) { return s.datum; });
    });
    return daten;
  }

  // ---------- Team ----------
  function team(el, slug, spiele) {
    var h = heute(), alle = spiele.filter(function (s) { return s.slug === slug; }).sort(sortiere);
    var kommend = alle.filter(function (s) { return s.datum >= h; }), vorbei = alle.filter(function (s) { return s.datum < h; }).reverse(); // Spiele von heute bleiben oben (mit Ergebnis, sobald da)
    var n = parseInt(el.getAttribute('data-anzahl'), 10) || 0;
    if (!alle.length) { el.innerHTML = '<div class="wsp"><div class="wsp-empty">Aktuell keine Spiele im Spielplan.</div></div>'; return; }
    var html = '<div class="wsp">';
    html += kommend.length ? kommend.map(function (s, i) { return n && i >= n ? row(s).replace('class="wsp-row', 'hidden class="wsp-mehr-k wsp-row') : row(s); }).join('')
      : '<div class="wsp-empty">Keine weiteren Spiele in dieser Saison.</div>';
    if (n && kommend.length > n) html += '<button type="button" class="wsp-more" data-k>Alle ' + kommend.length + ' kommenden Spiele zeigen</button>';
    if (vorbei.length) html += '<div><button type="button" class="wsp-more" data-v>Vergangene Spiele (' + vorbei.length + ')</button><div hidden data-vl>' + vorbei.map(function (s) { return row(s); }).join('') + '</div></div>';
    html += '<div class="wsp-foot"><a href="' + BASIS + '" target="_blank" rel="noopener">Ganzer Vereinsspielplan ↗</a></div></div>';
    el.innerHTML = html;
    var k = el.querySelector('[data-k]'); if (k) k.addEventListener('click', function () { el.querySelectorAll('.wsp-mehr-k').forEach(function (r) { r.hidden = false; }); k.remove(); });
    var v = el.querySelector('[data-v]'); if (v) v.addEventListener('click', function () { var l = el.querySelector('[data-vl]'); l.hidden = !l.hidden; });
  }

  // ---------- Startseite: Heimspiele des nächsten Spielwochenendes ----------
  function heimHtml(spiele) {
    var h = heute(), heimspiele = spiele.filter(function (s) { return s.heimspiel && !s.abgesagt && !s.verzicht && s.datum >= h; }).sort(sortiere);
    if (!heimspiele.length) return '<div class="wsp-empty">Aktuell keine Heimspiele angesetzt.</div>';
    // Woche (Mo–So) des nächsten Heimspiels
    var w0 = dt(heimspiele[0].datum); w0.setDate(w0.getDate() - ((w0.getDay() + 6) % 7));
    var w1 = new Date(w0); w1.setDate(w1.getDate() + 6);
    var von = w0.toLocaleDateString('sv-SE'), bis = w1.toLocaleDateString('sv-SE');
    var woche = heimspiele.filter(function (s) { return s.datum >= von && s.datum <= bis; });
    var tage = woche.map(function (s) { return s.datum; }).filter(function (d, i, a) { return a.indexOf(d) === i; });
    var titel = tage.length === 1 ? tagLang(tage[0]) : tag(tage[0]) + ' – ' + tag(tage[tage.length - 1]);
    var hallen = {};
    woche.forEach(function (s) { var k = offen(s.halle) ? '~' : s.halle; (hallen[k] = hallen[k] || []).push(s); });
    var html = '<div class="wsp-h">Heimspiele ' + esc(titel) + '</div>';
    Object.keys(hallen).sort().forEach(function (k) {
      html += '<div class="wsp-hall">' + halleHtml(hallen[k][0]) + '</div>' + hallen[k].map(function (s) { return row(s, true); }).join('');
    });
    return html;
  }
  // Letzte Spiele aller Teams (Heim + Auswärts), neueste zuerst, mit Ergebnis
  function letzteHtml(spiele, n) {
    var h = heute(), vorbei = spiele.filter(function (s) { return (s.datum < h || (s.datum === h && ergebnis(s))) && !s.abgesagt && !s.manuell; }).sort(sortiere).reverse().slice(0, n);
    if (!vorbei.length) return '<div class="wsp-empty">Noch keine Spiele in dieser Saison.</div>';
    return '<div class="wsp-h">Letzte Spiele</div>' + vorbei.map(function (s) { return row(s, true); }).join('');
  }
  function heim(el, spiele) {
    var l = el.getAttribute('data-letzte'), n = l == null ? 8 : (parseInt(l, 10) || 0), ansicht = 'next'; // Standard 8, data-letzte="0" = aus
    var fuss = '<div class="wsp-foot"><a href="' + BASIS + '" target="_blank" rel="noopener">Alle Spiele im Spielplan ↗</a></div>';
    function zeichne() {
      var tabs = n ? '<div class="wsp-tabs" role="group">' + [['next', 'Nächste Heimspiele'], ['last', 'Letzte Spiele']].map(function (t) {
        return '<button type="button" data-t="' + t[0] + '" aria-pressed="' + (ansicht === t[0]) + '">' + t[1] + '</button>'; }).join('') + '</div>' : '';
      el.innerHTML = '<div class="wsp">' + tabs + (ansicht === 'last' ? letzteHtml(spiele, n) : heimHtml(spiele)) + fuss + '</div>';
      el.querySelectorAll('[data-t]').forEach(function (b) { b.addEventListener('click', function () { ansicht = b.getAttribute('data-t'); zeichne(); }); });
    }
    zeichne();
  }

  // Teamseiten der Website: bisherige DBB-Platzhalter übernehmen.
  // Spielplan (.ww-bbv-widget[data-bbv-type="mannschaft"], id="bbv-sp-<slug>") → dieses Widget;
  // Tabelle (data-bbv-type="liga") bleibt als DBB-Widget, aber eingeklappt.
  function bbvUebernehmen() {
    document.querySelectorAll('.ww-bbv-widget[data-bbv-type="mannschaft"]:not([data-wiesel-spielplan])').forEach(function (el) {
      el.setAttribute('data-bbv-init', '1'); // DBB-Lader überspringt das Element
      el.setAttribute('data-wiesel-spielplan', el.id.replace(/^bbv-sp-/, ''));
      if (!el.getAttribute('data-anzahl')) el.setAttribute('data-anzahl', '5');
    });
    document.querySelectorAll('.ww-bbv-widget[data-bbv-type="liga"]').forEach(function (el) {
      if (el.closest('details.wsp-tab')) return;
      var d = document.createElement('details'); d.className = 'wsp-tab';
      d.innerHTML = '<summary>Tabelle anzeigen</summary>';
      el.parentNode.insertBefore(d, el); d.appendChild(el);
    });
  }

  function start() {
    bbvUebernehmen();
    var els = document.querySelectorAll('[data-wiesel-spielplan]');
    if (!document.getElementById('wsp-css')) { var st = document.createElement('style'); st.id = 'wsp-css'; st.textContent = CSS; document.head.appendChild(st); }
    if (!els.length) return;
    lade().then(function (spiele) {
      els.forEach(function (el) {
        var art = (el.getAttribute('data-wiesel-spielplan') || '').trim();
        if (art === 'heim') heim(el, spiele); else team(el, art, spiele);
      });
    }).catch(function (e) {
      console.warn('Wiesel-Spielplan nicht geladen:', e);
      els.forEach(function (el) { el.innerHTML = '<div class="wsp"><div class="wsp-empty">Spielplan gerade nicht erreichbar. <a href="' + BASIS + '" target="_blank" rel="noopener">Zum Spielplan ↗</a></div></div>'; });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
