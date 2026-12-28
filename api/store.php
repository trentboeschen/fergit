<?php
// Shared by index.php, which answers the devices, and cron.php, which sends the reminders. Each of them has its own fail().

const DATA = __DIR__ . '/../data';

function db(): PDO {
    static $db = null;
    if ($db) return $db;
    if (!in_array('sqlite', PDO::getAvailableDrivers(), true)) fail(500, 'This host has no SQLite support (pdo_sqlite) turned on for PHP.');
    // The name is random, so the file can't be guessed even if .htaccess is ignored.
    $lock = fopen(DATA . '/.lock', 'c');
    if (!$lock) fail(500, 'The data folder is not writable.');
    flock($lock, LOCK_EX);
    $found = glob(DATA . '/db-*.sqlite');
    $path = $found ? $found[0] : DATA . '/db-' . bin2hex(random_bytes(12)) . '.sqlite';
    $db = new PDO('sqlite:' . $path, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_TIMEOUT => 10,
    ]);
    $db->exec('CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, kind TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, seq INTEGER NOT NULL)');
    $db->exec('CREATE INDEX IF NOT EXISTS records_seq ON records (seq)');
    $db->exec('CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, seen INTEGER NOT NULL)');
    $db->exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    // How each device wants its reminders. 'day' is the last day it was told about, by its own clock.
    $db->exec('CREATE TABLE IF NOT EXISTS pushes (device INTEGER PRIMARY KEY, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, base TEXT NOT NULL, zone TEXT NOT NULL, at TEXT NOT NULL, day TEXT NOT NULL)');
    // Notifications on their way. One stays here until the push service has it, or until its day is over.
    $db->exec('CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY, device INTEGER NOT NULL, body TEXT NOT NULL, ends INTEGER NOT NULL)');
    if (meta('db') === null) setMeta('db', bin2hex(random_bytes(8)));
    flock($lock, LOCK_UN);
    return $db;
}
function q(string $sql, array $args = []): PDOStatement {
    $s = db()->prepare($sql);
    $s->execute($args);
    return $s;
}
function meta(string $k): ?string {
    $v = q('SELECT v FROM meta WHERE k = ?', [$k])->fetchColumn();
    return $v === false ? null : $v;
}
function setMeta(string $k, string $v): void { q('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', [$k, $v]); }

function transact(callable $fn) {
    db()->exec('BEGIN IMMEDIATE');
    try { $r = $fn(); db()->exec('COMMIT'); return $r; }
    catch (Throwable $e) { db()->exec('ROLLBACK'); throw $e; }
}

// Where a link may lead: public web addresses only, so a link can't be used to look inside the host's network.
// Returns the address to connect to, or null.
function publicIp(array $u): ?string {
    if (!in_array(strtolower($u['scheme'] ?? ''), ['http', 'https'], true) || empty($u['host'])) return null;
    $ip = gethostbynamel($u['host'])[0] ?? null;
    if (defined('ALLOW_PRIVATE_LINKS') && ALLOW_PRIVATE_LINKS) return $ip;   // used by the tests
    if (!in_array($u['port'] ?? 443, [80, 443], true)) return null;
    return $ip && filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) ? $ip : null;
}
