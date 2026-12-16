# WCO JFB Night Shift Calculator

Calculating night shifts means keeping track of multiple allowances across different shift types, distances, and schedules — and doing that mental arithmetic at the end of a long period is tedious and error-prone.

The **WCO JFB Night Shift Calculator** is a tool built by L/Cpl. R. Marshall for the Portland Division and any other JFB personnel to calculate their night shift allowances quickly and accurately. Instead of manually tallying up your SP1, SP2, Meal, and Taxi allowance, you log your shifts on the calendar and the app does the rest — giving you a clear breakdown, a live running total, snapshot history, and reconciliation against your pay slip.

**New here?** The [welcome guide](https://ripponmarshall-netizen.github.io/night-shift-calculator/welcome.html) shows what the app does and how to start, screen by screen. **Open the app:** <https://ripponmarshall-netizen.github.io/night-shift-calculator/> · **Android:** [download the latest APK](https://github.com/ripponmarshall-netizen/night-shift-calculator/releases/latest/download/NightShiftCalculator.apk).

![The app in the dark theme: Home, the calendar, the shift breakdown and History](screens/og.jpg)

---

## Welcome page (`welcome.html`)

A one-page guide for anyone deciding whether to use the app, or setting it up for the first time. It sits beside the app at `welcome.html` and uses the app's own `styles.css`, so it matches the app in both themes (it follows the phone's light or dark setting, and so do its screenshots).

It's kept short (about five phone screens): the detail lives in folds and in the app's own About.

- **Hero:** what it does, Open the app, and Free · Works offline · No account needed · Optional sign-in to save online.
- **What it works out:** allowances, base pay, overtime ×1.5, holiday ×2, extra shifts, after tax, one line each.
- **Take a look:** eight screenshots that swipe sideways on a phone (a grid on a computer).
- **Put it on your phone** (`#install`, linked from About): iPhone, Android (APK or Chrome) and computer.
- **Get started:** six short steps: three questions, fix the days that were different, read your pay, save it and check your pay slip, Save online (optional), the whole watch (optional).
- **Reference and questions**, all folded: what each calendar label means (`#labels`), how the pay is worked out (`#rules`, rates left to the app so the page never goes out of date), official?, where data is kept, changing phones, two phones, rotation changed (partway through included), overtime vs extra shifts, holidays, wrong numbers. A link to `#labels` or `#rules` opens its fold.
- The disclaimers sit in the footer, with **Share with your watch** (the phone's share sheet, or copy the link) just above.
- Shared links show a preview card (`screens/og.jpg`); the app's own link shows it too (`index.html`'s Open Graph tags).

In the app, **About** opens with a link to it, **Share the app** (sends the welcome page), **Install on a phone**, and new **Get it on your phone** and **Common questions** topics. Home's first-run card lists what the app gives and links to it, and every footer has **Welcome guide**. The manifest carries the same screenshots, which Android shows when installing.

### Screenshots

`screens/dark` and `screens/light` hold the screenshots (WebP, 600px wide; `wide.webp` is an iPad in landscape), and `screens/og.jpg` the preview card. They're made from the real app with made-up example data (a rotation with extra shifts and a leave day, three saved periods, a watch of four):

```bash
node scripts/screenshots.js
```

It needs Playwright and Chromium, and serves the app from the repo with no server. Where unpkg can't be reached, set `NSC_LIBS` to a folder holding the pinned Babel script (`babel.min.js`); React is already in `vendor/`. Re-run it after a visible change to a screen, then bump `CACHE` in `sw.js`.

---

## What It Calculates

- **SP1** — your 3PM shift allowance
- **SP2** — your 10PM shift allowance
- **Meal** — meal allowance based on shifts worked
- **Taxi** — transport allowance based on distance and shift count (with same-day 3PM+10PM auto-deduction)
- **Base pay** — Monthly Basic + Compulsory Assignment
- **Extra hours** — overtime over the 173.33h threshold (×1.5) and holiday pay (×2)
  - **Holiday pay** covers every hour worked on a public holiday, the rotation's regular shift included (not just a second shift that day). A 10PM crosses midnight, so each part goes by the day it falls on: its 2h before midnight by its own day, its 7h after by the next day. A 10PM the night before a holiday earns 7h of holiday pay; a 10PM on a holiday followed by an ordinary day earns 2h. A 10PM with its hours changed counts from its 10PM start: the first 2h (or all of a shorter shift) before midnight, the rest after, so in at 10PM and out at 3AM is 2h + 3h. Holiday hours are left out of the overtime count.
  - **Count overtime in hours or minutes** (Settings → Rates). _Hours_ (the default) uses decimal hours (6.5h). _Minutes_ counts every shift to the whole minute, takes the threshold as whole minutes (173.33h is 173h 20m), pays overtime per minute (hourly rate ÷ 60 × 1.5) and shows time as hours and minutes everywhere. A saved result keeps the unit it was worked out in.
  - **Time worked** on a shift is typed as hours and minutes in the day editor (two boxes, e.g. 6h 40m), whichever unit overtime is counted in. Leave both blank for the standard hours, shown greyed in the boxes.
  - **Extra shifts** (overtime shifts: outside a saved rotation, or marked overtime by hand) are listed on their own with their time in hours and minutes, per shift type and in all, apart from the overtime figure. Their time is already part of total hours, so it's never paid on top.
  - **Overtime shift** (day editor, under each ticked shift) says whether a shift is an overtime (extra) shift. It starts from the saved rotation: a shift the rotation doesn't call for is overtime. Switch it off for a shift outside the rotation that isn't overtime (or on, for one that is, with or without a rotation); switching back to the rotation's answer clears the choice. It changes how the shift is shown (pink `+` chip, Extra shifts list, the record sheet's Overtime section), never the pay: overtime pay is still the time over the threshold.
