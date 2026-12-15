<?php
// Vorlage: als „config.php“ im selben Ordner speichern und ausfüllen (siehe ANLEITUNG.md).
// config.php enthält das Datenbank-Passwort und darf NIE ins Git-Repository hochgeladen werden
// (ist in .gitignore eingetragen).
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
