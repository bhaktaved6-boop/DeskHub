# DeskHub

A see-through, full-screen desktop layer for Windows. It sits on your wallpaper, under all your app windows, and holds a clock, a calendar, a daily to-do list, a shortcuts drawer, automations and live-reloading plugins.

## Download
Get the latest version from the [Releases page](../../releases/latest):

- **Windows:** download `DeskHub-Setup.zip`, unzip it, and double-click **Install DeskHub.cmd**. Setup installs Python 3.12 if needed (it asks first), needs no admin rights, and adds DeskHub to the Start menu. Windows 10 or 11.
- **Android:** download `DeskHub.apk` on your phone and open it. Android asks you to allow installing apps from your browser. DeskHub then offers to be your home screen; you can switch back any time in Settings → Apps → Default apps.
## Run it
DeskHub starts with Windows. You can also start it from **DeskHub** in the Start menu, or run:

```powershell
pythonw "deskhub.pyw"
```

To see developer tools while you build plugins, add `--debug`. Only one copy runs at a time.

## Using it
- **Clock:** the clock floats on your wallpaper at the top left. The thin bar under the date shows how much of the day has passed.
- **Today and Upcoming:** these list the selected day's events and tasks, then the next 14 days.
- **Calendar:** click a day to select it. Click the month name to jump back to today.
- **Tell DeskHub:** the box above Today takes plain sentences and shows what it will do before you press Enter. Click it to see examples.
  - Calendar and tasks: `add dentist to my calendar Friday 3pm`, `remind me to pay tuition Jan 5`, `add stretch to my tasks every day`.
  - Monthly: `add pay rent to my tasks on the 1st of every month`, `add club meeting to my calendar every month on the 5th at 6pm`. Items are made a year ahead. Deleting one asks whether to remove only that month or all later ones too.
  - Weekly: `add gym to my calendar every Tuesday and Thursday at 5pm`, `add take out trash to my tasks every Monday`, `add standup to my calendar every weekday at 9am starting Jan 12`. These are also made a year ahead and delete the same way. A missed weekly task moves to today only until its next one arrives.
  - Changing things: `move dentist to 4pm`, `move gym from Friday to Monday`, `rename gym to yoga`, `delete gym on Friday`. If more than one item fits, DeskHub lists them so you can pick one. Deleting a daily task stops it repeating.
  - Plugins: `add Spotify $11.99 a month to my subscriptions, renews Jan 3`, `note: ask about the lab`, `add MATH 152 to my classes in BLOC 164`, `log 30 minutes of MATH 151`, `start a 45 minute focus session`, `pin FAFSA as my deadline`, `set the weather to Austin`.
  - Looser wording: add your own Anthropic API key in Settings → *Looser wording with Claude*. When the box doesn't understand a sentence, Enter asks Claude what it means, shows the answer, and a second Enter goes ahead. Each question costs a little on your Anthropic account. Only that sentence, the date and time, and the list of phrases DeskHub knows are sent.
  - "My calendar" is DeskHub's own calendar. Connect the **Google Calendar** card to send events there too.
- **Add box:** type `Buy milk` to add a task. Type `3pm Dentist` or `14:30 Standup` to add an event.
- **Task tools:** ↻ makes a task repeat every day, and ✕ deletes it. Unfinished tasks move to today. Tasks past their due date are tagged **overdue**.
- **App search:** the 🔍 button on the dock opens a search bar over a blurred background. Type part of a name, like `chr` or `spot`, and press Enter to open the top match. ↑ and ↓ pick another match. Esc, or a click outside the bar, closes it.
- **Shortcuts drawer:** the **Shortcuts** button on the dock, or `Ctrl+Shift+Space` from anywhere, opens the launcher. Type to search, and press Enter to open the first match.
  - Everything that was on your desktop is now in `shortcuts/`. New desktop shortcuts move there on their own.
  - Make subfolders such as `Games` or `Work` to group the drawer.
  - **Pinned** shortcuts are ones you add by hand. Right-click one to edit it.
  - Settings → *Put shortcuts back on the desktop* undoes all of this.
- **Automations:** each automation runs steps at a set time, every N minutes, or when DeskHub starts. A step can open something, run a shortcut, notify you, add a task, run a command, or call a plugin action.
- **Glass:** Settings has a slider for how much of the wallpaper shows through the cards, plus accent colors. The rainbow circle opens a color wheel for any color, and the picture circle matches your wallpaper.

## Letting Claude update it
Claude and any script can push tasks with due dates, and events, into DeskHub through `deskhub_cli.py`. That script drops JSON into `data/inbox/`, and DeskHub merges it within a second.

