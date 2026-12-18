# Zeiterfassung

Standardisiertes Zeiterfassungstool zum Aufzeichnen der eigenen Arbeitszeiten ;)

- Wochenansicht mit Soll/Ist, Überstunden-Saldo und Korrekturen
- Bis zu **zwei Zeitbuchungen pro Tag** (z. B. Vormittag und Nachmittag – die Zeit dazwischen zählt nicht)
- Gesetzliche Feiertage in Österreich, weitere Feiertage zum Anhaken, Urlaubstage
- Notfall-Modus ohne Server: JSON-Sicherung ohne Anmeldung öffnen und lokal weiterarbeiten
- Druckansicht für Woche und Monat (auch als PDF)
- Benutzerkonten: jede Person sieht nur ihre eigenen Zeiten
- Daten in **Supabase** (Postgres), funktioniert auch offline (Synchronisierung beim nächsten Speichern)
- **JSON-Sicherung** auf das eigene Gerät per Knopfdruck, Import einer Sicherung
- Als App auf Handy/PC installierbar (PWA)

## Aufbau

| Datei | Zweck |
|---|---|
| `index.html`, `app.js`, `style.css` | Oberfläche |
| `storage.js` | Anmeldung und Laden/Speichern über Supabase, lokale Kopie für offline |
| `config.js` | Supabase-Adresse und öffentlicher Schlüssel |
| `supabase/schema.sql` | Datenbank-Tabelle, Speicherfunktion und Einladungscode |
| `sw.js`, `manifest.json` | Offline-Betrieb und Installation als App |

Die Seite selbst ist rein statisch (läuft auf Hostinger, aber auch auf jedem anderen Webspace).
Einrichtung: siehe [ANLEITUNG.md](ANLEITUNG.md).
