# Fergit

Personal list PWA for one user who hops between devices. The goal is the fastest possible capture: type, enter, saved. Organizing is always optional.

## Constraints
- Runs on shared PHP hosting: no Node, no build step, no long-lived connections. Sync is on change, on focus, and by polling.
- Plain HTML, CSS and JS, all paths relative so it works in a subfolder. The CSP allows no inline scripts or styles.
- Never commit `config.php` or anything in `data/` beyond its two guard files.
- Motion and a little flourish are welcome when they do a job: showing where something came from, went or landed, or that a tap worked. No confetti or decoration. The fun is in how quickly notes can be written and found, so motion never delays typing or a tap.
- Only sans fonts: use `--sans` in `app.css`, never serif or monospace.

## How it works
- `app.js`: all state is in the `recs` map, mirrored to IndexedDB. Every edit goes through `commit()`, which returns an undo function.
- Records are `list` (type `kit`, `stash` or `restock`, shown as Shopping, or `car`, shown as Vehicle), `item`, `group` (a category, named by `list.group`), `check` or `service`. Nothing is deleted by the app: `archived` holds the time something was put away. Only undoing an add or taking back a tick sets `deleted: true`, so it syncs.
- Kits reset by run: an item is checked when `item.done === list.run`. One-off extras have `once` set to a run, or to `'next'`.
- Each check-off is a `check` record: `item`, `at` and `got` (when it was bought, 0 until then). `times()` counts them, plus the older `item.bought`. Never keep a count on the item: two devices would overwrite each other.
- `item.qty` is how many (missing: 1). It stays for the next trip, and `check.qty` keeps what was bought. `times()` only sorts and is never shown, so it can't be mistaken for a quantity. `amount()` reads "milk x2" and "2x milk".
- On a `restock` list `done: 0` means needed, so All items shows it ticked and To get (`#/l/<id>/get`) shows it unticked. `byTimes()` fixes the order when the list is opened, so rows don't move while tapping.
- Vehicles: each `service` is a record with `what` (a key of `SERVICES`), `day`, `miles`, `extras` (add-ons, by name), `note` and `next`, the reminder date. `dues()` takes only the newest of each kind, so a new one replaces the reminder before it. Reminders show on the list, and on the home screen from 28 days ahead until the service is recorded. Tire rotation ticked while recording an oil change, or the reverse, makes a second record.
- A new record kind must be added to `KINDS` in `api/index.php`. The server names them in each sync and devices hold back the rest, so an older server can't drop them.
- `api/index.php`, the sync server: the newest `updated` wins per record. `seq` is the sync cursor. A changed database id makes devices resend everything.
- Notifications: `api/cron.php` runs every five minutes from the host's cron and tells each device once a day, at its own time and in its own time zone (table `pushes`). `reminders()` in `api/push.php` works out what is due with the same rules as `away()`, `nextDate()` and `dues()`, so change both. `quiet: true` on an item, list or service turns its notification off (`bellBox()`). Messages wait in `outbox` until the push service takes them. `signUp()` runs again on each launch, because addresses and time zones change.
- `api/store.php` (database) and `api/push.php` are shared by `index.php` and `cron.php`, which each define `fail()`. The signing key is in the database under `vapid`. A new one makes every device sign up again.
- `item.until` is the last day a note shows (`''` or missing: it stays). Expiry is never written, `away()` works it out from the local day, which turns over at 4 AM. New Inbox notes get today; ideas, photos and Shortcut notes stay. Only the Inbox and `stash` lists expire (`canExpire()`).
- `grouped()` splits records into the everyday lists and `archive`. The archive only shows at `#/archive`, never in the box's results.
- The one box saves and finds: `matches()` shows results while typing, and Enter always saves. When the text is going to a list, `options()` puts items from every list above them, and tapping one adds it with `capture(text, list, pick)`.
- The box is put away behind the quill button until it is needed: `pickUp()` opens and focuses it, `putAway()` closes it once it is empty and left, and `unfold()` plays the change between them. Focus the box with `pickUp()`, since it is not displayed while closed. Nothing opens it at launch, except text that came along.
- Screens: `turnPage()` slides the new screen in and moves a copy of the old one (`.was`) off. `leaving()` takes that copy before the draw, and `endTurn()` puts everything in order, also when the next turn starts early. Move only transforms and opacity here, so phones keep it smooth. Going back returns to the same scroll spot.
- Motion: `render()` draws the final page first, then `showChange()` compares it with the old one by the `data-r` names and plays the difference over it. A row that left stays in the page as an `inert` copy until it has closed. Give a new kind of row or section a `data-r`, unique within its parent. With motion off only the color flash is left.
- `look.js` runs before the first paint and puts `dark` and `still` on `<html>`, from Settings or else from the device. Style with those classes and check `look.still`, not the media queries. The choices are in `localStorage` as `look-mode` and `look-motion`, per device and not synced.
- Updates: the app opens from the cache, and `sw.js` compares `FILES` with the server on each launch and return. If any changed, `startAgain()` reloads before the first tap or once the app is hidden, never over `unfinished()` work. Wrap new async work that a reload would lose in `hold()`.
- Links: `item.text` keeps the full address and `pretty()` draws it as a name. `nameLinks()` asks the server for page titles after a sync and keeps them in `item.names`, where `''` means tried and none.
- Sharing: `shareList()` passes plain text to `navigator.share`, because a file would arrive in Messages and Notes as an attachment. `toShare()` picks what is open. Print is its own button under the list's three dots, since iOS may not offer it for text. The `beforeprint` handler builds the page (`.sheet-paper`), and if that event never comes, `printList()` says to print from Notes.
- Photos: an item with `photo` (its size), `thumb` (a small data URL) and `words` (the text in it). The JPEG is in its own IndexedDB, `fergit-photos`, and on the server as `data/photo-<id>.jpg`. `movePhotos()` sends and fetches them after a sync.
- A web page can't call Apple's text recognition. The photo sheet shows a real, selectable `<img>` so Live Text works on it, and the text is pasted into `words`.
- `api/index.php?do=add` takes a note, a photo or both from an Apple Shortcut or script and puts them in the Inbox. Its key starts with `add-` and can't read anything. Such a photo has `thumb: ''` until a device makes the preview in `movePhotos()`.
- `resolve()` decides where typed text goes. Seed records have fixed ids and `updated: 1` so synced copies always win.
- The IndexedDB name stays `remember`, the app's first name, so existing devices keep their lists.

## When changing things
- The icon is drawn in `logo/icon.svg`, with a smaller drawing in `logo/maskable.svg` for Android's crop. The PNGs are renders of them: `512`, `192` (rounded corners, clear outside), `apple` (180, square) and `maskable` (512, square). Render them again after an edit.
- Never name a folder `icons`: Apache keeps that address for its own pictures, so the files in it are not found on the host. One missing file in `FILES` also stops the offline copy and updates.
- Icons are Lucide's, vendored in `lucide.js`, which holds only the ones in use and says how to add one. Draw them with `icon(name)`, or `mark(type)` for a kind of list. `index.html` has two written out so the dock is complete at first paint, next to the quill, which is our own. Each section of Settings is a card made by `part(icon, title, ...)`. An icon has to tell something apart or show what a button does. The rows of choices in the dock have no room for more, and `e2e.py` checks that they fit.
- Add a new front end file to `FILES` in `sw.js`. There is no version to bump: devices compare the files themselves.
- Run `python3 tests/e2e.py` and `python3 tests/notify.py` (notifications).

## Not built yet
- Restock suggestions, from the times in the `check` records and `item.bought`
