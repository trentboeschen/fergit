# Fergit

Fast lists of things to remember. A single-user, offline-first PWA with a small PHP and SQLite sync server that runs on ordinary shared hosting.

- **Checklists** start fresh every time ("heading out"), with one-off extras.
- **Ideas** collect under a person or event, and resurface as its date gets close.
- **Shopping** lists keep everything you buy at a store, with what you check most often at the top.
- **Vehicles** keep a history of oil changes, tire rotations and other service, with the mileage and a reminder for the next one.

Type `milk, eggs, bread` to add three things, or `gift sam: headphones` to file an idea for Sam.

Lists can sit in a category, such as Shopping > Costco. Set it when you make a list, or from the three dots on the list. A category disappears when its last list leaves.

On a shopping list, tick what you need, then tap To get for only those and check them off as you go. Every check-off is saved as its own record with its time, so the order covers all time and all your devices. Unticking on the same day takes that back.

Tap + on a ticked item to get more than one, or type `milk x2`. The quantity stays with the item for next time. Any item's quantity can also be set from its three dots.

Make one Vehicle list for each car. Tap Oil change, Tire rotation or General maintenance, enter the mileage and save. Oil changes and tire rotations get a reminder six months on, which you can change or turn off. Under Also done, tick anything else from the same visit, such as a cabin air filter. A service shows on the home screen from four weeks before its reminder until you record the next one. To be told on the day too, turn on notifications. To see when something was last done, type it in the box, such as `cabin`. Anything you type and save on the list itself is something to do.

While you type on a list, things already on any of your lists show up to add with a tap. The same works after a list's name (`costco: cof`) or with its chip picked.

The same box finds things. Matches show as you type, tap one to open it, or press Enter to save what you typed. On a keyboard, just start typing; arrows pick a match and Escape clears.

A new note in the Inbox is for today: it moves to the archive at 4 the next morning. Tap Keep after saving to make it stay. While typing, tap the Today chip for a few days, a week or a date. To change it later, tap the three dots on the note. Ideas and photos stay unless you give them a day, and so does anything sent by a Shortcut or script.

The share button on a list opens your device's share options with what is still open on it: what to get, what is left on a checklist, the ideas not yet done, or a vehicle's service history. Send it in Messages or save it to Notes. To print it, tap the three dots, then Print. Where a browser has no share options, the list is copied instead.

Nothing is deleted. Notes you check off, archive or let expire go to Settings > Open archive, where you can find and restore them. They don't show up anywhere else.

Pasted links show as readable names. Each one gets a name from its address straight away, then the page's own title if your server can read it. Tap the name to open the link, or the rest of the row to check it off.

Tap the camera to take or choose photos. Anything already typed becomes the note. Photos are saved as JPEGs of up to 2000 pixels, without the camera's location data.

To keep the text in a photo on iPhone, iPad or Mac, open the photo, select its text, copy it, and tap Paste text. Then you can find the photo by it.

To do it in one go, make the Apple Shortcut described in Settings > Set up the Shortcut. It takes a photo, reads the text and saves both to the Inbox, without opening the app. Scripts can use the same address: `curl -F text='Call Sam' 'ADDRESS'`.

Fergit follows your device for light or dark and for reduced motion. To force either one, use Settings > Look and motion. The choice applies to that device only.

To get notifications, open Settings > Notifications on each device that should have them, tap Turn on and pick a time of day. Everything with a date then notifies on its day: a note on the last day it shows, an idea list on its date, and a vehicle on its reminder date. More than three on one day arrive as one. To turn off a single one, untick "Notify me that day" where its date is set. A note you write for today after that time doesn't notify. On iPhone and iPad this needs iOS 16.4 or later and the app on the Home Screen.

## Setup

You need PHP 7.4 or newer with `pdo_sqlite`, and HTTPS. Page titles for links also need `curl` and `mbstring`, which most hosts have.

1. Copy `config.sample.php` to `config.php` and set your own code, 12 or more characters.
2. Upload everything except `.git`, `tests` and the `.md` files. Include the hidden file `data/.htaccess`.
3. Visit `api/index.php`. It says the server is running, or what to fix. If the data folder isn't writable, set its permissions to 755, or 775 if that isn't enough.
4. Visit `data/.htaccess`. You should get an error page. If you see text, ask your host about `.htaccess` support.
5. Open the app, go to Settings, and pair with your code. Pair other devices from Settings > Pair another device.
6. For notifications, add a cron job that runs every five minutes. Settings > Notifications shows the line for your host once they are turned on: `*/5 * * * * php /path/to/fergit/api/cron.php`. PHP also needs `openssl` and `curl`, and the host has to allow connections to the push services, such as `*.push.apple.com`. If your host has more than one PHP, use the full path to the one with `pdo_sqlite`. Cron has to run as the user that owns the `data` folder.

On iPhone or iPad, add the app to the Home Screen first and pair inside it. Safari and the installed app store things separately.

## Updating

Upload the new files, but keep your own `config.php` and `data` folder. Each device looks for changed files in the background when you open the app or come back to it. It switches to them by itself, before your first tap or once you leave the app, so it never interrupts you.

## Backups

`data` holds the live database (`db-*.sqlite`) and 14 daily copies (`backup-*.sqlite`), made on days you use the app. To restore one, delete the `db-` file and rename the backup to start with `db-`. Changes your devices already hold will sync back on top, so to undo a mistake, import an exported file in Settings instead.

Photos are single files, `data/photo-*.jpg`. They aren't in the daily copies or in exported files, so copy them yourself if you want a second copy. Archived photos are kept. Only a photo you added and then undid is removed, 30 days later.

## Tests

`pip install playwright && playwright install chromium`, then `python3 tests/e2e.py` and `python3 tests/notify.py`. Each runs against a temporary copy with its own PHP server, so they can run at the same time.

`qrcode.js` is [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase, MIT licence.

`lucide.js` holds the icons, from [Lucide](https://lucide.dev), ISC licence (some are MIT, from Feather). The full notice is in the file.
