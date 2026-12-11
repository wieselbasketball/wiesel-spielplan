# Wiesel Spielplan

Holt einmal täglich alle Spiele der Weddinger Wiesel e.V. (Verein 1588) von basketball-bund.net
und stellt sie als JSON bereit: `https://wieselbasketball.github.io/wiesel-spielplan/data/spiele.json`

- `fetch.mjs` – Abruf (Node 20, keine Abhängigkeiten)
- `config.json` – Vereins-ID, Adresse der Team-API, Hallen-Aliasse
- Welche Teams abgerufen werden, steuert das Control Panel der Website: nur Teams mit Haken „aktiv“ und BBV Team-ID (Team-API `wiesel/v1/teams?aktiv=1`)
- `.github/workflows/spielplan.yml` – Zeitplan (täglich früh morgens), manuell startbar unter „Actions“

Nur öffentliche Spielplandaten – keine personenbezogenen Daten in dieses Repo.
