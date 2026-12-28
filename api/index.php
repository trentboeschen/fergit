<?php
// Fergit: single-user sync server. PHP 7.4+, needs only pdo_sqlite.

const DATA = __DIR__ . '/../data';
const PAGE = 500;
const KINDS = ['list', 'item', 'group', 'check', 'service'];   // a device only sends the kinds this names

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function out(array $body, int $status = 200): void {
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
// A Shortcut shows the answer as it comes, so there it is a plain sentence.
function say(string $message, int $status = 200): void {
    http_response_code($status);
    header('Content-Type: text/plain; charset=utf-8');
    echo $message;
    exit;
}
function fail(int $status, string $message): void { if (($_GET['do'] ?? '') === 'add') say($message, $status); out(['error' => $message], $status); }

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

// A key that starts with this can only add notes, never read them.
const ADD_ONLY = 'add-';

function device(): array {
    // A custom header, because many shared hosts strip Authorization.
    $token = $_SERVER['HTTP_X_DEVICE_TOKEN'] ?? '';
    if (strpos($token, ADD_ONLY) === 0) fail(401, 'This device is not paired.');
    return holder($token);
}
function holder(string $token): array {
    $d = $token === '' ? false : q('SELECT * FROM devices WHERE token = ?', [hash('sha256', $token)])->fetch();
    if (!$d) fail(401, 'This device is not paired.');
    if (time() - $d['seen'] > 60) q('UPDATE devices SET seen = ? WHERE id = ?', [time(), $d['id']]);
    return $d;
}

// Photos are files, because 14 daily copies of them inside the database would fill the host.
// The ids are random, so a photo can't be guessed even if .htaccess is ignored.
function photoPath($id): string {
    if (!is_string($id) || !preg_match('/^[a-f0-9]{24}$/D', $id)) fail(400, 'Bad request.');
    return DATA . "/photo-$id.jpg";
}
// A deleted photo is kept for 30 days, like the copies of the database that may still need it.
function sweepPhotos(): void {
    foreach (glob(DATA . '/photo-*.jpg') as $f) {
        $r = q('SELECT data, updated FROM records WHERE id = ?', [substr(basename($f, '.jpg'), 6)])->fetch();
        if ($r && $r['updated'] < (time() - 30 * 86400) * 1000 && !empty(json_decode($r['data'], true)['deleted'])) unlink($f);
    }
    foreach (glob(DATA . '/photo-*.part') as $f) if (filemtime($f) < time() - 86400) unlink($f);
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
        sweepPhotos();
    } catch (Throwable $e) { error_log('Fergit backup: ' . $e->getMessage()); }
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
// Fetches a page, following redirects by hand so that every hop is checked. Returns [body, content type] or null.
// $later is set when the site was only busy or out of reach, so another try could work.
function page(string $url, ?bool &$later = null): ?array {
    $later = false;
    $end = microtime(true) + 8;
    for ($hop = 0; $hop < 6; $hop++) {
        $u = parse_url($url);
        $left = (int)(($end - microtime(true)) * 1000);
        if (!$u || $left < 100 || !($ip = publicIp($u))) return null;
        $port = $u['port'] ?? (strtolower($u['scheme']) === 'https' ? 443 : 80);
        $body = '';
        $c = curl_init($url);
        curl_setopt_array($c, [
            CURLOPT_RESOLVE => [$u['host'] . ":$port:$ip"],
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_TIMEOUT_MS => $left,
            CURLOPT_ENCODING => '',
            CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; Fergit; link titles)',
            CURLOPT_HTTPHEADER => ['Accept: text/html,application/xhtml+xml,application/json;q=0.9', 'Accept-Language: en,*;q=0.5'],
            // Titles are in the head, so stop there, or after 1 MB.
            CURLOPT_WRITEFUNCTION => function ($c, $part) use (&$body) {
                // Cutting off a redirect would lose where it leads.
                if (intdiv(curl_getinfo($c, CURLINFO_RESPONSE_CODE), 100) === 3) return strlen($part);
                $body .= $part;
                return strlen($body) > 1048576 || stripos($body, '</head>') !== false ? 0 : strlen($part);
            },
        ]);
        curl_exec($c);
        $status = curl_getinfo($c, CURLINFO_RESPONSE_CODE);
        $next = curl_getinfo($c, CURLINFO_REDIRECT_URL);
        $type = (string)curl_getinfo($c, CURLINFO_CONTENT_TYPE);
        curl_close($c);
        if ($status >= 300 && $status < 400 && $next) { $url = $next; continue; }
        $later = in_array($status, [0, 408, 429], true) || $status >= 500;
        return $status === 200 ? [$body, $type] : null;
    }
    return null;
}
// The page's own name, or '' when it has none worth showing.
function title(string $url, ?bool &$later = null): string {
    $later = false;
    if (!function_exists('curl_init') || !function_exists('mb_substr')) return '';
    $u = parse_url($url);
    $host = preg_replace('/^(www|m)\./', '', strtolower($u['host'] ?? ''));
    if (in_array($host, ['youtube.com', 'youtu.be'], true)) {
        $r = page('https://www.youtube.com/oembed?format=json&url=' . rawurlencode($url), $later);
        $t = $r ? (json_decode($r[0], true)['title'] ?? '') : '';
    } else {
        $r = page($url, $later);
        if (!$r || !preg_match('~html~i', $r[1])) return '';
        [$html, $type] = $r;
        $t = $site = '';
        if (preg_match_all('/<meta\s(?:[^>"\']|"[^"]*"|\'[^\']*\')*>/i', $html, $tags)) {
            foreach ($tags[0] as $tag) {
                if (!preg_match('/(?:property|name)\s*=\s*["\']?og:(title|site_name)\b/i', $tag, $k) || !preg_match('/\scontent\s*=\s*(?:"([^"]*)"|\'([^\']*)\')/i', $tag, $m)) continue;
                $value = $m[1] !== '' ? $m[1] : ($m[2] ?? '');
                if (strtolower($k[1]) === 'title') $t = $t ?: $value; else $site = $value;
            }
        }
        if (trim($t) === '' && preg_match('~<title\b[^>]*>(.*?)</title>~is', $html, $m)) $t = $m[1];
        if (preg_match('/charset\s*=\s*["\']?([\w-]+)/i', $type, $m) || preg_match('/<meta[^>]+charset\s*=\s*["\']?([\w-]+)/i', $html, $m)) {
            if (strtolower($m[1]) !== 'utf-8' && function_exists('iconv')) $t = @iconv($m[1], 'UTF-8//IGNORE', $t) ?: $t;
        }
    }
    $t = html_entity_decode((string)$t, ENT_QUOTES | ENT_HTML5, 'UTF-8');
    $t = trim((string)preg_replace('/[\s\p{Cc}\p{Cf}]+/u', ' ', $t));   // '' if it isn't valid UTF-8
    if ($t === '') return '';
    // Bot checks, sign-in walls and error pages say nothing about the link.
    if (preg_match('/^(just a moment|client challenge|attention required|access (to this page has been )?denied|robot check|are you a (robot|human)|verify(ing)? (you|that you)|security check|captcha|(sign|log) ?in\b|error\b|40[34]\b|(page )?not found|forbidden|untitled)/i', $t)) return '';
    // The site is shown beside the title, so its name comes off: "Amazon.com: Kettle", "PHP - Wikipedia".
    $bare = function ($s) { return preg_replace('/[^\p{L}\p{N}]/u', '', mb_strtolower($s)); };
    $names = array_filter(array_map($bare, array_merge([$host, html_entity_decode($site ?? '', ENT_QUOTES | ENT_HTML5, 'UTF-8')], array_slice(explode('.', $host), 0, -1))), function ($n) { return strlen($n) > 2; });
    $front = trim($u['path'] ?? '', '/') === '' && empty($u['query']);
    if (!$front) {
        $bits = preg_split('/(\s+[-–—|·•:]\s+|:\s+)/u', $t, -1, PREG_SPLIT_DELIM_CAPTURE);
        if (in_array($bare($bits[0]), $names, true)) $bits = array_slice($bits, 2);
        for ($i = 2; $i < count($bits); $i += 2) if (in_array($bare($bits[$i]), $names, true)) { $bits = array_slice($bits, 0, $i - 1); break; }
        $t = trim(implode('', $bits));
    }
    return mb_strlen($t) > 100 ? preg_replace('/[\s,;:]+\S*$/u', '', mb_substr($t, 0, 100)) . '…' : $t;
}

