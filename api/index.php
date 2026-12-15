<?php
declare(strict_types=1);
/* Zeiterfassung – Server-API (PHP + MySQL)
   Aufruf: api/index.php?action=…
     GET  me        angemeldeter Benutzer
     POST register  { name, email, password, code }
     POST login     { email, password }
     POST logout
     POST password  { old, new }
     GET  data      { version, data }
     POST data      { version, data }  → { version }  bzw. 409 mit aktueller Server-Version */
require __DIR__ . '/lib.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = (string)($_GET['action'] ?? '');

// Schutz gegen Anfragen fremder Webseiten (CSRF): Schreibende Aufrufe brauchen diesen Header.
// Ein Browser schickt ihn von einer fremden Seite aus nur mit Erlaubnis (CORS) – die gibt es hier nicht.
if ($method !== 'GET' && ($_SERVER['HTTP_X_ZE_REQUEST'] ?? '') !== '1') fail(403, 'Ungültige Anfrage');

try {
  switch ("$method $action") {
    case 'GET me':        out(200, ['user' => require_user()]);
    case 'POST register': action_register();
    case 'POST login':    action_login();
    case 'POST logout':   action_logout();
    case 'POST password': action_password();
    case 'GET data':      action_get_data();
    case 'POST data':     action_save_data();
    default:              fail(404, 'Unbekannte Aktion');
  }
} catch (Throwable $e) {
  error_log('Zeiterfassung API: ' . $e);
  fail(500, 'Serverfehler – bitte später erneut versuchen');
}

function action_register(): void {
  $code = (string)cfg('invite_code');
  if ($code === '') fail(403, 'Die Registrierung ist derzeit gesperrt.');
  if (too_many_attempts()) fail(429, 'Zu viele Fehlversuche – bitte 15 Minuten warten.');
  $name = trim(str_field('name', 100));
  $email = strtolower(trim(str_field('email', 190)));
  $password = str_field('password', 200);
  if (!hash_equals($code, trim(str_field('code', 200)))) {
    record_failure();
    fail(403, 'Einladungscode ist falsch');
  }
  if ($name === '') fail(400, 'Bitte einen Namen eingeben');
  if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail(400, 'Bitte eine gültige E-Mail-Adresse eingeben');
  if (strlen($password) < 8) fail(400, 'Das Passwort muss mindestens 8 Zeichen haben');
  try {
    db()->prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)')
        ->execute([$email, $name, password_hash($password, PASSWORD_DEFAULT)]);
  } catch (PDOException $e) {
    if ($e->getCode() === '23000') fail(409, 'Diese E-Mail-Adresse ist bereits registriert');
    throw $e;
  }
  $id = (int)db()->lastInsertId();
  issue_token($id);
  out(200, ['user' => ['id' => $id, 'email' => $email, 'name' => $name]]);
}

function action_login(): void {
  $email = strtolower(trim(str_field('email', 190)));
  $password = str_field('password', 200);
  if (too_many_attempts($email)) fail(429, 'Zu viele Fehlversuche – bitte 15 Minuten warten.');
  $st = db()->prepare('SELECT id, email, name, password_hash FROM users WHERE email = ?');
  $st->execute([$email]);
  $u = $st->fetch();
  if (!$u || !password_verify($password, $u['password_hash'])) {
    record_failure($email);
    fail(401, 'E-Mail oder Passwort ist falsch');
  }
  if (password_needs_rehash($u['password_hash'], PASSWORD_DEFAULT)) {
    db()->prepare('UPDATE users SET password_hash = ? WHERE id = ?')
        ->execute([password_hash($password, PASSWORD_DEFAULT), $u['id']]);
  }
  db()->prepare('DELETE FROM login_attempts WHERE email = ?')->execute([$email]);
  issue_token((int)$u['id']);
  housekeeping();
  out(200, ['user' => public_user($u)]);
}

function action_logout(): void {
  $hash = current_token_hash();
  if ($hash !== null) db()->prepare('DELETE FROM auth_tokens WHERE token_hash = ?')->execute([$hash]);
  set_token_cookie('', time() - 3600);
  out(200, ['ok' => true]);
}

function action_password(): void {
  $u = require_user();
  $old = str_field('old', 200);
  $new = str_field('new', 200);
  if (strlen($new) < 8) fail(400, 'Das neue Passwort muss mindestens 8 Zeichen haben');
  if (too_many_attempts($u['email'])) fail(429, 'Zu viele Fehlversuche – bitte 15 Minuten warten.');
  $st = db()->prepare('SELECT password_hash FROM users WHERE id = ?');
  $st->execute([$u['id']]);
  if (!password_verify($old, (string)$st->fetchColumn())) {
    record_failure($u['email']);
    fail(403, 'Das aktuelle Passwort ist falsch');
  }
  db()->prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      ->execute([password_hash($new, PASSWORD_DEFAULT), $u['id']]);
  // Alle anderen Geräte abmelden
  db()->prepare('DELETE FROM auth_tokens WHERE user_id = ? AND token_hash <> ?')
      ->execute([$u['id'], current_token_hash()]);
  out(200, ['ok' => true]);
}

function action_get_data(): void {
  $u = require_user();
  $st = db()->prepare('SELECT data, version FROM user_data WHERE user_id = ?');
  $st->execute([$u['id']]);
  $row = $st->fetch();
  if (!$row) out_data(200, 0, null);
  out_data(200, (int)$row['version'], $row['data']);
}

function action_save_data(): void {
  $u = require_user();
  $b = body();
  $base = $b->version ?? null;
  if (!is_int($base) || $base < 0) fail(400, 'Version fehlt');
  if (!(($b->data ?? null) instanceof stdClass)) fail(400, 'Ungültige Daten');
  $json = json_encode($b->data, JSON_FLAGS);
  if ($json === false) fail(400, 'Ungültige Daten');
  if (strlen($json) > MAX_DATA_BYTES) fail(413, 'Daten zu groß (max. 5 MB)');

  $pdo = db();
  $pdo->beginTransaction();
  $st = $pdo->prepare('SELECT data, version FROM user_data WHERE user_id = ? FOR UPDATE');
  $st->execute([$u['id']]);
  $row = $st->fetch();
  $current = $row ? (int)$row['version'] : 0;
  if ($current !== $base) {
    $pdo->rollBack();
    out_data(409, $current, $row ? $row['data'] : null, 'Die Daten wurden inzwischen auf einem anderen Gerät geändert');
  }
  try {
    if ($row) {
      $pdo->prepare('UPDATE user_data SET data = ?, version = version + 1 WHERE user_id = ?')
          ->execute([$json, $u['id']]);
    } else {
      $pdo->prepare('INSERT INTO user_data (user_id, data, version) VALUES (?, ?, 1)')
          ->execute([$u['id'], $json]);
    }
    $pdo->commit();
  } catch (PDOException $e) {
    $pdo->rollBack();
    if ($e->getCode() !== '23000') throw $e;
    // Zwei Geräte haben gleichzeitig zum ersten Mal gespeichert
    $st = $pdo->prepare('SELECT data, version FROM user_data WHERE user_id = ?');
    $st->execute([$u['id']]);
    $row = $st->fetch();
    out_data(409, $row ? (int)$row['version'] : 0, $row ? $row['data'] : null, 'Die Daten wurden inzwischen auf einem anderen Gerät geändert');
  }
  out(200, ['version' => $current + 1]);
}