- **Straight Day** — an 8:30AM to 4:30PM day shift (8h), shown as a teal **SD** chip. Like a 7AM it earns no SP1, SP2, meal or taxi; its hours count toward total hours, overtime and holiday pay (×2 on a public holiday). It's never on the rotation, so with a rotation saved it starts as an overtime shift; switch that off in the day if it isn't. Its hours overlap a 7AM's (to 3PM) and a 3PM's (from 3PM), so the day editor won't keep it on the same day as either: ticking one takes the other off, with Undo.
  - **Overtime after a Straight Day** is typed as hours and minutes under the shift (**Overtime after 4:30PM**). It adds to the day's hours (so to overtime over the threshold) and is listed on its own as time, not paid again on top. On a public holiday it's holiday time instead, split at midnight like a 10PM: up to 7h 30m by the Straight Day's date, the rest by the next day. At most 16h, so the shift and its overtime stay within a day. With a 10PM the same day it ends by 10PM, so at most 5h 30m. None counts while the Straight Day is on leave or given away.
- **Leave & duties** — mark any shift as vacation, departmental or sick leave, time off, orderly duty, or one side of a shift swap:
  - **Leave** (VL, DL, SL, TO) keeps the shift's hours as ordinary hours (total and overtime; never holiday ×2, even on a public holiday) but drops its SP1, SP2, meal and taxi.
  - **Exchange leave** (EXL): someone else covers your shift. It loses all its hours and allowances, as if it weren't worked (it also never counts as an extra shift or earns holiday pay).
  - **Orderly duty** (ORD) and **Exchange for** (EXF, covering someone else's shift) are paid as normal shifts and only recorded.
- **Shift breakdown** — every shift the pay was worked out from, so it can be checked line by line:
  - **Per shift type** (7AM, 3PM, 10PM, Straight Day, and overtime after a Straight Day): how many, how many of them were **extra** (overtime) shifts and their time, total time, holiday time, leave and short shifts, and the allowances they earned. A `+1` beside a count is how many of those were extra; they're already in the count. Three figures sit above it (regular shifts and time, extra shifts and time, holiday time); tap one to open **Every shift** on just those shifts. A bar shows where the time went.
  - **Extra shifts** (under the Total row): a second total, of the extra (overtime) shifts alone: how many (a counter that shows 0 when there are none), their time, the allowances they earned, and which shift types they were. They're already inside the Total row above, so it's a closer look, not more pay. Overtime after a Straight Day isn't a shift and keeps its own row. Copy summary lists the same total.
  - **Every shift** (folded away under the table): date, when it ran (from its usual start for as long as it ran, so a 10PM cut short reads 10PM–3AM), its hours, holiday time, duty, and the SP1, SP2, meal and taxi it earned. A day with both a 3PM and a 10PM shows no taxi on either. Filter it to extra, holiday, or leave and swaps; tap a shift to change its day.
  - It is read from a shift log the engine keeps as it works out the pay (`totals.shifts`), and adds up exactly to the totals (`calc.test.js` checks this on hundreds of random periods). Home, a watch member's page and every saved result show it; Copy summary lists it as text; the History PNG lists each shift type and each extra shift. A period saved before 3.29 has no log: its save button offers **Save changes** to add one.
- **Estimated net** — JM tax model (NIS, NHT, Education Tax, PAYE bands, optional pension). Meal and taxi allowances are tax-free, so deductions are worked out on the rest of the gross

---

## App Architecture

The app is a single-page PWA built with React 18 (the 18.3.1 production build, kept in `vendor/` and checked by its SRI hash) and plain `.jsx` files, with no build step to run by hand: the JSX is compiled ahead of time by a GitHub Action, or by the browser itself, once. A small loader at the end of `index.html` reads the `.jsx` files (from the service worker's cache once installed), hashes them, and looks for code it compiled from exactly those files before, kept in Cache Storage (`nsc-compiled`). If it finds it, it runs it straight away and never downloads Babel. If not (the first launch, or the first after an update), it loads Babel-standalone, compiles the files for Safari 14+ and current browsers, runs them, and keeps the result for next time. That skipped compile is most of a launch: relaunching went from about 2.1s to about 0.13s in desktop Chromium, and from about 8s to about 0.5s with the CPU slowed 4×. Each file still runs as its own script, in the order of `FILES` in the loader, so one file's top-level names are visible to the next exactly as before. Change the compiler settings and you must change `COMPILER` next to them, so phones don't keep code compiled the old way.

The first launch after an update doesn't need Babel either, once the **Compile** workflow (`.github/workflows/compile.yml`) has run: on every push to `main` that touches a `.jsx` file or the loader, it runs `scripts/compile.js`, which reads `FILES`, the compiler settings and the hash straight out of `index.html`, compiles with the same pinned Babel (`@babel/standalone` 7.29.0, a dev dependency) and commits `app.compiled.json`. The loader fetches that file on a miss and uses it only if its key is the hash of the `.jsx` files it just read, so a stale or missing file just means Babel as before. A cold launch with it took about 0.15s against about 0.95s compiling in the browser (desktop Chromium). The service worker keeps it network-first, like the page.

Speed, beyond the launch:

- Money, hours and dates go through cached `Intl` formatters (`numFmt`, `fmtDate` in `helpers.jsx`): about 45× cheaper per figure than `toLocaleString` with options, with identical output (`calc.test.js` checks thousands of values against it).
- The screens are memoised, and `App` hands them stable handlers (`useHandlers`), so ticking a shift or typing a rate doesn't re-render screens that aren't on show.
- A figure counts up only in a screen's first 1.5 seconds (`countUp` in `components.jsx`); after that it moves straight from the old value to the new one, writing each frame into its own text node without re-rendering React. Cards, pills and calendar days rise in on a screen's first visit only: going back to a screen settles them at once (`settleEntrances` in `app.jsx`).
- Settings and Your monthly pay show each keystroke at once but reach the totals once typing pauses (`usePauseCommit`), so typing a rate doesn't work out every total per digit.

Feel:

- Changing tab or pay period is a View Transition (`withTransition` in `components.jsx`, CSS at the end of `styles.css`): the old page fades out as it starts to move, then the new one slides in from the side it's on (the next tab or period from the right). The status strip, header and tab bar stay put. Without View Transitions, with reduced motion, or while the app opens, it's an instant change.
- Swipe the pay card (the period and the total) sideways to step the pay period (`useSwipePeriod`): it follows the finger, and past a threshold or on a flick it hands over to the period's transition from where the finger left it. Up-and-down drags stay the page's scroll, and drags from the screen's edges are left to the phone.
- Ticking a shift, adding one and saving to History tick the phone (`tick` / `<Haptic />`): `navigator.vibrate` on Android; on iPhone, Safari's native switch (`<input type=checkbox switch>`), which clicks when a real tap toggles it, laid invisibly over the button. A click from script doesn't count on current iOS, so a swipe has no tick on iPhone. Apple doesn't document this route; it's the one the `ios-haptics` library uses.
- A tap on an empty day on Home's calendar opens **Add a shift** (`QuickAddSheet` in `modals.jsx`): one more tap adds 7AM, 3PM, 10PM or Straight Day, marked extra where the rotation has the day off or another shift, with Undo. **More options** opens the full day editor.

`index.html` applies the saved theme before first paint and shows a loading screen while the app starts: the app icon floats in 3D, taken apart into layers (a tile with a little thickness, then the ring, hands and dot hanging in front of it), rocking slowly so the layers slide against each other, while the ring runs round as the loading arc and faint rings drift up out of the distance. Every part is its own layer animated by transform, so the GPU keeps it moving while the main thread is busy. Once the app mounts, the icon turns to face you (taken over from wherever the rock has it, on a spring), its layers click down onto the tile, the arc closes into the ring and the hands wind to the hour. Then it opens into the app the way iOS opens an app from its icon: the app is drawn inside a rounded window that starts as the icon's tile and grows to fill the screen on a spring, the page scaled to the window's width, while the screen behind zooms in slightly and dims, as the Home Screen does. In the first frame the 3D icon is swapped for a flat copy inside the window, so nothing jumps; its clock is gone before the window is half grown and the tile clears a frame or two after, so nothing is ever seen through anything else for long. The window's size, place, scale and corners are worked out frame by frame from one spring and run as one Web Animation, so the corners can't fall out of step with the page. The tab bar rises as the window lands. With reduced motion it's a plain fade.

Since iOS 26, Safari and Home Screen apps ignore `theme-color` and colour the status bar from a fixed, full-width, opaque layer along the top of the screen, laying a soft blur there when they find none. `index.html` (and `welcome.html`) give them one: `.nsc-statusbar`, a plain strip the page's colour under the status bar and Dynamic Island, kept in step with the theme by `app.jsx`. The sticky header alone didn't reliably count, and the blur smeared its logo and title.

Motion across the app runs on damped springs: `styles.css` defines `--ease-bouncy`, `--ease-snappy`, `--ease-soft` and `--ease-wobbly`, CSS `linear()` easings sampled from a spring simulation (with a cubic-bezier fallback for older browsers), so pills, chevrons, ticks, dialogs and cards overshoot and settle like real objects. Bottom sheets can be pulled down to close; a flick flies them off at the finger's speed and a short pull springs back (`useSheetDrag` / `springTo` in `components.jsx`).

On an iPad (from 744px wide, an iPad mini held upright) the screens go two columns, each as wide as a phone: Home puts the result and pay settings beside the calendar, Watch the watch calendar beside the people and totals (a person's page: their calendar beside their details and pay), and History the year to date beside the saved periods. On a screen tall enough, the calendar (or year to date) stays pinned while the other column scrolls. Phones keep the single column. The layout lives in `styles.css` (`.nsc-page`, `.nsc-split`, `.has-side`).

| File                       | Purpose                                                                                                                                                                                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.html`               | App shell, script loaders, service-worker registration                                                                                                                                                                                                                                              |
| `styles.css`               | Theme tokens (dark + light), typography, base reset                                                                                                                                                                                                                                                 |
| `helpers.jsx`              | Date utilities, JM holidays (Easter computus), aggregate engine, JM tax model, rate history, templates, iCal export, storage                                                                                                                                                                        |
| `components.jsx`           | Shared primitives (Card, SegToggle, buttons, ModalFrame, PeriodNav, ChoiceCard, AnimatedNumber, SplitBar, chart cursor, animated list rows), toasts with Undo, confirm, footer, view transitions, haptics, period swipe, pause-commit                                                               |
| `modals.jsx`               | Day editor, Add a shift (quick add for an empty day), Settings (rates/tax/past rates/theme/backup, saved as you type), Auto-fill                                                                                                                                                                    |
| `templates.jsx`            | Saved-week templates (save / apply / delete)                                                                                                                                                                                                                                                        |
| `calendar.jsx`             | Period calendar with labelled shift chips, rotation off days, extra-shift colour, long-press copy/paste, holiday chips; Home's version folds shut                                                                                                                                                   |
| `breakdown.jsx`            | Shift breakdown: per shift type (shifts, extra, time, allowances), an Extra shifts total, tappable figures, a bar of where the time went, and every shift with its times, hours, holiday time and allowances                                                                                        |
| `summary.jsx`              | Home's pay card: estimated total, after-tax fold, fold-out Allowances / Base pay / Extra hours / Leave & duties rows, math popovers                                                                                                                                                                 |
| `share.jsx`                | Snapshot detail rendered to a shareable canvas (PNG download + clipboard copy)                                                                                                                                                                                                                      |
| `reconcile.jsx`            | Pay-slip variance modal against any snapshot                                                                                                                                                                                                                                                        |
| `ytd.jsx`                  | Year-to-date dashboard (count-up totals, hours, OT, holiday, extra shifts, monthly columns with readout, composition bar)                                                                                                                                                                           |
| `snapshots.jsx`            | Snapshot history list, scrubbable trend line, deltas, detail view                                                                                                                                                                                                                                   |
| `home.jsx`                 | Home page: pay card, foldable calendar, pay settings (taxi, monthly pay, roster check), 3-step setup, one-tap rotation fill for a new period                                                                                                                                                        |
| `crew.jsx`                 | Watch tab: several people on the same shift — shared watch calendar, per-person days/pay/taxi, watch totals, copy summary and CSV export                                                                                                                                                            |
| `crewdoc.jsx`              | Watch as Word record sheets (.docx): one JFB Regular and Overtime Record Sheet per person, built in the browser with no library                                                                                                                                                                     |
| `cloud.jsx`                | Save online: Neon Auth and Data API calls, this device's link to the online copy, and the sync rules (`syncPlan`). Plain JS, so `calc.test.js` loads it                                                                                                                                             |
| `account.jsx`              | Save online screens: `useCloudSync` (keeps the app and the online copy in step), the header cloud, the card in Settings → Backup, the sign-in sheet and the "which copy to keep" choice                                                                                                             |
| `neon/app_state.sql`       | The Neon table behind Save online, with its row-level security, grants and the settings the branch needs                                                                                                                                                                                            |
| `reminders.jsx`            | Shift reminders: `useShiftReminders` (permission, push subscription, keeping the online list in step) and its card in Settings → Backup                                                                                                                                                             |
| `neon/shift_reminders.sql` | The Neon tables and functions behind shift reminders (`sync_shift_reminders`, `stop_shift_reminders`), locked to the owner                                                                                                                                                                          |
| `neon/reminders/`          | The `reminders` Neon Function that sends them (`index.mjs`: Web Push and VAPID with `node:crypto`, no dependencies) and its tests (`test.mjs`)                                                                                                                                                      |
| `app.jsx`                  | Root component — state, persistence, 3-tab taskbar with floating total, header, About guide, two-column iPad and desktop layout                                                                                                                                                                     |
| `sw.js`                    | Service worker: precaches app files, `vendor/` React and `app.compiled.json` so the app starts offline; keeps the pinned Babel script in its own cache (`nsc-cdn`) that survives app updates; pages and `app.compiled.json` are network-first but use the saved copy if the network takes over 1.2s |
| `vendor/`                  | React and ReactDOM 18.3.1 production builds, byte for byte as published (the SRI hashes in `index.html` check them)                                                                                                                                                                                 |
| `app.compiled.json`        | The `.jsx` files compiled ahead of time, made by the Compile workflow on `main`. Don't edit it, or change it in a pull request                                                                                                                                                                      |
| `scripts/compile.js`       | Writes `app.compiled.json` the way the loader in `index.html` would compile (`--check` only reports whether it's up to date)                                                                                                                                                                        |
| `manifest.json`            | PWA manifest (PNG icons first, SVG after); `apple-touch-icon.png` is the iPhone Home Screen icon (iOS only takes a PNG)                                                                                                                                                                             |
| `calc.test.js`             | Standalone math sanity tests (run via `node calc.test.js`)                                                                                                                                                                                                                                          |
| `welcome.html`             | Welcome page: what the app does and how to start, with screenshots, install steps, the calendar key, pay rules, questions and disclaimers                                                                                                                                                           |
| `screens/`                 | Screenshots of the app (dark and light, WebP) for the welcome page and manifest, and `og.jpg` for link previews                                                                                                                                                                                     |
| `scripts/screenshots.js`   | Makes the screenshots in `screens/` and the link-preview card from the real app (see Welcome page)                                                                                                                                                                                                  |

State persists in `localStorage` under `nsc:v3`. Nothing leaves the device unless the person signs in to **Save online** (below); this device's link to the online copy is kept apart, under `nsc:cloud`, so a Backup file never carries it.

---

## Using the App

### The simple way (Home)

The app opens on **Home**. Tap **Start** and answer three questions:

1. **Your pay:** Monthly Basic and Compulsory Assignment (leave blank for allowances only).
2. **Your commute:** Short or Long taxi distance.
3. **Your shifts**, either:
   - **My rotation:** tap any day you work a 7AM on the period calendar. The standard 7AM → 3PM → 10PM → off cycle fills the whole period from that day, including the days before it, and public holidays apply automatically (a holiday that falls on a weekend is kept on the weekday the Holidays Act moves it to, e.g. Labour Day 2026 on Monday 25 May).
   - **My totals:** just the number of 3PM, 10PM and 7AM shifts (plus any same-day 3PM + 10PM days). Shifts are spread across the period's regular (non-holiday) days for the math, with no 10PM on the night before a holiday (it would run into it); holiday pay isn't included from totals.

   - If this period already has days logged, **My rotation** keeps them and only fills the empty days (Auto-fill does the same). Kept shifts that fall outside the new rotation show as extra, and the setup tells you how many before you finish. Switch keep off to replace the period instead. **My totals** always replaces the period.
   - Choosing **My rotation** saves it for this pay period and the ones after it, until you change it. Changing the rotation (or choosing **My totals**, or **Stop** under the calendar) only affects the period you're on and later ones: earlier periods keep the rotation they had, so their off days, extra shifts and record-sheet columns don't move. The 4-day cycle (7AM → 3PM → 10PM → **Off**) runs on across pay periods, so the calendar marks your off days and shows any shift outside the rotation as an **extra** shift in pink with a `+` (e.g. `+3PM`). **My totals** doesn't follow a rotation, so it clears it from that period on.

The live estimate updates as you answer and stays pinned to the bottom of the screen with the **Next** / **See my pay** buttons (the tab bar hides during setup). **See my pay** fills the calendar on Home with your answers, and everything on Home works from that calendar. Tap **Setup** above the calendar to answer the questions again, or tap days to fine-tune them.

If you leave your monthly pay blank, the big number is labelled **Estimated allowances** (not gross pay), with a link to add your pay. No after-tax figure is shown until a monthly basic is set: deductions depend on your whole month's pay, so taxing allowances alone would overstate your take-home.

After setup, Home shows your pay at the top, then **Your shifts** (the calendar): tap any day to fix it (leave, a swap, an extra shift). Today is marked on every calendar. When a new pay period starts and a rotation is saved, Home offers **Fill my rotation**, one tap to carry the cycle into the new period.

The phone's **Back** button closes an open dialog or the Home setup first, then returns to Home from any other screen. Bottom sheets (the day editor, a saved result) can also be pulled down to close. The app always opens on today's pay period, and if it was left open in the background into a new pay period it moves on to the new one when you come back (unless you'd browsed to another period on purpose).

### Day by day (Home)

The bottom bar has three tabs: **Home**, **Watch** and **History**. Home is one page, top to bottom: your pay, **Your shifts** (the calendar) and your pay settings. Settings (gear icon) holds rates, tax, past rates, theme and **Backup**. **About** (footer, or Settings) has a link to the welcome guide (with Share the app), a step-by-step guide to every screen (installing it and common questions included), the pay rules with the current rates, and a key to every shift label.

1. **Check your rates** in Settings. The defaults are the current JFB rates; the setup wizard shows which rates it's using. Settings save as you type.
2. **Log your shifts on the calendar** (**Your shifts** on Home). Tap an empty day and pick 7AM, 3PM, 10PM or Straight Day to add it in one more tap (marked extra if your rotation has you off; **More options** opens the full day). Tap a day with shifts to toggle 7AM / 3PM / 10PM / Straight Day, change a shift's time worked (hours and minutes), type overtime after a Straight Day, mark whether a shift is an overtime shift, and override holiday status. Coloured chips show shift type. Tap **Your shifts** to fold the calendar down to one line (it shows the shift count and hours); it stays folded or open on that device.
   - The day editor's **Clear day** and **Done** stay pinned to its foot however many shifts are open, and the arrows beside Done step to the previous or next day of the period without closing it (the left and right arrow keys too, on a keyboard).
   - **Duty** (under each ticked shift → Change), grouped by what it does to pay: _Worked_ (Regular, Orderly, Exchange for), _Leave_ (Vacation, Departmental, Sick, Time off) and _Swapped out_ (Exchange leave). Leave shows on the calendar as a dashed chip with its code (VL, DL, SL, TO); exchange leave as a faint dotted **EXL** chip with `0h`; orderly and exchange for as solid **ORD** / **EXF** chips. The pay card gets a **Leave & duties** row that opens to list them, and **About** has a key to every label.
3. **Pick a taxi distance** in the settings card under the calendar:
   - **Short** or **Long**: one distance for every shift this period.
   - **Varies**: set Short/Long per shift in the day editor. New shifts start with the distance you had selected. Long shifts show a striped bar.
4. **Use shortcuts when you can** (the buttons above the calendar).
   - **Auto-fill**: rotation fill (tap any day you work a 7AM, as in the Home setup), single-shift patterns (Straight Day included), partial periods, keep existing days. A rotation fill saves the rotation. A filled day keeps a public holiday setting you changed by hand, with keep off too (Templates do the same); only a rotation with keep off, which replaces the whole period, clears them.
   - **Setup**: the three setup questions again.
   - **Templates**: save the current week pattern and apply it to any period with one tap.
   - **Long-press a day** with shifts to copy it, then tap empty days to paste.
5. **Read the result** at the top of Home. Swipe the pay card sideways (or use the arrows) for the next or previous pay period. Tap **Allowances**, **Base pay** or **Extra hours** to open its lines, and `ƒ` on a line to see the math. Tap **after tax** under the total for the deductions. Once the total scrolls away (while you work on the calendar) it floats above the tab bar; tap it to jump back up. **Shift breakdown**, under the calendar, has each shift type and (under **Every shift**) each shift on its own line.
6. **Taxi distance**, **Your monthly pay** and **Check against roster** fold away in the card under the shift breakdown, one open at a time. Open them to change the taxi, edit base pay, or type your roster counts and have the calendar checked against them (counts never change the math). The check counts the shifts worked, a short one included (it was still on the roster, though it earns no allowance); leave and exchange leave aren't counted. **Add your monthly pay** under the total opens the pay row for you.
7. **Save to History** when you're done. The button shows whether this period is already saved, or has **changed** since you saved it (**Save changes**), a shift moved to another day included, since the saved breakdown lists each shift by date. Saving again replaces that period's saved result. History shows ▲/▼ vs the previous period and each period's extra shifts, exports a shareable PNG, and lets you **Check against pay slip** for any saved period. Its year to date counts your extra shifts for the year (and their time) beside total, overtime and holiday hours. Deleting a saved result can be undone from the toast.
8. **Backup** (Settings): save/restore a JSON backup (restoring asks first), download the period's shifts as `.ics`, or reset the period (asks first, and can be undone).

### Several people on the same shift (Watch)

The **Watch** tab works out the same pay for everyone on your watch, organised by name and employee number. (In the code and backups it is still called `crew`.)

1. **Set the watch's shifts** on the watch calendar: **Fill rotation** (the same 7AM picker as Home), **Copy my shifts** (your own calendar's shifts, overtime marks and holiday settings, without your leave, swaps, short hours or overtime after a Straight Day), or tap days to edit them.
2. **Add each person** with their name, employee number and rank. A number used twice is flagged. Sort the list by **Name** or **Emp. no.**
3. **Open a person** to set their monthly basic, compulsory assignment and Short/Long taxi, and tap any day to mark their leave, a swap or an extra shift. Days that differ from the watch are listed under **Different from the watch**, each with **Match watch** to undo it.
4. **Watch totals** adds everyone up. **Save to History** keeps the watch's result for the period (saving again replaces it, and the button shows **Save changes** when the watch has changed since). **Copy summary** gives a plain-text breakdown per person (extra shifts and holiday time included); **Download CSV** gives one spreadsheet row per person, ending with extra shifts, extra shift hours, holiday hours and overtime hours (added last, so older columns keep their place). A person's page has their own shift breakdown.
5. **Word record sheets** downloads a `.docx` with one JFB _Regular and Overtime Record Sheet_ per person on legal paper: watch, employee no., rank, name, station, the dated shifts under Regular Time and Overtime (leave and exchanges marked D/L, V/L, S/L, T/O, Exc, Ord in red), S/P 1, S/P 2, M/A and T/A, overtime hours (T&H ×1.5, D ×2), leave taken, and blank remarks and signature lines. Set the **Watch name** and **Station** once above the button. With a watch rotation saved, each 4-day cycle gets its own column and shifts outside the rotation go under Overtime; without one, every shift is Regular Time. A shift marked overtime (or not) in its day goes where it's marked. A sheet gets an 8:30am-4:30pm row only when that person worked a Straight Day, and overtime after a Straight Day is noted under Remarks.
6. **History → Saved watches** lists each saved watch period; open one to download its Word sheets or CSV again, copy its summary, or delete it (with Undo).

Each person is calculated by the same engine as your own pay, using the rates for the period on screen. Changing the watch calendar updates everyone except on the days they have their own changes. Watch data is included in Backup and stays on this device.

### Save online (optional sign-in)

Anyone can use the app without an account. **Settings → Backup → Save online** creates one (email and a password of 8+ characters) or signs in, and from then on everything a Backup file holds (shifts, pay, rates, Past rates, templates, History, the watch and saved watches, theme) is kept online too. The period on screen isn't: each device opens on today's.

- **Saving.** A change saves online about 2 seconds after the last one, and straight away when the app goes to the background. A cloud in the header shows it's signed in: no dot when saved, an orange dot while saving, grey when offline (it saves once a connection is back), yellow when it needs you. Tap it for where things stand, **Sync now**, **Sign out** and **Delete online copy**.
- **Other phones.** Sign in with the same email and the data loads. Opening the app (or coming back to it, or getting a connection back) reads the online copy: a newer save from another device loads in by itself ("Updated with changes from your iPhone") when this one hasn't changed since.
- **Both changed.** If this device and the online copy both changed since they last matched (two phones edited offline, or a first sign-in on a phone that already has data), nothing is overwritten: the app shows what each holds and asks which to keep, with **Save a backup of this phone first**. **Decide later** holds saving until you choose.
- **Signing out** keeps the data on the phone, and signing back in to the same account carries on where it left off. **Delete online copy** deletes the online row and signs out; another phone signed in to the account signs out (keeping its data) the next time it looks.
- **Forgot password** emails a 6-digit code (Neon's shared sender, `auth@mail.myneon.app`; it can land in spam), then sets a new password.
- **A restore while signed in** (Backup → Restore) replaces the online copy too, and says so first.

How it works:

- **Neon Auth** (Managed Better Auth) signs people in; **Neon's Data API** (PostgREST) holds one row per person in `public.app_state`: the data (the Backup JSON), a revision number, the device that saved it and when. Row-level security lets a signed-in person read and write only their own row, and gives nothing to anyone signed out. See `neon/app_state.sql` for the table, policies, grants and the branch settings.
- **No conflicts lost.** The database numbers each save (a trigger, not the client), and a save names the revision it was based on (`PATCH ?rev=eq.N`). If another device saved in between, nothing matches, nothing is written, and the app reads the online copy and decides again. The rules (`syncPlan` in `cloud.jsx`) are tested in `calc.test.js`, including two devices taking turns.
- **Sessions** are Neon Auth's own cookie (`HttpOnly; Secure; SameSite=None; Partitioned`), sent with `credentials: "include"`. The app (github.io) and Neon (neon.tech) are different sites, so it's a third-party cookie: Chrome and the Android app keep it, and Safari keeps partitioned cookies from **iOS 26.2**. If a browser drops it, sign-in works but no session follows; the app says so (update iOS, or use Backup) instead of failing quietly. The Data API gets a 15-minute JWT from get-session's `set-auth-jwt` header, kept in memory.
- **CORS** on the Data API allows only the app's origin (and `http://localhost:8080` for testing); Neon Auth accepts sign-ins only from its trusted domains (the app's origin, and localhost while "Allow localhost" is on). The URLs in `cloud.jsx` are public endpoints, not secrets.
- The service worker never caches the Neon hosts.

### Shift reminders (optional)

**Settings → Backup → Shift reminders** sends a notification an hour before each shift ("3PM shift in 1 hour · Starts at 3PM · Thu 17 Dec"), even with the app closed. It needs Save online, and a browser with Web Push: Chrome and Firefox, and on iPhone Safari from iOS 16.4 **only once the app is on the Home Screen** (Share → Add to Home Screen, then open it from there). **Send a test notification** checks the whole way round.

- **Which shifts.** A day with shifts logged has those, except leave and a shift given away (exchange leave); a day with nothing logged follows the saved rotation. A Straight Day's reminder is at 7:30AM.
- **When it's saved.** The phone works out the next four weeks of reminders (`shiftReminders` in `helpers.jsx`) and saves them a moment after a change to the shifts or the rotation, when the app opens, and at least once a day while it's used. Open the app at least once every four weeks to keep them coming.
- **Times are Jamaica's.** Shifts start at 7AM, 8:30AM, 3PM and 10PM in Jamaica (UTC−5 all year), so reminders fall at 6:00, 7:30, 14:00 and 21:00 Jamaica time, whatever zone the phone is set to.
- **Off.** Turning the switch off, signing out, or **Delete online copy** (every phone of the account) takes the reminders off the database and ends the phone's subscription. Turning notifications off for the app in the phone's settings stops them too; the app notices and turns the switch off.

How it works:

- The phone saves its Web Push subscription and its reminders through `sync_shift_reminders` (Data API, signed in). Nobody reads or writes the tables directly: no grants, row-level security forced; see `neon/shift_reminders.sql`.
- The `reminders` **Neon Function** (`neon/reminders/index.mjs`) sends what's due. Two scheduled triggers call it only at the four reminder minutes (`0 2,11,19 * * *` and `30 12 * * *`, UTC), so the database wakes four times a day instead of every minute. It encrypts each notification (RFC 8291) and signs it with the app's VAPID key (RFC 8292) using `node:crypto`; a phone the push service says is gone (404/410) is forgotten. A test is a POST from the app's page with the Neon Auth token, checked against Neon Auth's keys, for one of the caller's own phones, at most one a minute, with fixed text.
- The VAPID private key is the function's secret `VAPID_PRIVATE_KEY`; its public half is `VAPID_PUBLIC_KEY` there and `CLOUD_PUSH_KEY` in `cloud.jsx` (`calc.test.js` checks they match). To change keys, generate a P-256 pair, redeploy the function with the new secret, update both public copies, and every phone turns reminders off and on again.
- `node neon/reminders/test.mjs` (run by `check.sh`) checks the encryption against RFC 8291's worked example, the VAPID signature, token checks and the sender's handling of sent, gone and retried pushes.

---

### Basic Mode Input Contract

Internally, **Short/Long** is `basic` mode and **Varies** is `advanced` mode. Both call the same allowance engine and only differ in how distance is collected:

- `rSP1 = pm3Count * SP1_RATE`
- `rSP2 = pm10Count * SP2_RATE`
- `rMeal = (pm3Count + pm10Count) * MEAL_RATE`
- Taxi: Short/Long uses a single period-wide distance; Varies sums per-shift distances. Same-day 3PM+10PM pairs auto-deduct two taxi units.
- `allowanceTotal = rSP1 + rSP2 + rMeal + rTaxi`

Both modes always produce identical results when given equivalent inputs.

---

## Created By

**L/Cpl. R. Marshall**
Workflow Coaching and Optimisation · Portland Division

## Contact

Questions, issues, or a rate that looks wrong? Email **[ripponmarshall@yahoo.com](mailto:ripponmarshall@yahoo.com)**. Say which pay period and screen you were on; a screenshot helps.

The same address is in the footer of every screen and on the in-app **About** page.

---

## Disclaimers & Disclosures

### Data & Privacy

Without an account, this app does not collect or transmit data to any server. All calculations are performed locally on your device. Inputs persist in `localStorage` (key `nsc:v3`) so state survives between sessions on the same device/browser profile, and no personal information, shift data, or financial figures are sent off-device; this includes the names and employee numbers you add on the Watch tab.

**Save online is optional.** If you create an account, your email (and a salted hash of your password) is stored by Neon Auth, and a copy of everything the app holds, the names and employee numbers on your watch included, is stored in a Neon Postgres database in the United States (AWS us-east-2). In the app only your signed-in account can read or change it; the app's maker, who runs the Neon project, can see it in the Neon console. Sign out any time; **Delete online copy** removes the data. Adding colleagues' details to a watch you save online means storing their personal data with a third party: get their agreement first. **Shift reminders** (optional, needs Save online) also store, in the same database, the phone's push address (at Apple, Google, Mozilla or Microsoft) and the next four weeks of reminders (time, shift and date); each one goes through that company's push service to reach the phone. Turning reminders off removes them. **Settings → Backup → Reset this period** clears one period's shifts and roster counts (your monthly pay, rates and History are kept). To remove everything, clear site data in your browser.

### Accuracy

This calculator is a personal productivity tool. Every effort has been made to keep the math correct, but users are responsible for verifying results against official pay records and entitlements. The app does not constitute official payroll advice.

### AI Assistance

This app was developed with assistance from Claude, an AI assistant made by Anthropic. The concept, design decisions, calculations, and content were directed and verified by L/Cpl. R. Marshall.

### Affiliation

This is an unofficial tool created independently by L/Cpl. R. Marshall of Portland Division. It is not an official app of the Jamaica Fire Brigade (JFB) or any affiliated organisation, and it has not been made, checked or endorsed by the JFB. The JFB name and logo are the property of the Jamaica Fire Brigade and appear only to show who the app is for. Its results are not JFB pay records.

### JFB logo

The app shows the JFB logo from `jfb-logo.png` (next to `index.html`) in the footer of every screen and at the top of **About**, always beside the words saying the app is unofficial. Without that file nothing shows, so the logo can be added or removed without touching the code. A PNG with a transparent background, about 256px tall, reads well on both themes. Get the JFB's permission before adding it. After replacing the file with a new version, bump `CACHE` in `sw.js` so installed copies pick it up.

---

## Basic Checks

Run the local sanity checks before deploying:

```bash
./check.sh
```

Validates `manifest.json` formatting, ensures core app files (the welcome page, its screenshots and `vendor/` React included) exist and are non-empty, runs the math sanity tests in `calc.test.js` and the shift-reminder sender's tests (`neon/reminders/test.mjs`), and checks `scripts/compile.js` can still read the loader in `index.html` (it reports whether `app.compiled.json` is up to date, which it needn't be on a branch).

## Release Checklist

1. Confirm default rates in `helpers.jsx` (`DEFAULT_RATES`, `DEFAULT_TAX`) and the "Rates effective" label in `app.jsx`.
2. Bump `APP_VERSION` in `helpers.jsx` (shown in the footer on every screen). The credit line and contact address are `APP_CREDIT` and `CONTACT_EMAIL` in the same file.
3. Run `./check.sh`.
4. If a screen changed visibly, re-run `node scripts/screenshots.js` so the welcome page and manifest show it.
5. Bump the service worker cache version in `sw.js` (`const CACHE`). The compiled code needs nothing: it's keyed by a hash of the `.jsx` files, so the first launch after an update compiles once (a second or two slower) and later launches are fast again. A new `.jsx` file goes in `FILES` in the loader in `index.html` and in `ASSETS` in `sw.js`; `calc.test.js` checks the two agree. Leave `app.compiled.json` alone: after the merge the Compile workflow rebuilds it on `main` (Actions tab) a minute or so later, and until then phones compile in the browser as before.
6. Verify install / offline behaviour and the snapshot share-as-PNG output manually.
