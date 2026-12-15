# Zeiterfassung

Standardisiertes Zeiterfassungstool zum Aufzeichnen der eigenen Arbeitszeiten ;)

- Wochenansicht mit Soll/Ist, Überstunden-Saldo und Korrekturen
- Gesetzliche Feiertage in Österreich, Urlaubstage
- Druckansicht für Woche und Monat (auch als PDF)
- Benutzerkonten: jede Person sieht nur ihre eigenen Zeiten
- Daten in einer MySQL-Datenbank, funktioniert auch offline (Synchronisierung beim nächsten Speichern)
- Als App auf Handy/PC installierbar (PWA)

## Aufbau

| Datei | Zweck |
|---|---|
| `index.html`, `app.js`, `style.css` | Oberfläche |
| `storage.js` | Laden/Speichern über die Server-API, lokale Kopie für offline |
| `api/index.php`, `api/lib.php` | PHP-Schnittstelle: Anmeldung, Daten lesen/schreiben |
| `api/config.sample.php` | Vorlage für die Zugangsdaten (`api/config.php`, nicht im Repository) |
| `db/schema.sql` | Datenbank-Tabellen |
| `sw.js`, `manifest.json` | Offline-Betrieb und Installation als App |

Einrichtung auf Hostinger: siehe [ANLEITUNG.md](ANLEITUNG.md).