if (!is_file(__DIR__ . '/../config.php')) fail(503, 'Copy config.sample.php to config.php and set your own code in it.');
require __DIR__ . '/../config.php';
if (strlen(SETUP_CODE) < 12) fail(503, 'Set your own SETUP_CODE (12 or more characters) in config.php first.');
if ($_SERVER['REQUEST_METHOD'] !== 'POST') out(['ok' => true, 'message' => 'The sync server is running.']);

// Adds one note to the Inbox, for Shortcuts and scripts. It takes a form with any of: text (the note), photo (a JPEG file), words (the text in the photo).
if (($_GET['do'] ?? '') === 'add') {
    $key = $_GET['key'] ?? '';
    if (!is_string($key) || strpos($key, ADD_ONLY) !== 0) fail(401, 'This address is not complete. Copy it from Fergit again.');
    holder($key);
    // Cut by characters, or by nothing at all when the text isn't valid.
    $field = function (string $name, int $max): string {
        $v = $_POST[$name] ?? '';
        return is_string($v) && preg_match('/^.{0,' . $max . '}/us', trim($v), $m) ? $m[0] : '';
    };
    $id = bin2hex(random_bytes(12));
    $now = (int)(microtime(true) * 1000);
    $data = ['list' => null, 'text' => preg_replace('/\s+/u', ' ', $field('text', 2000)), 'created' => $now, 'order' => $now, 'done' => 0];
    $f = $_FILES['photo'] ?? null;
    if ($f && $f['error'] !== UPLOAD_ERR_NO_FILE) {
        if (in_array($f['error'], [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)) fail(413, 'That photo is too big for this host. Set a smaller width in Resize Image.');
        $size = $f['error'] === UPLOAD_ERR_OK ? @getimagesize($f['tmp_name']) : false;
        if (!$size || $size[2] !== IMAGETYPE_JPEG) fail(400, 'The photo did not arrive as a JPEG. Check the Convert Image step.');
        if (!move_uploaded_file($f['tmp_name'], photoPath($id))) fail(507, 'The server could not save the photo. Its storage may be full.');
        // An empty preview asks the first device that sees the photo to make one, since PHP may have no image tools here.
        $data += ['photo' => ['w' => $size[0], 'h' => $size[1]], 'thumb' => '', 'words' => $field('words', 10000)];
    } elseif ($data['text'] === '') {
        // Text without its photo is still worth keeping.
        $data['text'] = trim(preg_replace('/\s+/u', ' ', $field('words', 2000)));
        if ($data['text'] === '') fail(400, 'Nothing arrived. Check the photo and words fields.');
    }
    transact(function () use ($id, $data, $now) {
        $seq = (int)(meta('seq') ?? 0) + 1;
        q('INSERT INTO records (id, kind, data, updated, seq) VALUES (?, ?, ?, ?, ?)', [$id, 'item', json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $now, $seq]);
        setMeta('seq', (string)$seq);
    });
    say(isset($data['photo']) ? 'Photo added to Inbox' : 'Added to Inbox');
}

// A photo arrives as plain bytes, so it is handled before anything is read as JSON.
if (($_GET['do'] ?? '') === 'photo-save') {
    device();
    $path = photoPath($_GET['id'] ?? null);
    $bytes = (string)file_get_contents('php://input');
    if (strlen($bytes) > 8388608) fail(413, 'That photo is too big.');
    if (substr($bytes, 0, 3) !== "\xFF\xD8\xFF") fail(400, 'The photo did not arrive. This host may limit the size of uploads.');
    // Written beside it and then renamed, so a dropped upload never leaves half a photo.
    $part = $path . '.' . bin2hex(random_bytes(4)) . '.part';
    if (@file_put_contents($part, $bytes) !== strlen($bytes) || !rename($part, $path)) { @unlink($part); fail(507, 'The server could not save a photo. Its storage may be full.'); }
    out(['ok' => true]);
}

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

case 'key':
    device();
    $key = ADD_ONLY . bin2hex(random_bytes(24));
    q('INSERT INTO devices (name, token, created, seen) VALUES (?, ?, ?, ?)', ['Shortcut', hash('sha256', $key), time(), time()]);
    out(['key' => $key]);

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

case 'photo':
    device();
    $path = photoPath($in['id'] ?? null);
    if (!is_file($path)) fail(404, 'That photo is not on the server yet.');
    header('Content-Type: image/jpeg');
    header('Content-Length: ' . filesize($path));
    readfile($path);
    exit;

case 'title':
    device();
    $url = is_string($in['url'] ?? null) ? $in['url'] : '';
    $title = strlen($url) <= 4000 ? title($url, $later) : '';
    out(['title' => $title, 'later' => !empty($later)]);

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
            if (!is_string($id) || $id === '' || strlen($id) > 64 || !in_array($kind, KINDS, true) || !is_array($data)) continue;
            $json = json_encode((object)$data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            if ($json === false || strlen($json) > 60000) continue;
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
            'kinds' => KINDS,
            'changes' => array_map(function ($r) {
                return ['id' => $r['id'], 'kind' => $r['kind'], 'data' => json_decode($r['data']), 'updated' => (int)$r['updated']];
            }, $rows),
        ];
    }));

default:
    fail(404, 'Unknown request.');
}
