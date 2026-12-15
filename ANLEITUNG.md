# Zeiterfassung auf Hostinger einrichten

Die App besteht aus der Web-Oberfläche (HTML/JS/CSS) und einer kleinen PHP-Schnittstelle (`api/`),
die die Daten jeder Person in einer MySQL-Datenbank speichert. Beides läuft auf normalem
Hostinger-Webhosting (Premium/Business).

> **Vorher: alte Daten sichern!** Wenn du die Zeiterfassung bisher schon verwendet hast, öffne die
> **alte** Version, klicke auf den Speicherort-Knopf → **„JSON exportieren“** und hebe die Datei auf.
> Die Daten lagen bisher nur im Browser bzw. in Google Drive und werden nicht automatisch übernommen.

## 1. Datenbank anlegen

1. hPanel → **Websites** → bei deiner Domain **Dashboard** → links **Datenbanken → Verwaltung**.
2. Neue MySQL-Datenbank anlegen: Datenbankname (z. B. `zeiterfassung`), Benutzername und ein
   **starkes Passwort** vergeben. Hostinger setzt ein Präfix davor (z. B. `u123456789_zeiterfassung`).
3. Notiere dir **Datenbankname, Benutzername und Passwort** jeweils *mit* Präfix.

## 2. Tabellen anlegen

1. In der Datenbank-Liste bei deiner neuen Datenbank auf **phpMyAdmin öffnen** klicken.
2. Links die Datenbank auswählen → Reiter **Importieren** → Datei
   [`db/schema.sql`](db/schema.sql) auswählen (auf GitHub öffnen → „Download raw file“) → **Importieren**.
   Alternativ: Reiter **SQL**, den Inhalt von `schema.sql` einfügen und **OK** klicken.
3. Danach gibt es vier Tabellen: `users`, `user_data`, `auth_tokens`, `login_attempts`.

## 3. Code per Git bereitstellen

1. hPanel → Website-**Dashboard** → **Erweitert → Git**.
2. Repository: `https://github.com/marissamichelitsch-73/zeiterfassung.git`, Branch: `main`,
   Verzeichnis: leer lassen (= `public_html`). **Erstellen**, dann **Bereitstellen**.
   - Das Zielverzeichnis muss leer sein. Liegt dort noch die Hostinger-Standardseite
     (`default.php` o. ä.), diese vorher im **Dateimanager** löschen.
   - Soll die Zeiterfassung in einem Unterordner laufen (z. B. `deinedomain.at/zeit`), als
     Verzeichnis `zeit` eintragen.
3. Optional **Automatische Bereitstellung** aktivieren: Hostinger zeigt eine Webhook-URL an, die du auf
   GitHub unter *Settings → Webhooks* einträgst. Dann wird jede Änderung auf `main` automatisch übernommen.
   Ohne Webhook nach jeder Änderung in hPanel auf **Bereitstellen** klicken.

## 4. Zugangsdaten eintragen (`zeiterfassung-config.php`)

Die Zugangsdaten liegen **neben** `public_html`, nicht darin. Grund: Die automatische
Git-Bereitstellung ersetzt bei jedem Push den ganzen Inhalt von `public_html` – eine Datei dort
würde jedes Mal gelöscht. Außerhalb von `public_html` ist sie außerdem im Web nie abrufbar.

1. hPanel → **Dateimanager** → in den Ordner `domains/<deine-domain>/` (eine Ebene **über** `public_html`).
2. Neue Datei **`zeiterfassung-config.php`** anlegen und den Inhalt von
   [`api/config.sample.php`](api/config.sample.php) hineinkopieren.
3. Ausfüllen:
   - `db_name`, `db_user`, `db_pass`: die Werte aus Schritt 1 (mit Präfix). `db_host` bleibt `localhost`.
   - `invite_code`: ein Code, den du an die Personen weitergibst, die sich registrieren dürfen
     (z. B. `Sommer-2027-xyz`). Wenn alle registriert sind, kannst du ihn wieder auf `''` setzen.
4. Speichern. Die Datei ist **nicht** im Git-Repository und darf dort auch nie landen.

(Ohne automatische Bereitstellung funktioniert alternativ auch `public_html/api/config.php`.)

## 5. SSL und PHP-Version

- **Sicherheit → SSL**: kostenloses Zertifikat für die Domain aktivieren (die App leitet automatisch
  auf `https://` um – ohne Zertifikat geht das nicht).
- **Erweitert → PHP-Konfiguration**: PHP **8.1 oder neuer** wählen.

## 6. Testen

1. `https://deinedomain.at/api/index.php?action=me` öffnen. Erwartet:
   `{"error":"Nicht angemeldet"}` – dann funktionieren PHP und Datenbank.
   - `api/config.php fehlt` → Schritt 4.
   - `Datenbank nicht erreichbar` → Name/Benutzer/Passwort in `config.php` prüfen.
2. `https://deinedomain.at/` öffnen → **Registrieren** → Name, E-Mail, Passwort, Einladungscode.
3. Alte Daten übernehmen: oben auf **👤 Name** → **JSON importieren** → exportierte Datei wählen →
   **Speichern**.

## Gut zu wissen

- **Mehrere Geräte:** Einfach auf jedem Gerät anmelden. Wird auf zwei Geräten gleichzeitig geändert,
  fragt die App beim Speichern, welche Version gelten soll.
- **Offline:** Ohne Internet kann weitergearbeitet werden; Änderungen werden lokal gespeichert
  (Symbol ⟳ beim Namen) und beim nächsten Speichern mit Verbindung hochgeladen.
- **Abmelden** löscht die lokale Kopie auf dem Gerät – wichtig auf gemeinsam genutzten Computern.
- **Passwort vergessen:** Es gibt (noch) keine E-Mail-Funktion. Als Betreuerin kannst du in phpMyAdmin
  die Zeile der Person in `users` löschen (dann sind auch ihre Daten weg) oder ihr ein neues Passwort
  setzen: in PHP `password_hash('neuesPasswort', PASSWORD_DEFAULT)` erzeugen und in `password_hash` eintragen.
- **Sicherung:** Hostinger erstellt automatische Backups (hPanel → **Dateien → Backups**, dort auch
  Datenbank-Backups). Zusätzlich kann jede Person ihre Daten als JSON exportieren.
- **GitHub Pages:** Falls die alte Version bisher über GitHub Pages lief, dort danach abschalten
  (*Settings → Pages*), denn ohne PHP-Server funktioniert die neue Version dort nicht.
