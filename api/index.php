<?php
// Fergit: single-user sync server. PHP 7.4+, needs only pdo_sqlite.

const DATA = __DIR__ . '/../data';
const PAGE = 500;

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function out(array $body, int $status = 200): void {
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
function fail(int $status, string $message): void { out(['error' => $message], $status); }

set_exception_handler(function ($e) {
    error_log('Fergit: ' . $e->getMessage());
    fail(500, 'Server error. Check that the data folder is writable, then look in the PHP error log.');
});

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

function device(): array {
    // A custom header, because many shared hosts strip Authorization.
    $token = $_SERVER['HTTP_X_DEVICE_TOKEN'] ?? '';
    $d = $token === '' ? false : q('SELECT * FROM devices WHERE token = ?', [hash('sha256', $token)])->fetch();
    if (!$d) fail(401, 'This device is not paired.');
    if (time() - $d['seen'] > 60) q('UPDATE devices SET seen = ? WHERE id = ?', [time(), $d['id']]);
    return $d;
}

function backup(): void {
    $day = gmdate('Ymd');
    if (meta('backup') === $day) return;
    setMeta('backup', $day);
    try {
        db()->exec('VACUUM INTO ' . db()->quote(DATA . "/backup-$day-" . bin2hex(random_bytes(8)) . '.sqlite'));
        $old = glob(DATA . '/backup-*.sqlite');
        sort($old);
        foreach (array_slice($old, 0, -14) as $f) unlink($f);
    } catch (Throwable $e) { error_log('Fergit backup: ' . $e->getMessage()); }
}

if (!is_file(__DIR__ . '/../config.php')) fail(503, 'Copy config.sample.php to config.php and set your own code in it.');
require __DIR__ . '/../config.php';
if (strlen(SETUP_CODE) < 12) fail(503, 'Set your own SETUP_CODE (12 or more characters) in config.php first.');
if ($_SERVER['REQUEST_METHOD'] !== 'POST') out(['ok' => true, 'message' => 'The sync server is running.']);

$in = json_decode(file_get_contents('php://input'), true);
if (!is_array($in)) fail(400, 'Bad request.');

switch ($_GET['do'] ?? '') {

case 'pair':
    $code = is_string($in['code'] ?? null) ? trim($in['code']) : '';
    $name = substr(trim(is_string($in['name'] ?? null) ? $in['name'] : ''), 0, 60) ?: 'Device';
    $token = bin2hex(random_bytes(32));
    $error = transact(function () use ($code, $name, $token) {
        [$start, $count] = array_map('intval', explode(':', meta('tries') ?? '0:0'));
        if (time() - $start > 900) { $start = time(); $count = 0; }
        if ($count >= 10) return [429, 'Too many wrong codes. Wait 15 minutes and try again.'];
        [$want, $until] = explode(':', meta('pair') ?? ':0');
        $short = strtoupper(preg_replace('/[^a-z0-9]/i', '', $code));
        $byShort = $want !== '' && time() < (int)$until && hash_equals($want, hash('sha256', $short));
        if (!$byShort && !hash_equals(SETUP_CODE, $code)) {
            setMeta('tries', $start . ':' . ($count + 1));
            return [403, 'That code is wrong or has expired.'];
        }
        if ($byShort) setMeta('pair', ':0');
        q('INSERT INTO devices (name, token, created, seen) VALUES (?, ?, ?, ?)', [$name, hash('sha256', $token), time(), time()]);
        return null;
    });
    if ($error) fail($error[0], $error[1]);
    out(['token' => $token]);

case 'code':
    device();
    $abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    $code = '';
    for ($i = 0; $i < 8; $i++) $code .= $abc[random_int(0, strlen($abc) - 1)];
    setMeta('pair', hash('sha256', $code) . ':' . (time() + 600));
    out(['code' => $code]);

case 'devices':
    $me = device();
    $rows = q('SELECT id, name, seen FROM devices ORDER BY seen DESC')->fetchAll();
    out(['devices' => array_map(function ($d) use ($me) {
        return ['id' => (int)$d['id'], 'name' => $d['name'], 'seen' => (int)$d['seen'] * 1000, 'me' => $d['id'] == $me['id']];
    }, $rows)]);

case 'revoke':
    device();
    q('DELETE FROM devices WHERE id = ?', [(int)($in['id'] ?? 0)]);
    out(['ok' => true]);

case 'sync':
    device();
    backup();
    $since = max(0, (int)($in['since'] ?? 0));
    $changes = is_array($in['changes'] ?? null) ? $in['changes'] : [];
    if (count($changes) > PAGE) fail(413, 'Too many changes at once.');
    out(transact(function () use ($since, $changes, $in) {
        $seq = (int)(meta('seq') ?? 0);
        $db = meta('db');
        // A new or restored database: the device must send everything it has.
        if ($since > $seq || ($since > 0 && ($in['db'] ?? '') !== $db)) return ['reset' => true, 'db' => $db];
        $start = $seq;
        foreach ($changes as $c) {
            $id = $c['id'] ?? null; $kind = $c['kind'] ?? null; $data = $c['data'] ?? null;
            if (!is_string($id) || $id === '' || strlen($id) > 64 || !in_array($kind, ['list', 'item'], true) || !is_array($data)) continue;
            $json = json_encode((object)$data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if ($json === false || strlen($json) > 20000) continue;
            $updated = (int)($c['updated'] ?? 0);
            $have = q('SELECT updated FROM records WHERE id = ?', [$id])->fetchColumn();
            if ($have !== false && (int)$have >= $updated) continue;
            q('INSERT OR REPLACE INTO records (id, kind, data, updated, seq) VALUES (?, ?, ?, ?, ?)', [$id, $kind, $json, $updated, ++$seq]);
        }
        if ($seq !== $start) setMeta('seq', (string)$seq);
        $rows = q('SELECT * FROM records WHERE seq > ? ORDER BY seq LIMIT ' . PAGE, [$since])->fetchAll();
        $more = count($rows) === PAGE;
        return [
            'db' => $db,
            'seq' => $more ? (int)end($rows)['seq'] : $seq,
            'more' => $more,
            'changes' => array_map(function ($r) {
                return ['id' => $r['id'], 'kind' => $r['kind'], 'data' => json_decode($r['data']), 'updated' => (int)$r['updated']];
            }, $rows),
        ];
    }));

default:
    fail(404, 'Unknown request.');
}
