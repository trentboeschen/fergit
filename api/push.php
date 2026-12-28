<?php
// Web Push, without a library: which reminders are due, and sending them encrypted (RFC 8291) and signed (VAPID, RFC 8292).
// The push service, such as Apple's, passes a notification on but can't read it.

// The names of SERVICES in app.js.
const SERVICE_NAMES = ['oil' => 'Oil change', 'tires' => 'Tire rotation', 'general' => 'General maintenance'];

function b64(string $s): string { return rtrim(strtr(base64_encode($s), '+/', '-_'), '='); }
function unb64($s): string { return is_string($s) ? (string)base64_decode(strtr($s, '-_', '+/')) : ''; }
function cronPath(): string {
    $path = __DIR__ . '/cron.php';
    return preg_match('~^[\w./-]+$~D', $path) ? $path : escapeshellarg($path);
}

/* ---------- signing up ---------- */
function pushOn(int $device, array $in): void {
    $sub = is_array($in['sub']) ? $in['sub'] : [];
    [$to, $p, $a] = [$sub['endpoint'] ?? '', $sub['keys']['p256dh'] ?? '', $sub['keys']['auth'] ?? ''];
    [$at, $zone, $base] = [$in['at'] ?? '', $in['zone'] ?? '', $in['base'] ?? ''];
    $private = defined('ALLOW_PRIVATE_LINKS') && ALLOW_PRIVATE_LINKS;   // used by the tests
    $web = function ($u) use ($private) { return is_string($u) && strlen($u) < 2000 && filter_var($u, FILTER_VALIDATE_URL) && preg_match($private ? '~^https?://~i' : '~^https://~i', $u); };
    $key = unb64($p);
    if (!$web($to) || !$web($base) || strlen($key) !== 65 || $key[0] !== "\x04" || strlen(unb64($a)) !== 16) fail(400, 'This browser’s notification address can’t be used.');
    if (!is_string($at) || !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/D', $at)) fail(400, 'Choose a time of day.');
    try { $now = new DateTime('now', new DateTimeZone(is_string($zone) ? $zone : '')); } catch (Exception $e) { fail(400, 'The server does not know this device’s time zone.'); }
    transact(function () use ($device, $to, $p, $a, $base, $zone, $at, $now) {
        $day = q('SELECT day FROM pushes WHERE device = ?', [$device])->fetchColumn();
        // Turned on after today's time has passed, it starts tomorrow.
        if ($day === false) $day = $now->format('H:i') >= $at ? $now->format('Y-m-d') : (clone $now)->modify('-1 day')->format('Y-m-d');
        // A browser that was paired again has a new device, but still its old address.
        q('DELETE FROM pushes WHERE endpoint = ? AND device <> ?', [$to, $device]);
        q('INSERT OR REPLACE INTO pushes (device, endpoint, p256dh, auth, base, zone, at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [$device, $to, $p, $a, $base, $zone, $at, $day]);
    });
}
function pushOff(int $device): void {
    q('DELETE FROM pushes WHERE device = ?', [$device]);
    q('DELETE FROM outbox WHERE device = ?', [$device]);
}

/* ---------- what is due ----------
   The same rules as in app.js: getList(), canExpire(), nextDate() and dues(). 'quiet' is set on what shouldn't notify. */
// Days are 'YYYY-MM-DD'. A vehicle reminder counts from the day after $after, so one isn't lost when cron was down. The rest is only for $today.
function reminders(string $after, string $today): array {
    $lists = $items = $newest = [];
    foreach (q("SELECT id, kind, data FROM records WHERE kind IN ('list', 'item', 'service')") as $r) {
        $d = json_decode($r['data'], true);
        if (!is_array($d) || !empty($d['deleted']) || !empty($d['archived'])) continue;
        unset($d['thumb']);
        $d['id'] = $r['id'];
        if ($r['kind'] === 'list') $lists[$r['id']] = $d;
        elseif ($r['kind'] === 'item') { if (empty($d['done'])) $items[] = $d; }
        else {
            $have = &$newest[$d['list'] ?? ''][$d['what'] ?? ''];
            if (!$have || [$d['day'] ?? '', $d['created'] ?? 0] > [$have['day'] ?? '', $have['created'] ?? 0]) $have = $d;
            unset($have);
        }
    }
    $out = $ideas = [];
    foreach ($newest as $id => $kinds) {
        if (($lists[$id]['type'] ?? '') !== 'car') continue;
        foreach ($kinds as $what => $s) {
            $next = $s['next'] ?? '';
            if (!empty($s['quiet']) || $next <= $after || $next > $today || !isset(SERVICE_NAMES[$what])) continue;
            $out[] = [SERVICE_NAMES[$what], $lists[$id]['name'] . ($next === $today ? ' · due today' : ' · was due ' . date('M j', strtotime($next))), "#/l/$id", $s['id']];
        }
    }
    foreach ($items as $i) {
        $l = $lists[$i['list'] ?? ''] ?? null;
        if ($l && ($l['type'] ?? '') === 'stash') $ideas[$l['id']] = ($ideas[$l['id']] ?? 0) + 1;
        elseif ($l) continue;
        if (($i['until'] ?? '') === $today && empty($i['quiet'])) $out[] = [words($i), ($l ? $l['name'] : 'Inbox') . ' · today', '#/at/' . $i['id'], $i['id']];
    }
    foreach ($lists as $l) {
        if (($l['type'] ?? '') !== 'stash' || empty($l['date']) || !empty($l['quiet'])) continue;
        // As JavaScript does it, February 29 is March 1 in other years.
        [$y, $m, $d] = array_map('intval', explode('-', $l['date']));
        $day = !empty($l['yearly']) && $y <= (int)$today ? date('Y-m-d', mktime(12, 0, 0, $m, $d, (int)$today)) : $l['date'];
        $n = $ideas[$l['id']] ?? 0;
        if ($day === $today) $out[] = [$l['name'], "Today, $n idea" . ($n === 1 ? '' : 's') . ' saved', '#/l/' . $l['id'], $l['id']];
    }
    return $out;
}
// A note as plain words. A link shows as its page title, or else as a short address.
function words(array $i): string {
    $t = preg_replace_callback('~\b(?:https?://|www\.)[^\s<>"]+~i', function ($m) use ($i) {
        return ($i['names'][$m[0]] ?? '') ?: preg_replace('~^(https?://)?(www\.)?([^?#]*).*$~i', '$3', $m[0]);
    }, trim($i['text'] ?? ''));
    if ($t === '') $t = trim(strtok($i['words'] ?? '', "\n") ?: '');
    return preg_match('/^.{1,120}/us', $t, $m) ? $m[0] . ($m[0] === $t ? '' : '…') : 'Photo';
}

/* ---------- sending ---------- */
// 'web_push' lets newer iPhones show it by themselves. Other browsers hand the same text to sw.js.
function notice(string $base, string $title, string $body, string $hash, string $tag): string {
    return json_encode(['web_push' => 8030, 'notification' => ['title' => $title, 'body' => $body, 'navigate' => $base . $hash, 'tag' => $tag]], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
}
// This server's own signing key: [private key, public point]. Devices sign up with the public half, so it has to stay the same.
function vapid(): array {
    if (!function_exists('openssl_pkey_derive') || !function_exists('curl_init')) fail(500, 'Notifications need openssl and curl turned on for PHP on this host.');
    $pem = meta('vapid');
    if ($pem === null) {
        $k = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
        if (!$k || !openssl_pkey_export($k, $pem)) fail(500, 'This host could not make a key for notifications.');
        q('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)', ['vapid', $pem]);
        $pem = meta('vapid');   // another request may have been first
    }
    $k = openssl_pkey_get_private($pem);
    return [$k, point($k)];
}
function point($key): string {
    $ec = openssl_pkey_get_details($key)['ec'];
    return "\x04" . str_pad($ec['x'], 32, "\0", STR_PAD_LEFT) . str_pad($ec['y'], 32, "\0", STR_PAD_LEFT);
}
// Apple asks for the same token to be used for at least an hour.
function token(string $aud, string $base): string {
    [$ends, $sub, $jwt] = explode(' ', meta('jwt ' . $aud) ?? '0  ');
    if ((int)$ends > time() + 3600 && $sub === $base) return $jwt;
    $ends = time() + 43200;
    $jwt = b64('{"typ":"JWT","alg":"ES256"}') . '.' . b64(json_encode(['aud' => $aud, 'exp' => $ends, 'sub' => $base], JSON_UNESCAPED_SLASHES));
    openssl_sign($jwt, $der, vapid()[0], OPENSSL_ALGO_SHA256);
    // From DER to the two plain numbers that a token holds.
    $n = ord($der[3]);
    $jwt .= '.' . b64(implode('', array_map(function ($x) { return str_pad(ltrim($x, "\0"), 32, "\0", STR_PAD_LEFT); }, [substr($der, 4, $n), substr($der, 6 + $n)])));
    setMeta('jwt ' . $aud, "$ends $base $jwt");
    return $jwt;
}
function encrypt(string $text, string $theirs, string $auth): string {
    $k = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
    $ours = point($k);
    $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode(hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $theirs), 64, "\n") . '-----END PUBLIC KEY-----';
    $secret = openssl_pkey_derive($pem, $k, 32);
    if ($secret === false) throw new RuntimeException('A device sent a key that does not work.');
    $salt = random_bytes(16);
    $ikm = hash_hkdf('sha256', $secret, 32, "WebPush: info\0" . $theirs . $ours, $auth);
    $sealed = openssl_encrypt($text . "\x02", 'aes-128-gcm', hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt), OPENSSL_RAW_DATA, hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt), $tag);
    return $salt . pack('N', 4096) . chr(strlen($ours)) . $ours . $sealed . $tag;
}
// Hands one notification to the push service. Returns its status, or 0 if it couldn't be reached.
function push(array $to, string $body, int $ttl): int {
    $u = parse_url($to['endpoint']);
    if (!$u || !($ip = publicIp($u))) return 0;
    $origin = $u['scheme'] . '://' . $u['host'] . (isset($u['port']) ? ':' . $u['port'] : '');
    $c = curl_init($to['endpoint']);
    curl_setopt_array($c, [
        CURLOPT_RESOLVE => [$u['host'] . ':' . ($u['port'] ?? 443) . ":$ip"],
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => encrypt($body, unb64($to['p256dh']), unb64($to['auth'])),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_HTTPHEADER => ['Content-Type: application/octet-stream', 'Content-Encoding: aes128gcm', 'TTL: ' . $ttl, 'Urgency: high', 'Authorization: vapid t=' . token($origin, $to['base']) . ', k=' . b64(vapid()[1])],
    ]);
    $answer = curl_exec($c);
    $status = curl_getinfo($c, CURLINFO_RESPONSE_CODE);
    if ($status < 200 || $status > 299) error_log("Fergit: {$u['host']} answered $status to a notification. " . ($status ? substr((string)$answer, 0, 200) : curl_error($c)));
    curl_close($c);
    // The app was removed from that device, or notifications were turned off there.
    if ($status === 404 || $status === 410) pushOff((int)$to['device']);
    return $status;
}
