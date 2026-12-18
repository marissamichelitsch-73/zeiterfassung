// Verbindung zu Supabase (siehe ANLEITUNG.md, Schritt 3).
// Beide Werte sind ÖFFENTLICH und dürfen im Git-Repository stehen: Den Schutz der Daten übernimmt
// die Datenbank (Row Level Security – jede Person sieht nur ihre eigenen Daten).
// NIEMALS hier eintragen: den „service_role“- bzw. „secret“-Schlüssel!
window.ZE_CONFIG = {
  supabaseUrl: "https://iatfdudesvtavqcsrgot.supabase.co",
  supabaseKey: "sb_publishable_RHih6BPFzSUmw70phsTIjQ_ENLsUaWS", // „publishable“-Schlüssel
};