```powershell
python deskhub_cli.py task "Finish lab report" --due 2027-01-22 --id my-1
python deskhub_cli.py event "Dentist" --date 2027-01-23 --time 15:00 --id my-2
python deskhub_cli.py done my-1
python deskhub_cli.py list
```

For batches, write a JSON file and run `python deskhub_cli.py sync payload.json`:

```json
{"source": "claude",
 "tasks":  [{"id": "mail-18c2", "text": "Pay tuition", "due": "2027-01-28"}],
 "events": [{"id": "cal-xyz", "text": "Team sync", "date": "2027-01-22", "time": "10:00"}],
 "subscriptions": [{"name": "Music", "price": 11, "cycle": "month", "next": "2027-02-03"}],
 "remove": ["cal-old-1"]}
```

Give every item a stable `id`, so sending it again updates it instead of adding a copy.

## Plugins
Each folder inside `plugins/` is one plugin. **Plugins reload while DeskHub is running.** When you save a file, it reloads within about a second. Edits to `ui/` reload the window too. Only changes to `deskhub.pyw` itself need **Settings → Restart**.

```
plugins/my-plugin/
  manifest.json   {"name": "...", "description": "...", "icon": "🔌", "version": "1.0", "column": "right"}
                  column: "left", "right", or "clock" (a small pill in the row under the clock)
  widget.js       optional: a card shown on the widget
  widget.css      optional: styles for that card
  plugin.py       optional: Python code that runs in the background
```

### widget.js
```js
DeskHub.widget({
  title: true,                 // set false to hide the card header
  async render(el, ctx) {
    el.innerHTML = "<button>Hi</button>";
    el.querySelector("button").onclick = () => ctx.toast("Hello!");
  },
  destroy(ctx) {}              // optional, called before a reload
});
```
`ctx` gives the widget these functions:
- `ctx.call(action, args)`: calls an action defined in your `plugin.py`.
- `ctx.storage.get()` and `ctx.storage.set(obj)`: data that stays saved for this plugin.
- `ctx.toast(text)` and `ctx.notify(text)`: show a message inside the app, or a Windows notification.
- `ctx.addTodo(text, date?)`, `ctx.todos(date?)` and `ctx.events(date?)`: add or read tasks and events.
- `ctx.open(pathOrUrl)`: opens a file, folder, app or link.
- `ctx.every(ms, fn)`: runs `fn` on a timer that is cleared on reload.
- `ctx.on(event, fn)`: receives events sent by `hub.emit` in Python.
- `ctx.action(name, fn, label)`: adds a step that automations can use.
- `ctx.command({ examples, parse(text, { splitDate }) })`: teaches the Tell DeskHub box a phrase. `parse` returns `null` (not mine), `{ error }`, or `{ text, when?, run() }`. Only `run` may change anything, because `parse` runs on every keystroke. Check `if (ctx.command)` first, since older phone versions don't have it.
- `ctx.peer(id).storage()` and `ctx.peer(id).call(action, args)`: read another plugin's saved data, or call its `plugin.py`.
- `ctx.modal(html, bind)` and `ctx.closeModal()`: show a dialog. `bind(el)` wires up its buttons.
- `ctx.hide(true|false)`: hide or show this plugin's card, for example when there is nothing to show.

Plugin actions whose label starts with `_` are internal: widgets can call them, but they don't appear as automation steps.

### plugin.py
```python
def setup(hub):
    hub.action("hello", lambda args: {"msg": "hi"}, label="Say hello")  # callable from widget + automations
    hub.every(60, lambda: None)      # background job every 60 s
    # hub.notify(text), hub.toast(text), hub.add_todo(text), hub.emit(event, data)
    # hub.storage (dict) + hub.save(), hub.log(...)

def teardown():                       # optional, runs before reload
    pass
```

