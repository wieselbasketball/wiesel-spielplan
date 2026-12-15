// Firebase-Konfiguration des Portals.
// firebaseConfig: aus der Firebase-Konsole (Projekteinstellungen → Allgemein → Meine Apps → Web-App).
// Der apiKey ist kein Geheimnis; geschützt wird über Login + Firestore-Regeln (firestore.rules).
export const firebaseConfig = {
  apiKey: "AIzaSyC6p1J8JneGPiHl6gwydS822K2OMb0i8-s",
  authDomain: "wiesel-spielplan.firebaseapp.com",
  projectId: "wiesel-spielplan",
  storageBucket: "wiesel-spielplan.firebasestorage.app",
  messagingSenderId: "416619053200",
  appId: "1:416619053200:web:3c875a71aa2a3763221815"
};

// Zwei Firebase-Benutzer (Authentication → Users):
// PORTAL_EMAIL darf lesen (Coach-Seite), ADMIN_EMAIL darf zusätzlich eintragen (admin.html).
// An diese Adressen gehen auch die Mails zum Zurücksetzen des Passworts.
export const PORTAL_EMAIL = 'basketball@weddinger-wiesel.de';
export const ADMIN_EMAIL = 'spielbetrieb@weddinger-wiesel.de';
// Außerdem gibt es spielplan@weddinger-wiesel.de: reines Lese-Konto für WieselPlus
// (Kampfgericht-Dienste, Secret KG_PASSWORT im Repo wieselplus) – nicht für die Portal-Anmeldung.
