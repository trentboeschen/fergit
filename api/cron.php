<?php
// Sends the reminders. The host's cron runs it every five minutes: */5 * * * * php /path/to/fergit/api/cron.php
// Each device is told once a day, at its own time. It prints nothing unless something is wrong.

if (isset($_SERVER['REQUEST_METHOD'])) { http_response_code(404); exit; }   // from cron only, not from the web

function fail(int $status, string $message): void { fwrite(fopen('php://stderr', 'w'), "Fergit: $message\n"); exit(1); }
require __DIR__ . '/store.php';
require __DIR__ . '/push.php';
if (is_file(__DIR__ . '/../config.php')) require __DIR__ . '/../config.php';
if (!glob(DATA . '/db-*.sqlite')) fail(1, 'Open the app and pair a device first.');

$lock = fopen(DATA . '/.cron', 'c');
if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) exit;   // the last run is still busy
setMeta('cron', (string)time());

foreach (q('SELECT * FROM pushes')->fetchAll() as $p) {
    $now = new DateTime('now', new DateTimeZone($p['zone']));
    $today = $now->format('Y-m-d');
    if ($p['day'] >= $today || $now->format('H:i') < $p['at']) continue;
    $due = reminders($p['day'], $today);
    // More than a few at once arrive as one.
    if (count($due) > 3) $due = [[count($due) . ' things for today', implode("\n", array_map(function ($r) { return $r[0]; }, array_slice($due, 0, 6))) . (count($due) > 6 ? "\nand " . (count($due) - 6) . ' more' : ''), '#/', 'day']];
    // Saved together, so a crash can't lose a reminder.
    transact(function () use ($p, $due, $today, $now) {
        q('UPDATE pushes SET day = ? WHERE device = ?', [$today, $p['device']]);
        foreach ($due as [$title, $body, $hash, $id]) q('INSERT INTO outbox (device, body, ends) VALUES (?, ?, ?)', [$p['device'], notice($p['base'], $title, $body, $hash, $id), (clone $now)->modify('tomorrow')->getTimestamp()]);
    });
}

q('DELETE FROM outbox WHERE ends <= ?', [time()]);
foreach (q('SELECT o.id AS message, o.body, o.ends, p.* FROM outbox o JOIN pushes p ON p.device = o.device ORDER BY o.id')->fetchAll() as $m) {
    try { $status = push($m, $m['body'], max(60, $m['ends'] - time())); }
    catch (Throwable $e) { error_log('Fergit: ' . $e->getMessage()); $status = 400; }
    // When the service is busy or out of reach, the next run tries again.
    if ($status !== 0 && $status !== 429 && $status < 500) q('DELETE FROM outbox WHERE id = ?', [$m['message']]);
}
