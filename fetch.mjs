// Holt alle Spiele der Weddinger Wiesel von basketball-bund.net
// und schreibt sie als JSON nach docs/data/ (ausgeliefert über GitHub Pages).
// Läuft in GitHub Actions (Node 20+, natives fetch). Keine Abhängigkeiten.
//
// Ablauf:
// 1) /club/id/{clubId}/actualmatches  -> aktuelles Fenster (~2 Monate), daraus Team-IDs ermitteln
// 2) /team/id/{teamId}/matches        -> komplette Saison je Team
// 3) /match/id/{matchId}/matchInfo    -> Halle je Spiel (gecacht)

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

// 1) Team-IDs: aus config, aus früheren Läufen und aus dem aktuellen Vereinsfenster
const known = await readJson(`${OUT}/teams-cache.json`, {});
for (const id of cfg.extraTeamIds ?? []) known[id] ??= {};
const club = await get(`/club/id/${CLUB}/actualmatches?justHome=false&rangeDays=365`);
for (const m of club.matches ?? []) {
  for (const t of [m.homeTeam, m.guestTeam]) if (isOurs(t)) known[t.teamPermanentId] ??= {};
}

// 2) Komplette Saison je Team
const byId = new Map();
const fehler = [];
for (const teamId of Object.keys(known)) {
  try {
    const d = await get(`/team/id/${teamId}/matches`);
    const t = d.team ?? {};
    known[teamId] = { name: t.teamName, ak: t.teamAkj, geschlecht: t.teamGender, nummer: t.teamNumber };
    for (const m of d.matches ?? []) byId.set(m.matchId, { m, teamId: Number(teamId) });
  } catch (e) {
    fehler.push(`Team ${teamId}: ${e.message}`);
  }
  await sleep(250);
}
// Spiele aus dem Vereinsfenster ergänzen, falls ein Team-Abruf fehlschlug
for (const m of club.matches ?? []) {
  if (byId.has(m.matchId)) continue;
  const unser = isOurs(m.homeTeam) ? m.homeTeam : m.guestTeam;
  byId.set(m.matchId, { m, teamId: unser?.teamPermanentId ?? null });
}

// 3) Hallen: kommende Spiele bei jedem Lauf neu abfragen (Hallen werden oft erst später
//    angesetzt oder geändert), vergangene Spiele nur, wenn noch nichts im Cache steht
const venues = await readJson(`${OUT}/venues-cache.json`, {});
const gestern = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
for (const [id, { m }] of byId) {
  if (venues[id] && m.kickoffDate < gestern) continue;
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
  const team = known[teamId] ?? {};
  return {
    id,
    datum: m.kickoffDate,
    zeit: m.kickoffTime,
    teamId,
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
