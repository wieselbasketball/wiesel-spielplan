// Holt alle Spiele der Weddinger Wiesel von basketball-bund.net
// und schreibt sie als JSON nach docs/data/ (ausgeliefert über GitHub Pages).
// Läuft in GitHub Actions (Node 20+, natives fetch). Keine Abhängigkeiten.
//
// Ablauf:
// 1) Team-API der Website (Control Panel) -> aktive Teams mit DBB-Team-ID
// 2) /team/id/{teamId}/matches        -> komplette Saison je aktivem Team
//    /club/id/{clubId}/actualmatches  -> aktuelles Fenster, nur als Ersatz bei Fehlern
// 3) /match/id/{matchId}/matchInfo    -> Halle je Spiel (gecacht)
//
// Welche Teams abgerufen werden, steuert allein das Control Panel: nur Teams mit
// Haken „aktiv“ und eingetragener BBV Team-ID.

import { readFile, writeFile, mkdir } from 'node:fs/promises';

const BASE = 'https://www.basketball-bund.net/rest';
const OUT = 'docs/data';
const cfg = JSON.parse(await readFile('config.json', 'utf8'));
const CLUB = String(cfg.clubId);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(path) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(BASE + path, { headers: { Accept: 'application/json', 'User-Agent': 'wiesel-spielplan (Weddinger Wiesel e.V.)' } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (String(j.status) !== '0') throw new Error(`API status ${j.status}: ${j.message ?? ''}`);
      return j.data;
    } catch (e) {
      if (attempt === 3) throw new Error(`${path}: ${e.message}`);
      await sleep(1500 * attempt);
    }
  }
}
async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
}
const isOurs = t => String(t?.clubId ?? '') === CLUB;

await mkdir(OUT, { recursive: true });

// Ergebnis-Modus (häufige Läufe an Spieltagen): nur weitermachen, wenn ein Spiel von heute/gestern
// vorbei ist (Anwurf + 90 min) und noch kein Ergebnis hat. Sonst sofort beenden – kostet dann nur Sekunden.
const NUR_ERGEBNISSE = process.env.NUR_ERGEBNISSE === '1';
if (NUR_ERGEBNISSE) {
  const jetzt = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Berlin' }));
  const tag = d => d.toLocaleDateString('sv-SE');
  const heute = tag(jetzt), gestern = tag(new Date(jetzt.getTime() - 864e5));
  const vorhanden = (await readJson(`${OUT}/spiele.json`, { spiele: [] })).spiele;
  const offen = vorhanden.filter(s => (s.datum === heute || s.datum === gestern) && !s.abgesagt && !s.verzicht && s.zeit
    // „0:0“ = noch nicht eingetragen (Minis bleiben immer 0:0 – darum nur am selben Tag nachfragen)
    && (!s.ergebnis || (s.ergebnis === '0:0' && s.datum === heute))
    && new Date(`${s.datum}T${s.zeit}:00`).getTime() + 90 * 6e4 <= jetzt.getTime());
  if (!offen.length) { console.log('Ergebnis-Modus: kein beendetes Spiel ohne Ergebnis – nichts zu tun.'); process.exit(0); }
  console.log(`Ergebnis-Modus: ${offen.length} beendete Spiele ohne Ergebnis – rufe ab.`);
}

