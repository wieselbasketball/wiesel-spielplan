// Firebase-Konfiguration des Portals.
// firebaseConfig: aus der Firebase-Konsole (Projekteinstellungen → Allgemein → Meine Apps → Web-App).
// Solange sie null ist, läuft das Portal ohne Login und ohne Kampfgericht-Einteilung.
export const firebaseConfig = null;

// Zwei Firebase-Benutzer (Authentication → Users):
// PORTAL_EMAIL darf lesen (Hauptseite), ADMIN_EMAIL darf zusätzlich eintragen (admin.html).
export const PORTAL_EMAIL = 'portal@weddinger-wiesel.de';
export const ADMIN_EMAIL = 'admin@weddinger-wiesel.de';
