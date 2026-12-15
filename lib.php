<?php
declare(strict_types=1);

const TOKEN_COOKIE = 'ze_token';
const TOKEN_DAYS = 60;                     // so lange bleibt man angemeldet (verlängert sich bei Nutzung)
const MAX_DATA_BYTES = 5 * 1024 * 1024;    // max. Größe der Daten pro Benutzer
const JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE;

/* ---------- Antworten ---------- */
function out(int $status, array $body): void {
  http_response_code($status);
  echo json_encode($body, JSON_FLAGS);
  exit;
}

function fail(int $status, string $message): void {
  out($status, ['error' => $message]);
}

// Antwort mit den gespeicherten Daten; $json ist bereits gültiges JSON aus der Datenbank.
function out_data(int $status, int $version, ?string $json, string $error = ''): void {
  http_response_code($status);
  echo '{' . ($error !== '' ? '"error":' . json_encode($error, JSON_FLAGS) . ',' : '')
    . '"version":' . $version . ',"data":' . ($json ?? 'null') . '}';
  exit;
}

/* ---------- Konfiguration / Datenbank ---------- */
function cfg(string $key) {
  static $cfg = null;
  if ($cfg === null) {
    // Bevorzugt außerhalb des Web-Ordners (neben public_html): wird bei Git-Bereitstellungen
    // nicht gelöscht und ist von außen nie abrufbar. Sonst api/config.php.
    $file = null;
    foreach ([dirname(__DIR__, 2) . '/zeiterfassung-config.php', __DIR__ . '/config.php'] as $candidate) {
      if (is_file($candidate)) { $file = $candidate; break; }
    }
    if ($file === null) fail(500, 'Server ist noch nicht eingerichtet (Zugangsdaten-Datei fehlt, siehe ANLEITUNG.md).');
    $cfg = require $file;
  }
  return $cfg[$key] ?? null;
}

function db(): PDO {
  static $pdo = null;
  if ($pdo === null) {
    try {
      $dsn = 'mysql:host=' . cfg('db_host') . ';dbname=' . cfg('db_name') . ';charset=utf8mb4';
      $pdo = new PDO($dsn, (string)cfg('db_user'), (string)cfg('db_pass'), [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
      ]);
    } catch (PDOException $e) {
      error_log('Zeiterfassung DB: ' . $e->getMessage());
      fail(500, 'Datenbank nicht erreichbar – Zugangsdaten prüfen (siehe ANLEITUNG.md).');
    }
  }
  return $pdo;
}

/* ---------- Anfrage ---------- */
function body(): stdClass {
  static $body = null;
  if ($body === null) {
    $raw = (string)file_get_contents('php://input');
    if (strlen($raw) > MAX_DATA_BYTES + 65536) fail(413, 'Daten zu groß');
    $body = json_decode($raw === '' ? '{}' : $raw);   // Objekte bleiben Objekte ({} ≠ [])
    if (!($body instanceof stdClass)) fail(400, 'Ungültige Anfrage');
  }
  return $body;
}

function str_field(string $name, int $maxBytes = 500): string {
  $v = body()->$name ?? '';
  if (!is_string($v)) fail(400, "Ungültiges Feld: $name");
  if (strlen($v) > $maxBytes) fail(400, "Eingabe zu lang: $name");
  return $v;
}

function client_ip(): string {
  return substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45);
}

function is_https(): bool {
  return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')
    || ((string)($_SERVER['SERVER_PORT'] ?? '') === '443');
}

/* ---------- Anmeldung ---------- */
function set_token_cookie(string $value, int $expires): void {
  setcookie(TOKEN_COOKIE, $value, [
    'expires' => $expires, 'path' => '/', 'secure' => is_https(),
    'httponly' => true, 'samesite' => 'Strict',
  ]);
}

function issue_token(int $userId): void {
  $token = bin2hex(random_bytes(32));
  db()->prepare('INSERT INTO auth_tokens (token_hash, user_id, expires_at)
                 VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ' . TOKEN_DAYS . ' DAY))')
      ->execute([hash('sha256', $token), $userId]);
  set_token_cookie($token, time() + TOKEN_DAYS * 86400);
}

function current_token_hash(): ?string {
  $t = $_COOKIE[TOKEN_COOKIE] ?? '';
  return is_string($t) && preg_match('/^[0-9a-f]{64}$/', $t) ? hash('sha256', $t) : null;
}

function current_user(): ?array {
  static $done = false, $user = null;
  if ($done) return $user;
  $done = true;
  $hash = current_token_hash();
  if ($hash === null) return null;
  $st = db()->prepare('SELECT u.id, u.email, u.name, TIMESTAMPDIFF(HOUR, NOW(), t.expires_at) AS hours_left
                       FROM auth_tokens t JOIN users u ON u.id = t.user_id
                       WHERE t.token_hash = ? AND t.expires_at > NOW()');
  $st->execute([$hash]);
  $row = $st->fetch();
  if (!$row) return null;
  // Gleitende Verlängerung, höchstens einmal pro Tag
  if ((int)$row['hours_left'] < (TOKEN_DAYS - 1) * 24) {
    db()->prepare('UPDATE auth_tokens SET expires_at = DATE_ADD(NOW(), INTERVAL ' . TOKEN_DAYS . ' DAY)
                   WHERE token_hash = ?')->execute([$hash]);
    set_token_cookie((string)$_COOKIE[TOKEN_COOKIE], time() + TOKEN_DAYS * 86400);
  }
  return $user = public_user($row);
}

function require_user(): array {
  $u = current_user();
  if ($u === null) fail(401, 'Nicht angemeldet');
  return $u;
}

function public_user(array $row): array {
  return ['id' => (int)$row['id'], 'email' => (string)$row['email'], 'name' => (string)$row['name']];
}

/* ---------- Schutz gegen Passwort-Raten ---------- */
function too_many_attempts(string $email = ''): bool {
  $st = db()->prepare('SELECT COUNT(*) FROM login_attempts
                       WHERE ip = ? AND created_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)');
  $st->execute([client_ip()]);
  if ((int)$st->fetchColumn() >= 20) return true;
  if ($email === '') return false;
  $st = db()->prepare('SELECT COUNT(*) FROM login_attempts
                       WHERE email = ? AND created_at > DATE_SUB(NOW(), INTERVAL 15 MINUTE)');
  $st->execute([$email]);
  return (int)$st->fetchColumn() >= 8;
}

function record_failure(string $email = ''): void {
  db()->prepare('INSERT INTO login_attempts (ip, email) VALUES (?, ?)')->execute([client_ip(), $email]);
}

// Gelegentlich abgelaufene Tokens und alte Fehlversuche löschen.
function housekeeping(): void {
  if (random_int(1, 20) !== 1) return;
  db()->exec('DELETE FROM auth_tokens WHERE expires_at < NOW()');
  db()->exec('DELETE FROM login_attempts WHERE created_at < DATE_SUB(NOW(), INTERVAL 1 DAY)');
}