### Included plugins
- **Focus Timer:** a Pomodoro-style timer that logs each session against the class you pick. It shows your study streak and this week's time per class. Automations can start it with the "Start a focus session" action.
- **Weather** (pill): the temperature, today's high and low, and a rain heads-up from Open-Meteo. Click it to change the city.
- **Next class** (pill): your next class, its room, and when to leave. It reads class events (names like `MATH-151-569`) that the daily sync copies from the Schedule calendar. Click it to set rooms and walk time, or to add classes by hand.
- **Big deadline** (pill): a countdown to your most important due date. Click it to pin a different one.
- **Now playing** (pill): play, pause and skip for whatever Windows is playing. It needs the `winrt-*` packages listed in its `plugin.py`.
- **Clipboard:** the last 10 bits of text you copied; click one to copy it again. It is kept in memory only, and it skips copies that password managers mark as private.
- **Games:** upcoming banners, updates and pity for the games you play. Copy `plugins/games/games.example.json` to `games.json` and fill it in, or have Claude keep it updated.
- **Google Calendar:** sends events you add in DeskHub to your main Google Calendar, and keeps later edits and deletions in step. The card walks you through a one-time setup with a small script in your own Google account.
  - It sends your own events only, not ones that came from Canvas or the daily sync. Events added on the phone go out after the phone syncs with the PC.
  - Events have no end time in DeskHub, so they last an hour in Google unless you typed a range like `3-5pm`.
  - When a sync reads these events back from Google, DeskHub recognises them by the Google event id inside the item's `id`, so use ids like `gcal-<event id>`. A matching title, date and time is also treated as the same event. Changes made in Google are copied onto the event you already have.
  - The link and key are encrypted in `data/google_calendar.json`. To cut off access, delete the script at script.google.com.
- **System:** shows CPU, memory, disk and battery use. It warns you about low battery and offers a "Clean temp files" action for automations.
- **Quick Notes:** a scratchpad that saves on its own.

Your data is stored in `data/state.json` and `data/plugin_data.json`. Errors are logged to `data/deskhub.log`.

## Backups
`drive_sync.py` copies DeskHub to Google Drive (it needs Google Drive for desktop, and a scheduled Windows task to run it). On its first run each day it also saves your tasks, events, automations, notes, plugin data and settings to **My Drive → DeskHub Backups**, and keeps the last 30 days.

- **Never backed up:** the Canvas connection, the phone pairing code, and any saved plugin value with a name like `token` or `password`. If you write a plugin that signs in to something, use a name like that.
- **Restore:** quit DeskHub (Settings → Quit DeskHub), then run the commands below in the DeskHub folder. The data it replaces is kept in `data\before-restore-…`, and this PC's Canvas connection and pairing code stay as they are.
- **Your phone:** after a restore, the next phone sync applies the same change there, so items newer than the backup are removed from the phone too.

```powershell
python drive_sync.py backups
python drive_sync.py restore 2027-01-22
```

## DeskHub for Android

`android/` builds DeskHub as an Android home screen that runs the same interface and plugins, and syncs with this PC over home Wi-Fi.

- **Build:** `python android\build.py` makes `android\build\DeskHub.apk` (needs the JDK and Android SDK under `%USERPROFILE%\Android`). `--install` also installs it on a phone connected over USB with USB debugging on.
- **Phone-only code:** `android/src` (Java) and `android/web` (`bridge.js` stands in for the Python side; `phone.css` is the phone layout). Everything else is copied from `ui/` and `plugins/` at build time, so rebuild after changing them. After the first sync the phone also picks up plugin changes from the PC by itself.
- **Sync:** `phone_sync.py` serves port 8765 on the PC; every request needs the pairing code shown in Settings → Phone sync. Tasks, events, routines and the data of a few plugins (`SYNC_PLUGINS`) sync; settings, automations and pins stay per device. Keys starting with `_` in plugin data never leave the device. The Canvas token never leaves the PC.
- **Claude key:** each device has its own. The PC encrypts it in `data/claude.json` for your Windows account; the phone keeps it in the app's private storage, outside Android backups. It never syncs.
- **Not on the phone:** Canvas (its items arrive as synced tasks), the Google Calendar card (the PC sends the phone's events), clipboard history, and running commands.

## Installing on another PC

`python make_installer.py` makes `dist\DeskHub-Setup.zip`. On the other PC, unzip it and double-click **Install DeskHub.cmd**.

- **What setup does:** finds Python 3.10+ (or offers to install Python 3.12 with winget), copies DeskHub to `%USERPROFILE%\DeskHub`, installs the libraries in `setup\requirements.txt` into a private `.venv` there, and adds Start menu, sign-in and Settings > Apps entries. No admin rights needed.
- **Updating:** run a newer setup the same way. `data\` and `shortcuts\` are never in the package, so they're kept.
- **Uninstalling:** Start menu > Uninstall DeskHub. It puts collected shortcuts back on the desktop and shows desktop icons again; deleting the folder (and its data) is optional.
- **Not packaged:** `data\` (tasks, settings, Canvas connection, phone pairing code), `shortcuts\` and `android\`.
- **Testing setup on this PC:** use `-NoShortcuts` and a scratch `-Dir`, or it replaces this PC's own Start menu and sign-in entries.