// 1) Aktive Teams aus dem Control Panel (Website-API)
const cache = await readJson(`${OUT}/teams-cache.json`, {});
const known = {};
const inaktiv = new Set(); // im CP bewusst inaktiv gesetzte Teams: deren Spiele nicht über das Vereinsfenster nachladen
try {
  const r = await fetch(cfg.teamsApi, { headers: { Accept: 'application/json', 'User-Agent': 'wiesel-spielplan (Weddinger Wiesel e.V.)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const d = await r.json();
  if (!Array.isArray(d.teams)) throw new Error('Antwort ohne teams');
  const ohneId = [];
  for (const t of d.teams) {
    const id = String(t.dbb?.teamPermanentId ?? '').trim();
    if (!t.aktiv) { if (id) inaktiv.add(id); continue; }
    if (!/^\d+$/.test(id)) { ohneId.push(t.name); continue; }
    known[id] = { ...(cache[id] ?? {}), slug: t.slug, cpName: t.name };
  }
  console.log(`Control Panel: ${Object.keys(known).length} aktive Teams mit DBB-ID.`);
  if (ohneId.length) console.log(`Aktiv, aber ohne DBB-ID (werden nicht abgerufen): ${ohneId.join(', ')}`);
} catch (e) {
  // Website nicht erreichbar: mit den aktiven Teams des letzten erfolgreichen Laufs weitermachen
  console.warn(`Team-API nicht erreichbar (${e.message}) – nutze Teams aus dem letzten Lauf.`);
  for (const [id, t] of Object.entries(cache)) {
    if (!t.slug) continue; // nur Teams, die schon einmal aus dem CP kamen
    known[id] = t;
  }
}
if (Object.keys(known).length === 0) {
  console.error('Keine aktiven Teams gefunden – Abbruch, damit nichts überschrieben wird.');
  process.exit(1);
}
const isActive = t => isOurs(t) && Boolean(known[t.teamPermanentId]);
const club = await get(`/club/id/${CLUB}/actualmatches?justHome=false&rangeDays=365`).catch(e => {
  console.warn(`Vereinsfenster: ${e.message}`);
  return { matches: [] };
});

// 2) Komplette Saison je Team
const byId = new Map();
const fehler = [];
for (const teamId of Object.keys(known)) {
  try {
    const d = await get(`/team/id/${teamId}/matches`);
    const t = d.team ?? {};
    known[teamId] = { ...known[teamId], name: t.teamName, ak: t.teamAkj, geschlecht: t.teamGender, nummer: t.teamNumber };
    for (const m of d.matches ?? []) byId.set(m.matchId, { m, teamId: Number(teamId) });
  } catch (e) {
    fehler.push(`Team ${teamId}: ${e.message}`);
  }
  await sleep(250);
}
// Spiele aus dem Vereinsfenster ergänzen: falls ein Team-Abruf fehlschlug (aktive Teams) und
// von Wiesel-Teams, die nicht im CP stehen (z. B. eigene Pokal-Mannschaften wie „mU15“).
// Im CP inaktiv gesetzte Teams bleiben draußen.
const extra = {};
const nameAusLiga = (m, t) => {
  const g = /^\s*([mw])u\s*(\d+)/i.exec(m.ligaData?.liganame ?? '');
  if (g) return `${g[1].toLowerCase()}U${g[2]}`;
  const liga = m.ligaData?.liganame ?? '', name = t?.teamname ?? '';
  const sen = /^\s*(Damen|Herren)/i.exec(liga);
  if (sen) return sen[1][0].toUpperCase() + sen[1].slice(1).toLowerCase() + ' (Pokal)';
  const mini = /mini\s*u\s*(\d+)/i.exec(liga);
  if (mini) return `${/wbl\./i.test(name) ? 'w' : 'm'}U${mini[1]} Mini`;
  return name || 'Weddinger Wiesel';
};
for (const m of club.matches ?? []) {
  if (byId.has(m.matchId)) continue;
  const unser = isActive(m.homeTeam) ? m.homeTeam : isActive(m.guestTeam) ? m.guestTeam : null;
  if (unser) { byId.set(m.matchId, { m, teamId: unser.teamPermanentId }); continue; }
  const fremd = [m.homeTeam, m.guestTeam].find(t => isOurs(t) && !inaktiv.has(String(t.teamPermanentId)) && !known[t.teamPermanentId]);
  if (!fremd) continue;
  const id = String(fremd.teamPermanentId);
  extra[id] ??= { cpName: nameAusLiga(m, fremd), name: fremd.teamname, ak: m.ligaData?.akName ?? null, geschlecht: /^\s*w/i.test(m.ligaData?.liganame ?? '') ? 'w' : 'm' };
  byId.set(m.matchId, { m, teamId: Number(id) });
}
if (Object.keys(extra).length) console.log(`Ohne CP-Eintrag ergänzt: ${Object.values(extra).map(t => t.cpName).join(', ')}`);

// 3) Hallen: kommende Spiele bei jedem Lauf neu abfragen (Hallen werden oft erst später
//    angesetzt oder geändert), vergangene Spiele nur, wenn noch nichts im Cache steht
const venues = await readJson(`${OUT}/venues-cache.json`, {});
const gestern = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
for (const [id, { m }] of byId) {
  if (venues[id] && (m.kickoffDate < gestern || NUR_ERGEBNISSE)) continue; // im Ergebnis-Modus Hallen nicht neu abfragen
  try {
    const info = await get(`/match/id/${id}/matchInfo`);
    const sf = info?.matchInfo?.spielfeld ?? {};
    venues[id] = { halle: sf.bezeichnung ?? null, hallenId: sf.id ?? null, strasse: sf.strasse ?? null, plz: sf.plz ?? null, ort: sf.ort ?? null };
  } catch (e) {
    fehler.push(`Halle ${id}: ${e.message}`);
  }
  await sleep(250);
}

// 4) Normalisieren
const spiele = [...byId.entries()].map(([id, { m, teamId }]) => {
  const heimspiel = isOurs(m.homeTeam);
  const v = venues[id] ?? {};
  const team = known[teamId] ?? extra[teamId] ?? {};
  return {
    id,
    datum: m.kickoffDate,
    zeit: m.kickoffTime,
    teamId,
    slug: team.slug ?? null,
    cpName: team.cpName ?? null,
    team: team.name ?? (heimspiel ? m.homeTeam?.teamname : m.guestTeam?.teamname),
    ak: team.ak ?? m.ligaData?.akName ?? null,
    geschlecht: team.geschlecht ?? null,
    liga: m.ligaData?.liganame ?? null,
    ligaNr: m.ligaData?.liganr ?? null,
    spieltag: m.matchDay ?? null,
    spielNr: m.matchNo ?? null,
    heim: m.homeTeam?.teamname ?? null,
    gast: m.guestTeam?.teamname ?? null,
    heimspiel,
    ergebnis: m.result ?? null,
    abgesagt: Boolean(m.abgesagt),
    verzicht: Boolean(m.verzicht),
    halle: v.halle ?? null,
    hallenId: v.hallenId ?? null,
    adresse: [v.strasse, [v.plz, v.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null,
  };
}).sort((a, b) => `${a.datum} ${a.zeit} ${a.id}`.localeCompare(`${b.datum} ${b.zeit} ${b.id}`));

// Hallen zusammenlegen, die beim DBB unter mehreren Namen geführt werden (config.hallenAlias)
const alias = cfg.hallenAlias ?? {};
const adresseVon = {};
for (const s of spiele) if (s.halle && s.adresse && !alias[s.halle]) adresseVon[s.halle] ??= s.adresse;
for (const s of spiele) {
  const ziel = alias[s.halle];
  if (ziel) { s.halle = ziel; s.adresse = adresseVon[ziel] ?? s.adresse; }
}

await writeFile(`${OUT}/venues-cache.json`, JSON.stringify(venues));
await writeFile(`${OUT}/teams-cache.json`, JSON.stringify(known, null, 1));

// Nur schreiben, wenn sich an den Spielen etwas geändert hat (sonst kein Commit)
const alt = await readJson(`${OUT}/spiele.json`, null);
if (alt && JSON.stringify(alt.spiele) === JSON.stringify(spiele)) {
  console.log(`Keine Änderungen (${spiele.length} Spiele).`);
} else {
  await writeFile(`${OUT}/spiele.json`, JSON.stringify({ stand: new Date().toISOString(), clubId: Number(CLUB), teams: Object.keys(known).length, anzahl: spiele.length, spiele }, null, 1));
  console.log(`${spiele.length} Spiele aus ${Object.keys(known).length} Teams geschrieben.`);
}
if (fehler.length) {
  console.warn(`${fehler.length} Fehler:\n` + fehler.join('\n'));
  // Komplettausfall = roter Lauf, damit es in GitHub auffällt
  if (byId.size === 0) process.exit(1);
}
