<?php
// Vorlage für die Zugangsdaten (siehe ANLEITUNG.md, Schritt 4): als „zeiterfassung-config.php“
// NEBEN public_html speichern (dort löscht die Git-Bereitstellung sie nicht) und ausfüllen.
// Enthält das Datenbank-Passwort – darf NIE ins Git-Repository hochgeladen werden.
return [
  // Bei Hostinger-Webhosting läuft die Datenbank auf demselben Server: 'localhost'
  'db_host' => 'localhost',
  'db_name' => 'u000000000_zeiterfassung',
  'db_user' => 'u000000000_ze',
  'db_pass' => 'HIER-DAS-DATENBANK-PASSWORT',

  // Wer sich ein Konto anlegen will, muss diesen Code eingeben. Nur an Kolleg*innen weitergeben.
  // Leer lassen ('') = Registrierung gesperrt (bestehende Konten funktionieren weiter).
  'invite_code' => '',
];
