/* helpers.jsx — date utils, JM holidays (with Easter calc), aggregate, storage */
/* Pure JS, no JSX — kept Node-loadable so calc.test.js can require() it. */

const SHIFT_HOURS = { am7: 8, pm3: 7, pm10_start: 2, pm10_next: 7, sd: 8 };
const PM10_TOTAL = SHIFT_HOURS.pm10_start + SHIFT_HOURS.pm10_next; // 9h, crosses midnight
/* Standard hours for a shift key (pm10 is the total across midnight). */
function stdHours(key) { return key === "pm10" ? PM10_TOTAL : SHIFT_HOURS[key]; }
/* Every shift a day can hold, in the order the screens list them. sd is a
   Straight Day: 8:30AM to 4:30PM (8h), a day shift outside the 7AM → 3PM →
   10PM rotation that earns no SP1, SP2, meal or taxi (like a 7AM). */
const SHIFT_KEYS = ["am7", "pm3", "pm10", "sd"];
/* Effective hours actually worked for a shift. An entry may carry an optional
   sparse override: hours: { am7?, pm3?, pm10?, sd? } (string or number). Absent,
   blank, or invalid => the standard hours, so old entries stay backward
   compatible. pm10 override is the TOTAL across midnight (default 9). One
   shift can't run past a day, so anything over 24h (a typo like "77" for
   7.7, or a hand-edited backup) counts as 24. */
const MAX_SHIFT_HOURS = 24;
function effHours(e, key) {
  const v = e && e.hours && e.hours[key];
  return (v == null || v === "" || !(Number(v) >= 0)) ? stdHours(key) : Math.min(MAX_SHIFT_HOURS, Number(v));
}
/* Per-shift duty marks. An entry may carry a sparse map
   duty: { am7?, pm3?, pm10?, sd? } naming one of these keys; absent => a regular
   shift. Each mark has a `pay` rule:
   - "full": worked and paid as normal, only recorded (orderly duty, and
     exchange for: covering someone else's shift in a swap).
   - "hours": leave. The shift's hours count as ordinary hours (total and
     overtime, never holiday ×2) but earn no SP1, SP2, meal or taxi.
   - "none": exchange leave. Someone else covers the shift, so it has no
     hours and no allowances at all; the day counts as not worked. */
const LEAVE_TYPES = {
  vacation: { label: "Vacation leave", short: "Vacation", code: "VL", pay: "hours" },
  departmental: { label: "Departmental leave", short: "Departmental", code: "DL", pay: "hours" },
  sick: { label: "Sick leave", short: "Sick", code: "SL", pay: "hours" },
  timeoff: { label: "Time off", short: "Time off", code: "TO", pay: "hours" },
};
const DUTY_TYPES = {
  orderly: { label: "Orderly duty", short: "Orderly", code: "ORD", pay: "full" },
  exchangeFor: { label: "Exchange for", short: "Exchange for", code: "EXF", pay: "full" },
  ...LEAVE_TYPES,
  exchangeLeave: { label: "Exchange leave", short: "Exchange leave", code: "EXL", pay: "none" },
};
const DUTY_KEYS = Object.keys(DUTY_TYPES);
const LEAVE_KEYS = Object.keys(LEAVE_TYPES);
/* The duty mark on one shift, or null for a regular shift (also for a shift
   that isn't on, or an unknown value from an imported file). */
function shiftDuty(e, key) {
  const v = e && e[key] && e.duty && e.duty[key];
  return v && Object.prototype.hasOwnProperty.call(DUTY_TYPES, v) ? v : null;
}
const isLeave = (v) => !!v && Object.prototype.hasOwnProperty.call(LEAVE_TYPES, v);
/* Exchange leave: the shift was given away, so nothing about it is paid. */
const isGivenAway = (v) => !!v && DUTY_TYPES[v]?.pay === "none";
/* A shift that is ticked and actually worked (not given away). */
const worksShift = (e, key) => !!(e && e[key]) && !isGivenAway(shiftDuty(e, key));
/* Any shift ticked on a day (a day can carry only a holiday override). */
const hasShifts = (e) => !!e && SHIFT_KEYS.some((k) => !!e[k]);

/* Overtime straight after a Straight Day: entry.sdOt, in hours (string or
   number, like the hours map). It starts at 4:30PM, so up to 7h 30m of it
   falls on the day and the rest after midnight. At most 16h, so the shift
   and its overtime stay within a day. Only a Straight Day that's worked
   (not leave, not given away) can have any. */
const SD_OT_SAME_DAY = 7.5;
const MAX_SD_OT = MAX_SHIFT_HOURS - SHIFT_HOURS.sd;
function sdOtHours(e) {
  if (!worksShift(e, "sd") || isLeave(shiftDuty(e, "sd"))) return 0;
  const v = e.sdOt;
  return v == null || v === "" || !(Number(v) > 0) ? 0 : Math.min(MAX_SD_OT, Number(v));
}

/* Shifts that can't share a day because their times overlap: a Straight
   Day (8:30AM–4:30PM) runs into the end of a 7AM (to 3PM) and the start of
   a 3PM (from 3PM). 7AM, 3PM and 10PM follow on from each other, so any
   mix of those is fine. Overtime after a Straight Day runs from 4:30PM, so
   with a 10PM the same day it ends by 10PM: 5h 30m at most. */
const SHIFT_CLASHES = { am7: ["sd"], pm3: ["sd"], pm10: [], sd: ["am7", "pm3"] };
const SD_OT_BEFORE_PM10 = 5.5;
const sdOtMax = (e) => (e && e.pm10 ? SD_OT_BEFORE_PM10 : MAX_SD_OT);
/* The shifts ticked on a day that ticking `k` would overlap. */
const clashingShifts = (e, k) => (SHIFT_CLASHES[k] || []).filter((c) => !!(e && e[c]));

/* A day with one shift taken off, along with its own settings (hours,
   duty, overtime mark, and a Straight Day's overtime), so none of them
   silently re-applies when the shift is ticked again. */
function withoutShift(e, k) {
  const next = { ...e, [k]: false, dist: { ...e.dist } };
  for (const m of ["hours", "duty", "ot"]) {
    if (e[m] && e[m][k] != null) {
      const rest = { ...e[m] };
      delete rest[k];
      next[m] = Object.keys(rest).length ? rest : undefined;
    }
  }
  if (k === "sd") delete next.sdOt;
  return next;
}

/* Tick or untick one shift in the day editor. Ticking a shift takes off
   any it overlaps (see SHIFT_CLASHES), so a day never counts the same
   hours twice, and trims overtime after a Straight Day that would run past
   a 10PM's start. A new shift gets the taxi distance in effect; a Straight
   Day has none. */
function toggleShift(e, k, defaultDist) {
  if (e[k]) return withoutShift(e, k);
  let next = { ...e, dist: { ...e.dist } };
  for (const c of clashingShifts(e, k)) next = withoutShift(next, c);
  next[k] = true;
  if (k !== "sd") next.dist[k] = defaultDist || "S";
  const cap = sdOtMax(next);
  if (next.sdOt != null && next.sdOt !== "" && Number(next.sdOt) > cap) next.sdOt = String(cap);
  return next;
}

/* Overtime shifts (extra shifts). By default a worked shift the rotation
   doesn't call for is overtime: an off day's shift, or a second shift on a
   working day. The day editor can set it per shift by hand, as a sparse map
   ot: { am7?, pm3?, pm10?, sd? } of true / false, for a shift the rotation
   gets wrong (say a shift on an off day that isn't overtime, or overtime
   with no rotation saved). Only a value that differs from the automatic one
   is stored. It sorts shifts, never pay: overtime pay is still the time
   over the threshold. A shift given away on exchange leave is never extra. */
function otSet(e, k) {
  const v = e && e.ot && e.ot[k];
  return typeof v === "boolean" ? v : null;
}
const autoOvertime = (k, slot) => !!slot && k !== slot;
function isOvertimeShift(e, k, slot) {
  if (!worksShift(e, k)) return false;
  const set = otSet(e, k);
  return set == null ? autoOvertime(k, slot) : set;
}

/* Every shift, with the label and colour every screen uses for it. label is
   the short one for calendar chips; SHIFT_LABEL is the name in words. */
const SHIFTS = [
  { k: "am7", label: "7AM", color: "var(--am)" },
  { k: "pm3", label: "3PM", color: "var(--sp1)" },
  { k: "pm10", label: "10PM", color: "var(--sp2)" },
  { k: "sd", label: "SD", color: "var(--sd)" },
];
const SHIFT_LABEL = { am7: "7AM", pm3: "3PM", pm10: "10PM", sd: "Straight Day" };
/* The shifts of one day in the order they start (7AM, Straight Day at
   8:30AM, 3PM, 10PM), for the shift log. Each starts at SHIFT_START,
   minutes after midnight on its own day. */
const SHIFT_ORDER = ["am7", "sd", "pm3", "pm10"];
const SHIFT_START = { am7: 7 * 60, sd: 8 * 60 + 30, pm3: 15 * 60, pm10: 22 * 60 };

/* A time of day from minutes after midnight (wrapping past it): 7AM, 3PM,
   4:30PM, 12AM. The JFB writes shift times this way. */
function clockLabel(min) {
  const m = ((Math.round(Number(min) || 0) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h % 12 || 12}${r ? ":" + pad(r) : ""}${h < 12 ? "AM" : "PM"}`;
}
/* When a line of the shift log ran: "10PM–7AM", or "10PM–3AM" for a 10PM
   cut short. Like the holiday split, a shift counts from its usual start
   for as long as it ran. The overtime after a Straight Day runs on from
   4:30PM. A shift given away shows the time it would have run. */
function shiftSpan(s) {
  const k = s?.k;
  if (!Object.prototype.hasOwnProperty.call(SHIFT_START, k)) return "";
  const h = Number(s.given ? s.givenHours : s.hours);
  const len = Math.round((Number.isFinite(h) && h >= 0 ? h : stdHours(k)) * 60);
  return `${clockLabel(SHIFT_START[k])}–${clockLabel(SHIFT_START[k] + len)}`;
}
function afterSpan(s) {
  const end = SHIFT_START.sd + Math.round(stdHours("sd") * 60);
  return `${clockLabel(end)}–${clockLabel(end + Math.round((Number(s?.after) || 0) * 60))}`;
}

/* ----- shift reminders -----
   A notification an hour before each shift still to come, for the phone to
   save online (reminders.jsx) and the sender to push (neon/reminders).
   Shifts start at SHIFT_START on Jamaica's clock, which is UTC−5 all year,
   so each time is worked out there whatever zone the phone is set to: the
   sender only runs at those four minutes of the day.
   Which shifts: a day with shifts logged has those, except leave and a
   shift given away (exchange leave). A day with nothing logged follows the
   saved rotation (plan). Each reminder: { at (ISO), title, body, shift,
   day }; only at, title and body are saved. The earliest `max`, within
   `days` days of today. */
const JAMAICA_UTC_MIN = -5 * 60;
const REMIND_BEFORE_MIN = 60;
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function shiftReminders(entries, plan, now = Date.now(), days = 28, max = 64) {
  const out = [];
  // Today on Jamaica's clock, as a UTC date (so no zone gets in the way).
  const jm = new Date(now + JAMAICA_UTC_MIN * 60000);
  for (let i = 0; i <= days; i++) {
    const d = new Date(Date.UTC(jm.getUTCFullYear(), jm.getUTCMonth(), jm.getUTCDate() + i));
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    const e = entries && entries[key];
    let keys;
    if (hasShifts(e)) keys = SHIFT_ORDER.filter((k) => worksShift(e, k) && !isLeave(shiftDuty(e, k)));
    else {
      const slot = rotationSlot(key, plan);
      keys = slot && slot !== "off" ? [slot] : [];
    }
    for (const k of keys) {
      const at = d.getTime() + (SHIFT_START[k] - REMIND_BEFORE_MIN - JAMAICA_UTC_MIN) * 60000;
      if (at <= now) continue;
      const duty = hasShifts(e) ? shiftDuty(e, k) : null;
      out.push({
        at: new Date(at).toISOString(),
        title: k === "sd" ? "Straight Day in 1 hour" : `${SHIFT_LABEL[k]} shift in 1 hour`,
        body: `Starts at ${clockLabel(SHIFT_START[k])} · ${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}`
          + (duty ? ` · ${DUTY_TYPES[duty].label}` : ""),
        shift: k,
        day: key,
      });
    }
  }
  return out.slice(0, max);
}

const DEFAULT_RATES = {
  sp1: 66.6,        // 4 hrs × $16.65/hr per 3PM shift
  sp2: 200,         // 8 hrs × $25/hr per 10PM shift
  meal: 950,
  taxiShort: 950,
  taxiLong: 2000,
  threshold: 173.33,
};
const STORAGE = "nsc:v3";
// Shown in the footer on every screen. Bump with each release (see README).
const APP_VERSION = "3.38";
// One credit line and contact address, shared by every footer and About.
const APP_CREDIT = "Workflow Coaching and Optimisation · Portland Division";
const CONTACT_EMAIL = "ripponmarshall@yahoo.com";
// The welcome page (welcome.html, beside index.html): what the app does and
// how to start, with screenshots, for anyone deciding whether to use it.
// About and Home's first-run card link to it, and Share the app sends it.
const GUIDE_URL = "welcome.html";
// The Android app: the latest build on the repo's Releases page.
const ANDROID_APK_URL = "https://github.com/ripponmarshall-netizen/night-shift-calculator/releases/latest/download/NightShiftCalculator.apk";
// The Jamaica Fire Brigade logo, beside index.html. It shows in the footer
// and on About only once the file is there (see JfbLogo in components.jsx).
const JFB_LOGO = "jfb-logo.png";
const MIGRATION = "nsc-rates-2026-05b";

/* JM tax defaults — TAJ 2025/26 (threshold effective 1 April 2026). */
const DEFAULT_TAX = {
  enabled: true,
  nis: 3,                       // %
  nisCapMonthly: 5000000 / 12,  // $5,000,000 annual cap
  nht: 2,                       // %
  eduTax: 2.25,                 // % of (gross - NIS - pension)
  payeThreshold: 1902360 / 12,  // $1,902,360 annual tax-free threshold
  payeRate1: 25,                // % above threshold up to break point
  payeBreak2: 6000000 / 12,     // $6,000,000 annual break point
  payeRate2: 30,                // % above break point
  pension: 0,                   // % of gross (user editable, often 0–10%)
};

/* ----- date ----- */
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
/* Parse an effective-from date (a "YYYY-MM-DD" from <input type="date">) as a
   LOCAL midnight, matching how period.start is built. Using new Date(string) on
   a date-only ISO string would parse it as UTC midnight and shift the day. */
const effDate = (s) => fromYmd(String(s).slice(0, 10));
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const monthName = (m) => ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][m];
const monthNameLong = (m) => ["January","February","March","April","May","June","July","August","September","October","November","December"][m];

/* Pay period: 16th → 15th */
function periodFor(date) {
  const d = new Date(date);
  if (d.getDate() >= 16) return { start: new Date(d.getFullYear(), d.getMonth(), 16), end: new Date(d.getFullYear(), d.getMonth() + 1, 15) };
  return { start: new Date(d.getFullYear(), d.getMonth() - 1, 16), end: new Date(d.getFullYear(), d.getMonth(), 15) };
}
function shiftPeriod(period, delta) {
  const ref = new Date(period.start.getFullYear(), period.start.getMonth() + delta, 16);
  return periodFor(ref);
}
function periodLabel(period) {
  return `${monthName(period.start.getMonth())} ${period.start.getDate()} – ${monthName(period.end.getMonth())} ${period.end.getDate()}, ${period.end.getFullYear()}`;
}
function periodKey(period) { return ymd(period.start); }
function periodDays(period) {
  const out = [];
  for (let d = new Date(period.start); d <= period.end; d = addDays(d, 1)) out.push(new Date(d));
  return out;
}

/* ----- Easter (Anonymous Gregorian) ----- */
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

const _holidayCache = {};
function jamaicaHolidays(year) {
  if (_holidayCache[year]) return _holidayCache[year];
  const easter = easterSunday(year);
  const goodFri = addDays(easter, -2);
  const easterMon = addDays(easter, 1);
  const ashWed = addDays(easter, -46);
  // Heroes Day: 3rd Monday of October
  const octFirst = new Date(year, 9, 1);
  const offset = (1 - octFirst.getDay() + 7) % 7;
  const heroesDay = new Date(year, 9, 1 + offset + 14);

  // Weekend dates move to the weekday that's kept as the public holiday
  // (Holidays (Public General) Act; the Ministry of Labour applies it each
  // year): New Year's, Emancipation, Independence and Christmas Day move
  // from a Sunday to the Monday; Labour Day from a Saturday or a Sunday to
  // the Monday. Christmas on a Sunday makes Monday the 26th and Tuesday the
  // 27th the holidays; Boxing Day on a Sunday moves to Monday the 27th.
  // Saturdays otherwise stay put.
  const observed = (m, d, name, saturdayToo) => {
    const date = new Date(year, m, d);
    const dow = date.getDay();
    const shift = dow === 0 ? 1 : saturdayToo && dow === 6 ? 2 : 0;
    return { date: addDays(date, shift), name: shift ? `${name} (observed)` : name };
  };
  const xmasSunday = new Date(year, 11, 25).getDay() === 0;
  const list = [
    observed(0, 1, "New Year's Day"),
    { date: ashWed, name: "Ash Wednesday" },
    { date: goodFri, name: "Good Friday" },
    { date: easterMon, name: "Easter Monday" },
    observed(4, 23, "Labour Day", true),
    observed(7, 1, "Emancipation Day"),
    observed(7, 6, "Independence Day"),
    { date: heroesDay, name: "National Heroes Day" },
    observed(11, 25, "Christmas Day"),
    xmasSunday
      ? { date: new Date(year, 11, 27), name: "Boxing Day (observed)" }
      : observed(11, 26, "Boxing Day"),
  ];
  const map = {};
  for (const h of list) map[ymd(h.date)] = h.name;
  _holidayCache[year] = { list, map };
  return _holidayCache[year];
}
function holidayName(d) { return jamaicaHolidays(d.getFullYear()).map[ymd(d)] || null; }
function isJamaicaHoliday(d) { return !!holidayName(d); }
function holidaysInPeriod(period) {
  const years = new Set([period.start.getFullYear(), period.end.getFullYear()]);
  const out = [];
  for (const y of years) {
    for (const h of jamaicaHolidays(y).list) {
      if (h.date >= period.start && h.date <= period.end) out.push(h);
    }
  }
  return out.sort((a, b) => a.date - b.date);
}

/* ----- format -----
   Building an Intl formatter is slow, and toLocaleString with options builds
   a new one on every call (about 17µs, against 0.4µs to reuse one): a screen
   formats hundreds of amounts and dates per render. So each locale and set
   of options gets one formatter, built the first time it's needed. The
   output is exactly what toLocaleString / toLocaleDateString give. */
const _formatters = new Map();
const formatter = (Kind, locale, opts) => {
  const key = Kind.name + "|" + locale + "|" + JSON.stringify(opts || {});
  let f = _formatters.get(key);
  if (!f) {
    f = new Kind(locale, opts);
    _formatters.set(key, f);
  }
  return f;
};
// n.toLocaleString("en-JM", { minimumFractionDigits: min, maximumFractionDigits: max })
const numFmt = (n, min, max) =>
  formatter(Intl.NumberFormat, "en-JM", { minimumFractionDigits: min, maximumFractionDigits: max }).format(n);
// d.toLocaleDateString(locale, opts) (or toLocaleString / toLocaleTimeString,
// as the options ask for). An invalid date reads "Invalid Date", as there,
// where Intl would throw.
const fmtDate = (d, opts, locale = "en-US") =>
  isNaN(d) ? "Invalid Date" : formatter(Intl.DateTimeFormat, locale, opts).format(d);
// Negative amounts read "−$500.00" (not "$-500.00"), e.g. pay-slip variances.
const fmt = (n) => {
  const v = Number(n) || 0;
  const s = "$" + numFmt(Math.abs(v), 2, 2);
  return v < 0 && s !== "$0.00" ? "−" + s : s;
};
/* Short money for chart labels: $950, $1.5k, $541.0k, $2.61M. A year's
   earnings run past a million, so they read $2.1M rather than $2,100.0k
   (anything that would round to 1,000.0k counts as a million). */
const fmtShort = (n) => {
  const v = Number(n) || 0;
  const a = Math.abs(v);
  const s = a >= 999950
    ? "$" + numFmt(a / 1e6, 1, 2) + "M"
    : a >= 999.5
    ? "$" + numFmt(a / 1000, 1, 1) + "k"
    : "$" + numFmt(a, 0, 0);
  return v < 0 && s !== "$0" ? "−" + s : s;
};
const fmtH = (n) => numFmt(Number(n) || 0, 2, 2);
/* Hours without trailing zeros: 183, 7.5, 183.33. */
const fmtH0 = (n) => numFmt(Math.round((Number(n) || 0) * 100) / 100, 0, 2);
/* Hours as whole hours and minutes: 16h 40m, 9h, 45m, 0m. The space is a
   no-break space, so a value never splits across two lines. */
function fmtHM(n) {
  const m = Math.max(0, Math.round((Number(n) || 0) * 60));
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r}m`;
  return numFmt(h, 0, 3) + "h" + (r ? `\u00a0${r}m` : "");
}
/* The same, compact for a calendar cell: 13h40, 7h05, 9h, 45m. Minutes
   keep two digits, or 7h 5m would read as 7h5 (like 7h50). */
function fmtHMc(n) {
  const t = fmtHM(n);
  return t.includes("h") ? t.replace(/\u00a0(\d+)m$/, (_, m) => m.padStart(2, "0")) : t;
}
/* Overtime can be counted in hours (decimal, the default) or to the minute.
   The choice travels with the rates handed to aggregate() as otUnit, so a
   result (and a saved one) always shows hours the way it worked them out. */
const OT_UNITS = ["hours", "minutes"];
const inMinutes = (rates) => rates?.otUnit === "minutes";
/* A duration in the unit its result was counted in: "16h 40m" or "16.67h". */
const fmtDur = (n, rates) => (inMinutes(rates) ? fmtHM(n) : `${fmtH0(n)}h`);

/* ----- shareable plain-text summary -----
   One source of truth for the "Copy summary" text (used by the live view and
   snapshot detail). Right-aligns values to a fixed column so it reads as a tidy
   breakdown when pasted. `net` is optional (estimated net after tax). */
function summaryText(totals, periodStr, net) {
  const W = 38;
  // Right-aligns `value` to column W, with optional left indent on the label.
  const row = (label, value, indent = 0) => {
    const l = " ".repeat(indent) + label;
    const v = String(value);
    return l + " ".repeat(Math.max(1, W - l.length - v.length)) + v;
  };
  const rule = (ch) => ch.repeat(W);
  const now = new Date();
  const generated = `${monthName(now.getMonth())} ${now.getDate()}, ${now.getFullYear()}`;
  const hrs = (n) => (inMinutes(totals.rates) ? fmtHM(n) : `${fmtH(n)}h`);
  // One section: a header, its line items, a thin divider, then its subtotal.
  const section = (title, items, subtotal) => [
    title,
    ...items.map(([label, value]) => row(label, value, 2)),
    "  " + rule("─").slice(2),
    row("Subtotal", subtotal, 2),
  ];

  const lines = [
    rule("═"),
    "   NIGHT SHIFT — PAY STATEMENT",
    `   Period: ${periodStr}`,
    `   Generated: ${generated}`,
    rule("═"),
    "",
    ...section("ALLOWANCES", [
      ["SP1 · 3PM", fmt(totals.sp1)],
      ["SP2 · 10PM", fmt(totals.sp2)],
      ["Meal", fmt(totals.meal)],
      ["Taxi", fmt(totals.taxi)],
    ], fmt(totals.allowanceSubtotal)),
    "",
    ...section("BASE PAY", [
      ["Monthly Basic", fmt(totals.monthlyBasic)],
      ["Compulsory", fmt(totals.compulsory)],
    ], fmt(totals.baseSubtotal)),
    "",
    ...section("EXTRA HOURS", [
      [`Holiday ×2 · ${hrs(totals.holidayHours)}`, fmt(totals.holidayPay)],
      [`Overtime ×1.5 · ${hrs(totals.otHours)}`, fmt(totals.overtimePay)],
    ], fmt(totals.extraSubtotal)),
  ];
  // Extra shifts (outside the rotation) and overtime after a Straight Day
  // are a record of time, not a pay line: their hours are already in the
  // total that overtime comes from.
  const nExtra = Number(totals.extraShifts) || 0;
  const sdOt = Number(totals.sdOtHours) || 0;
  const timeRows = [
    nExtra > 0 && row(`Extra shifts ×${nExtra}`, fmtHM(totals.extraHours), 2),
    sdOt > 0 && row("OT after Straight Day", fmtHM(sdOt), 2),
  ].filter(Boolean);
  if (timeRows.length) lines.push(...timeRows, "    (already in total hours)");
  lines.push("");
  // Leave, orderly duty and exchanges: a record of the shifts, no money of
  // their own (their effect is already in the lines above).
  const dutyItems = DUTY_KEYS
    .filter((k) => Number(totals.duties?.[k]) > 0)
    .map((k) => {
      const n = Number(totals.duties[k]);
      return [DUTY_TYPES[k].label, `${n} shift${n === 1 ? "" : "s"}`];
    });
  if (dutyItems.length) {
    lines.push("LEAVE & DUTIES", ...dutyItems.map(([label, value]) => row(label, value, 2)));
    const notes = [];
    if (Number(totals.leaveShifts) > 0) notes.push(row("Leave hours (no allowances)", hrs(totals.leaveHours), 2));
    if (Number(totals.exchangedShifts) > 0) notes.push(row("Exchanged away (not paid)", hrs(totals.exchangedHours), 2));
    if (notes.length) lines.push("  " + rule("─").slice(2), ...notes);
    lines.push("");
  }
  lines.push(rule("═"), row("GROSS TOTAL", fmt(totals.grand), 2));
  if (net != null && Number.isFinite(net) && Math.round(net) !== Math.round(totals.grand)) {
    lines.push(row("Estimated Net", fmt(net), 2));
  }
  lines.push(rule("═"));
  lines.push(...shiftLogText(totals.shifts, totals.rates, row, rule));
  lines.push("— Night Shift Calculator · Estimate only");
  return lines.join("\n");
}

/* The shift breakdown as text lines for summaryText: the shifts per type,
   then one line per shift. A record of time and of which shift earned
   what; its hours and money are already in the pay lines. None for a
   result saved before the shift log was kept. */
function shiftLogText(list, rates, row, rule) {
  if (!Array.isArray(list) || !list.length) return [];
  const b = shiftBreakdown(list);
  const dur = (n) => fmtDur(n, rates);
  const x = (n) => (n ? ` (${n} extra)` : "");
  const out = [row("SHIFTS", `${b.total.n} · ${dur(b.total.hours)}`)];
  for (const r of b.rows) {
    if (r.n) out.push(row(`${SHIFT_LABEL[r.k]} ×${r.n}${x(r.extra)}`, dur(r.hours), 2));
  }
  if (b.after.days) out.push(row(`OT after Straight Day ×${b.after.days}`, dur(b.after.hours), 2));
  out.push("  " + rule("─").slice(2), row(`Total ×${b.total.n}${x(b.total.extra)}`, dur(b.total.hours), 2));
  // The extra (overtime) shifts on their own, as the table's Extra row.
  if (b.total.extra) {
    out.push(row(`Extra shifts ×${b.total.extra}`, dur(b.total.extraHours), 2));
    if (b.total.extraAllow > 0) out.push(row("Extra shift allowances", fmt(b.total.extraAllow), 4));
  }
  if (b.total.leave) out.push(row(`On leave ×${b.total.leave}`, "no allowance", 2));
  if (b.total.hol > 0) out.push(row("Holiday time (×2)", dur(b.total.hol), 2));
  if (b.total.given) out.push(row(`Swapped out ×${b.total.given}`, "not counted", 2));
  out.push("", "SHIFT LOG  (+ extra · * holiday)");
  for (const s of list) {
    const d = fromYmd(s.date);
    const day = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getDate()}`;
    const label = (s.extra ? "+" : "") + (SHIFTS.find((sh) => sh.k === s.k)?.label || s.k) + (s.hol > 0 ? "*" : "");
    const notes = [
      s.duty && DUTY_TYPES[s.duty]?.code,
      s.short && "short",
      !s.given && Math.abs(Number(s.hours) - stdHours(s.k)) > 1e-9 && shiftSpan(s),
      s.hol > 0 && `hol ${dur(s.hol)}`,
      Number(s.after) > 0 && `+${dur(s.after)} after`,
    ].filter(Boolean).join(", ");
    out.push(row(`${day.padEnd(6)}  ${label.padEnd(6)}${notes}`, s.given ? "—" : dur(s.hours), 2));
  }
  out.push(rule("═"));
  return out;
}

/* ----- entries ----- */
// optional hours: { am7?, pm3?, pm10?, sd? } — actual hours worked (string/number).
// Absent/blank/invalid => SHIFT_HOURS default. pm10 = TOTAL across midnight (9).
// optional ot: { am7?, pm3?, pm10?, sd? } — overtime set by hand (see otSet).
// optional sdOt — overtime after a Straight Day, in hours (see sdOtHours).
// dist holds the taxi distance of the shifts that can earn taxi; a Straight
// Day has none.
function blankDay() { return { am7: false, pm3: false, pm10: false, sd: false, holiday: null, dist: { am7: "S", pm3: "S", pm10: "S" } }; }

/* Day entries from a backup file, in the shape every screen reads: date
   keys only, a day object with true/false shifts, a holiday of null / true /
   false, a distance per shift, and hours and duty maps kept only when they
   hold something. Anything else is dropped rather than left to break the
   calendar or the math. */
function sanitizeEntries(m) {
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  const out = {};
  if (!isObj(m)) return out;
  for (const [k, e] of Object.entries(m)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !isObj(e)) continue;
    const d = blankDay();
    for (const s of SHIFT_KEYS) d[s] = !!e[s];
    for (const s of Object.keys(d.dist)) if (e.dist?.[s] === "L") d.dist[s] = "L";
    if (typeof e.holiday === "boolean") d.holiday = e.holiday;
    const sub = (o, ok) => {
      const r = {};
      if (isObj(o)) for (const s of SHIFT_KEYS) if (ok(o[s])) r[s] = o[s];
      return Object.keys(r).length ? r : undefined;
    };
    const num = (v) => (typeof v === "string" || typeof v === "number") && String(v) !== "" && Number(v) >= 0;
    const hours = sub(e.hours, num);
    const duty = sub(e.duty, (v) => typeof v === "string" && Object.prototype.hasOwnProperty.call(DUTY_TYPES, v));
    const ot = sub(e.ot, (v) => typeof v === "boolean");
    if (hours) d.hours = hours;
    if (duty) d.duty = duty;
    if (ot) d.ot = ot;
    if (d.sd && num(e.sdOt) && Number(e.sdOt) > 0) d.sdOt = e.sdOt;
    if (hasShifts(d) || d.holiday != null) out[k] = d;
  }
  return out;
}

/* Remove only the entries displayed in a pay period. Entries are stored in one
   date-keyed map across periods, so replacing the whole map would destroy
   shifts logged for earlier or later periods. */
/* fromKey (optional): clear only from that day to the period's end, for a
   rotation that changes partway through the period. */
function clearPeriodEntries(entries, period, fromKey) {
  const out = { ...entries };
  for (const d of periodDays(period)) {
    const k = ymd(d);
    if (!fromKey || k >= fromKey) delete out[k];
  }
  return out;
}

/* ----- autofill rotation -----
   Standard rotation is a 4-day cycle: 7AM → 3PM → 10PM → rest. The 10PM shift
   ends at 07:00 the next morning, so the day after a 10PM is always a rest
   day; the next 7AM begins on the day after that. */
function autofillPattern(period, opts) {
  // opts: { startKey, pattern: "rotation"|"am7"|"pm3"|"pm10", days: "rest"|7|14, defaultDist, phase? }
  // phase (0–3, default 0) is where in the rotation the start day falls:
  // 0 = 7AM, 1 = 3PM, 2 = 10PM, 3 = rest. Omitted => today's behaviour.
  const days = periodDays(period);
  const startIdx = Math.max(0, days.findIndex((d) => ymd(d) === opts.startKey));
  const count = opts.days === "rest" ? days.length - startIdx : Math.min(opts.days, days.length - startIdx);
  const rotation = ["am7", "pm3", "pm10", null]; // null = rest
  const phase = ((Math.trunc(Number(opts.phase) || 0) % 4) + 4) % 4;
  const out = {};
  for (let i = 0; i < count; i++) {
    const slot = opts.pattern === "rotation" ? rotation[(i + phase) % 4] : opts.pattern;
    if (!slot) continue; // rest day in the rotation
    const d = days[startIdx + i];
    const e = blankDay();
    e.dist = { am7: opts.defaultDist, pm3: opts.defaultDist, pm10: opts.defaultDist };
    e[slot] = true;
    out[ymd(d)] = e;
  }
  return out;
}

/* ----- simple (Home) setup -----
   The Home wizard never computes pay itself: it turns plain answers into
   ordinary calendar entries, and aggregate() does the math exactly as it does
   for the calendar. Two input methods:
   - rotation: the standard 7AM → 3PM → 10PM → rest cycle, anchored on any day
     the person works a 7AM. The cycle runs both ways from that day, so the
     whole period is filled, including the days before it. Real dates, so
     public holidays apply as usual.
   - totals: shift counts only. Shifts are spread across the period's regular
     (non-holiday) days in rotation order. With no real dates, holiday pay
     can't be known, so none is guessed. */

const dayOffset = (from, to) => Math.round((to - from) / 86400000);

/* Rotation entries for the whole period, given one day the person works a
   7AM: a "YYYY-MM-DD" key (any date, inside the period or not) or a day
   offset from the period start. Day 0 sits at rotation index (-offset) mod 4. */
function rotationEntries(period, am7Anchor, dist, fromKey) {
  const off = typeof am7Anchor === "string"
    ? dayOffset(period.start, fromYmd(am7Anchor))
    : Math.trunc(Number(am7Anchor) || 0);
  const all = autofillPattern(period, {
    startKey: ymd(period.start), pattern: "rotation", days: "rest",
    defaultDist: dist || "S", phase: ((-off % 4) + 4) % 4,
  });
  // fromKey: a rotation that starts partway through the period (a change of
  // watch or roster) covers only that day and after.
  if (!fromKey) return all;
  const out = {};
  for (const k of Object.keys(all)) if (k >= fromKey) out[k] = all[k];
  return out;
}

/* Entries for the period from a saved plan, day by day, so a rotation that
   changed partway through the period fills each side with its own cycle. */
function planEntries(period, plan, dist) {
  const out = {};
  for (const d of periodDays(period)) {
    const k = ymd(d);
    const slot = rotationSlot(k, plan);
    if (!slot || slot === "off") continue;
    const e = blankDay();
    e.dist = { am7: dist || "S", pm3: dist || "S", pm10: dist || "S" };
    e[slot] = true;
    out[k] = e;
  }
  return out;
}

/* ----- saved rotation -----
   A rotation is one anchor: any "YYYY-MM-DD" the person works a 7AM. The
   4-day cycle runs unbroken from it, so one anchor gives the slot for any
   date. Display only; pay is never derived from it.
   Rotations change, so what's saved is a plan: a list of
   { from, anchor } sorted by from, each holding from its first day
   ("YYYY-MM-DD", or "" for since always) until the next one starts. anchor
   null means no rotation then. Setting a rotation for a pay period starts a
   new entry on that period's first day, so earlier periods keep the
   rotation they had. Every reader below also takes a bare anchor string
   (one rotation for all time) or null. */
const ROTATION_SLOTS = ["am7", "pm3", "pm10", "off"];
const isDayKey = (k) => typeof k === "string" && /^\d{4}-\d{2}-\d{2}$/.test(k);

/* The anchor in effect on a date key, or null. */
function anchorAt(plan, key) {
  if (!plan) return null;
  if (typeof plan === "string") return plan;
  let a = null;
  for (const r of plan) {
    if (r.from <= key) a = r.anchor; else break;
  }
  return a;
}

/* The anchor in effect for a pay period (set per period, so its first day
   speaks for it). */
const periodRotation = (plan, period) => anchorAt(plan, ymd(period.start));

/* The most recent rotation in the plan, for pickers to start from on a
   period that has none of its own. */
function latestAnchor(plan) {
  if (!plan || typeof plan === "string") return plan || null;
  for (let i = plan.length - 1; i >= 0; i--) if (plan[i].anchor) return plan[i].anchor;
  return null;
}

/* Any shape (a plan, a bare anchor, null, or a hand-edited backup) as a
   clean plan: valid entries only, sorted, one per day, and no entry that
   repeats the rotation before it. */
function sanitizeRotations(v) {
  if (isDayKey(v)) return [{ from: "", anchor: v }];
  if (!Array.isArray(v)) return [];
  const byFrom = new Map();
  for (const r of v) {
    if (!r || typeof r !== "object") continue;
    const from = r.from === "" || r.from == null ? "" : r.from;
    if (from !== "" && !isDayKey(from)) continue;
    if (r.anchor != null && !isDayKey(r.anchor)) continue;
    byFrom.set(from, r.anchor || null);
  }
  const out = [];
  let prev = null;
  for (const from of [...byFrom.keys()].sort()) {
    const anchor = byFrom.get(from);
    // The same cycle from a different 7AM is still the same rotation.
    const same = prev && anchor
      ? ((dayOffset(fromYmd(prev), fromYmd(anchor)) % 4) + 4) % 4 === 0
      : prev === anchor;
    if (same) continue;
    out.push({ from, anchor });
    prev = anchor;
  }
  return out;
}

/* The plan with a rotation (anchor, or null to stop) set for one pay period
   and on until the next change already saved after it. Earlier periods are
   never touched. fromKey (optional, a day in the period) starts it partway
   through the period instead: the days before keep the rotation they had.
   Any change saved later in the same period is replaced, since the new
   rotation covers the rest of the period. */
function setRotationFrom(plan, period, anchor, fromKey) {
  const start = ymd(period.start), end = ymd(period.end);
  const from = fromKey && fromKey > start && fromKey <= end ? fromKey : start;
  const list = sanitizeRotations(plan).filter((r) => !(r.from >= from && r.from <= end));
  return sanitizeRotations([...list, { from, anchor: anchor || null }]);
}

/* Rotation changes saved partway through a pay period (after its first day),
   in date order: [{ from, anchor }]. */
function rotationChangesIn(plan, period) {
  if (!Array.isArray(plan)) return [];
  const start = ymd(period.start), end = ymd(period.end);
  return plan.filter((r) => r.from > start && r.from <= end);
}

/* Whether a plan has a rotation on any day of this pay period. */
const hasRotationIn = (plan, period) =>
  !!periodRotation(plan, period) || rotationChangesIn(plan, period).some((r) => r.anchor);

/* The rotation slot for a date key: "am7" | "pm3" | "pm10" | "off", or null
   when no rotation holds that day. */
function rotationSlot(key, plan) {
  const anchor = anchorAt(plan, key);
  if (!anchor) return null;
  const i = dayOffset(fromYmd(anchor), fromYmd(key));
  return ROTATION_SLOTS[((i % 4) + 4) % 4];
}

/* A day's overtime (extra) shifts: those the rotation doesn't call for (an
   off day's shift, or a second shift on a working day), as changed by hand
   in the day editor (see isOvertimeShift). Without a rotation, only shifts
   marked by hand. */
function extraShiftKeys(entry, slot) {
  if (!entry) return [];
  return SHIFT_KEYS.filter((k) => isOvertimeShift(entry, k, slot));
}

/* Per-period rotation facts for the UI: extra shift count and off days. */
function rotationStats(entries, period, anchor) {
  let extra = 0, off = 0;
  for (const d of periodDays(period)) {
    const k = ymd(d);
    const slot = rotationSlot(k, anchor);
    extra += extraShiftKeys(entries[k], slot).length;
    if (slot === "off") off++;
  }
  return { extra, off };
}

/* The first day in the period the rotation puts on a 7AM (for pickers):
   the period's own rotation, or else the latest one saved. */
function am7InPeriod(period, plan) {
  const anchor = periodRotation(plan, period) || latestAnchor(plan);
  if (!anchor) return null;
  const d = periodDays(period).find((x) => rotationSlot(ymd(x), anchor) === "am7");
  return d ? ymd(d) : null;
}

/* Days the totals path may place shifts on: every day that isn't a public
   holiday, so no holiday pay is ever implied by the placement. */
function regularDays(period) {
  return periodDays(period).filter((d) => !isJamaicaHoliday(d));
}
/* The night before a public holiday: a 10PM there runs into the holiday
   and earns holiday hours, so the totals path keeps 10PMs off these days. */
const holidayEve = (d) => isJamaicaHoliday(addDays(d, 1));

/* Validate shift totals against the period. Returns an error string or null.
   `pairs` = days with both a 3PM and a 10PM (these get the taxi deduction). */
function totalsError(period, t) {
  const n = (v) => Math.max(0, Math.trunc(Number(v) || 0));
  const pm3 = n(t.pm3), pm10 = n(t.pm10), am7 = n(t.am7), pairs = n(t.pairs);
  const days = regularDays(period);
  const len = days.length;
  const nights = days.filter((d) => !holidayEve(d)).length;
  if (pairs > Math.min(pm3, pm10)) return "Back-to-back days can't exceed your 3PM or 10PM count.";
  if (am7 + pm3 + pm10 - pairs > len) return `That's more shift days than the ${len} working days in this period.`;
  if (pm10 > nights) return `That's more 10PM shifts than the ${nights} nights in this period that don't run into a public holiday.`;
  return null;
}

/* Place shift totals on the calendar: one shift (or one 3PM+10PM pair) per
   day, interleaved in rotation order and spaced evenly across the period's
   regular days. Returns {} when the totals are invalid (see totalsError). */
function totalsEntries(period, t, dist) {
  if (totalsError(period, t)) return {};
  const n = (v) => Math.max(0, Math.trunc(Number(v) || 0));
  const pairs = n(t.pairs);
  const left = { am7: n(t.am7), pm3: n(t.pm3) - pairs, pm10: n(t.pm10) - pairs, pair: pairs };
  const order = ["am7", "pm3", "pm10", "pair"];
  const seq = [];
  while (order.some((k) => left[k] > 0)) {
    for (const k of order) if (left[k] > 0) { seq.push(k); left[k]--; }
  }
  const days = regularDays(period);
  const slots = seq.map((kind, i) => ({ kind, d: days[Math.floor((i * days.length) / seq.length)] }));
  // A 10PM that lands the night before a holiday swaps with the nearest
  // 7AM or 3PM on an ordinary night, or else moves to the nearest free
  // ordinary night (totalsError makes sure there is one).
  const nightly = (k) => k === "pm10" || k === "pair";
  const near = (i) => (a, b) => Math.abs(a.i - i) - Math.abs(b.i - i);
  slots.forEach((s, i) => {
    if (!nightly(s.kind) || !holidayEve(s.d)) return;
    const swap = slots.map((o, j) => ({ o, i: j }))
      .filter(({ o }) => !nightly(o.kind) && !holidayEve(o.d)).sort(near(i))[0];
    if (swap) { [s.kind, swap.o.kind] = [swap.o.kind, s.kind]; return; }
    const used = new Set(slots.map((o) => ymd(o.d)));
    const free = days.map((d, j) => ({ d, i: j }))
      .filter(({ d }) => !used.has(ymd(d)) && !holidayEve(d)).sort(near(days.indexOf(s.d)))[0];
    if (free) s.d = free.d;
  });
  const out = {};
  const d0 = dist || "S";
  slots.forEach(({ kind, d }) => {
    const e = blankDay();
    e.dist = { am7: d0, pm3: d0, pm10: d0 };
    if (kind === "pair") { e.pm3 = true; e.pm10 = true; } else e[kind] = true;
    out[ymd(d)] = e;
  });
  return out;
}

/* Write generated days into the saved map. keep=true leaves days that
   already have shifts alone; otherwise each generated day replaces its
   date's shifts. Days the fill doesn't cover are never touched. A filled
   day keeps its holiday override either way: like a pasted day, it belongs
   to the date, not the shifts (it's the person's own choice; dropping it
   would silently change holiday pay). */
function fillDays(entries, fill, keep) {
  const out = { ...entries };
  for (const [k, v] of Object.entries(fill)) {
    const cur = out[k];
    if (keep && hasShifts(cur)) continue;
    out[k] = cur && cur.holiday != null && v && v.holiday == null ? { ...v, holiday: cur.holiday } : v;
  }
  return out;
}

/* Merge generated entries into the saved map for one period. replace=true
   clears the period's days first (other periods are never touched);
   replace=false only fills days that have no shifts yet. */
function mergePeriodFill(entries, period, fill, replace, fromKey) {
  // fromKey: replace only from that day on (a rotation changed mid-period).
  return replace
    ? { ...clearPeriodEntries(entries, period, fromKey), ...fill }
    : fillDays(entries, fill, true);
}

/* ----- aggregate (calculation engine) ----- */
/* anchor (optional): the saved rotation plan (or one anchor), so shifts outside it can be counted
   as extra shifts. rates.otUnit "minutes" counts every shift to the whole
   minute and overtime on whole minutes over the threshold. */
function aggregate(entries, period, mode, basicDistance, counts, basePay, rates, anchor) {
  let calPm3 = 0, calPm10 = 0, cal7am = 0, calSd = 0, sameDayPair = 0;
  let shortPm3 = 0, longPm3 = 0, shortPm10 = 0, longPm10 = 0, shortAm7 = 0, longAm7 = 0;
  let totalHours = 0, holidayHours = 0;
  let sameDayPairLegSum = 0; // sum of actual leg rates for same-day 3PM+10PM pairs (advanced mode)
  // Shifts per duty mark, the hours on leave, and the shifts (and their
  // hours) given away on exchange leave, which are never counted.
  const duties = {};
  for (const k of DUTY_KEYS) duties[k] = 0;
  let leaveShifts = 0, leaveHours = 0, exchangedShifts = 0, exchangedHours = 0;
  // Shifts outside the rotation, and their hours, per shift and in all.
  const extraBy = {};
  for (const k of SHIFT_KEYS) extraBy[k] = { n: 0, h: 0 };
  let extraShifts = 0, extraHours = 0;
  // Overtime worked straight after a Straight Day, and on how many days.
  let sdOtTotal = 0, sdOtDays = 0;

  // Normalize rates so corrupted storage or imported data can never produce
  // negative pay or a divide-by-zero. threshold must stay > 0 (it divides).
  const nn = (v) => Math.max(0, Number(v) || 0);
  const R = {
    sp1: nn(rates.sp1),
    sp2: nn(rates.sp2),
    meal: nn(rates.meal),
    taxiShort: nn(rates.taxiShort),
    taxiLong: nn(rates.taxiLong),
    threshold: Number(rates.threshold) > 0 ? Number(rates.threshold) : DEFAULT_RATES.threshold,
  };
  // Counting in minutes: each shift's hours go to the nearest whole minute
  // (6.67h is 6h 40m), so the sums below are exact minutes.
  const byMin = inMinutes(rates);
  const toMin = (h) => Math.round(h * 60);
  const hrsOf = (e, k) => (byMin ? toMin(effHours(e, k)) / 60 : effHours(e, k));

  const days = periodDays(period);
  const dayHours = {}; // key -> hours for stripe viz
  const dayHolidayHours = {};
  // The shift log: one line per shift on the calendar, in date order and
  // then in the order the shifts start, with what each counted for. Its
  // hours, holiday hours, allowances and extra shifts add up to the totals
  // returned below (calc.test.js holds it to that). See shiftBreakdown.
  const shifts = [];

  for (const d of days) {
    const key = ymd(d);
    const e = entries[key];
    if (!e) continue;
    const isHol = e.holiday == null ? isJamaicaHoliday(d) : e.holiday;
    let h = 0, hHol = 0;
    // Each shift's own hours and holiday hours, for the log.
    const own = {};

    // Only shifts actually worked count below; one given away on exchange
    // leave is as if it weren't on the calendar (no hours, no allowance).
    const work = {};
    for (const k of SHIFT_KEYS) work[k] = worksShift(e, k);

    // Holiday pay (×2) covers every hour worked on a public holiday, the
    // rotation's own shift included. A 10PM crosses midnight, so each part
    // goes by the day it lands on: the hours before midnight by this day,
    // the rest by the next day (a holiday too, or not).
    const nextDate = addDays(d, 1);
    const nextEntry = entries[ymd(nextDate)];
    const nextHol = nextEntry?.holiday == null ? isJamaicaHoliday(nextDate) : nextEntry.holiday;

    // Allowance credit (SP1/SP2/meal/taxi): a shift counts as a FULL shift only
    // when more than half its standard hours were worked. Half or less earns no
    // allowance, but the actual hours below still count toward totals/overtime.
    // A shift on leave earns no allowance either. Its hours count as ordinary
    // hours (total and overtime), never holiday hours, even on a holiday.
    const credit = {}, onLeave = {};
    for (const k of SHIFT_KEYS) {
      const duty = shiftDuty(e, k);
      onLeave[k] = isLeave(duty);
      if (duty) duties[duty]++;
      if (e[k] && onLeave[k]) { leaveShifts++; leaveHours += hrsOf(e, k); }
      if (e[k] && !work[k]) { exchangedShifts++; exchangedHours += hrsOf(e, k); }
      credit[k] = work[k] && !onLeave[k] && effHours(e, k) > stdHours(k) / 2;
    }

    if (work.am7) {
      if (credit.am7) cal7am++;
      const ha = hrsOf(e, "am7");
      h += ha;
      if (isHol && !onLeave.am7) hHol += ha;
      own.am7 = { h: ha, hol: isHol && !onLeave.am7 ? ha : 0 };
      if (credit.am7) { if (e.dist?.am7 === "L") longAm7++; else shortAm7++; }
    }
    if (work.pm3) {
      if (credit.pm3) calPm3++;
      const hp3 = hrsOf(e, "pm3");
      h += hp3;
      if (isHol && !onLeave.pm3) hHol += hp3;
      own.pm3 = { h: hp3, hol: isHol && !onLeave.pm3 ? hp3 : 0 };
      if (credit.pm3) { if (e.dist?.pm3 === "L") longPm3++; else shortPm3++; }
    }
    if (work.pm10) {
      if (credit.pm10) calPm10++;
      // Single editable total, counted from the 10PM start: the first 2h
      // (or all of a shorter shift) fall before midnight, the rest after.
      // So leaving at 3AM is 2h + 3h, and staying on to 10AM is 2h + 10h.
      const tot = hrsOf(e, "pm10");
      const startSeg = Math.min(SHIFT_HOURS.pm10_start, tot);
      h += tot;
      own.pm10 = { h: tot, hol: 0 };
      // Both legs stay on this (start) day's total, holiday hours included.
      if (!onLeave.pm10) {
        if (isHol) { hHol += startSeg; own.pm10.hol += startSeg; }
        if (nextHol) { hHol += tot - startSeg; own.pm10.hol += tot - startSeg; }
      }
      if (credit.pm10) { if (e.dist?.pm10 === "L") longPm10++; else shortPm10++; }
      if (credit.pm10 && credit.pm3) {
        sameDayPair++;
        const r3  = (e.dist?.pm3  === "L") ? R.taxiLong : R.taxiShort;
        const r10 = (e.dist?.pm10 === "L") ? R.taxiLong : R.taxiShort;
        sameDayPairLegSum += r3 + r10;
      }
    }
    // A Straight Day (8:30AM–4:30PM) is all on its own day and, like a 7AM,
    // earns no SP1, SP2, meal or taxi; only its hours count.
    if (work.sd) {
      if (credit.sd) calSd++;
      const hs = hrsOf(e, "sd");
      h += hs;
      if (isHol && !onLeave.sd) hHol += hs;
      own.sd = { h: hs, hol: isHol && !onLeave.sd ? hs : 0 };
    }
    // Overtime straight after it runs from 4:30PM, so like a 10PM each part
    // goes by the day it falls on: up to 7h 30m on this day, the rest after
    // midnight. All of it stays on this day's total.
    const after = byMin ? toMin(sdOtHours(e)) / 60 : sdOtHours(e);
    let afterHol = 0;
    if (after > 0) {
      const sameDay = Math.min(after, SD_OT_SAME_DAY);
      h += after;
      if (isHol) { hHol += sameDay; afterHol += sameDay; }
      if (nextHol) { hHol += after - sameDay; afterHol += after - sameDay; }
      sdOtTotal += after;
      sdOtDays++;
    }

    const extraKeys = extraShiftKeys(e, rotationSlot(key, anchor));
    for (const k of extraKeys) {
      const hx = hrsOf(e, k);
      extraBy[k].n++; extraBy[k].h += hx;
      extraShifts++; extraHours += hx;
    }

    // This day's lines in the shift log. Allowances are each shift's own
    // share of the totals: SP1 on a 3PM, SP2 on a 10PM, meal on both, and
    // taxi at the distance in effect, except on a day with both a 3PM and
    // a 10PM, which pays no taxi on either (the same-day deduction).
    const pair = credit.pm3 && credit.pm10;
    for (const k of SHIFT_ORDER) {
      if (!e[k]) continue;
      const duty = shiftDuty(e, k);
      const s = { date: key, k, hours: own[k] ? own[k].h : 0, hol: own[k] ? own[k].hol : 0 };
      if (duty) s.duty = duty;
      if (!work[k]) { s.given = true; s.givenHours = hrsOf(e, k); }
      if (extraKeys.includes(k)) s.extra = true;
      if (work[k] && !onLeave[k] && !credit[k]) s.short = true;
      if (credit[k] && (k === "pm3" || k === "pm10")) {
        const dist = mode === "basic" ? (basicDistance === "L" ? "L" : "S") : (e.dist?.[k] === "L" ? "L" : "S");
        s.dist = dist;
        if (k === "pm3") s.sp1 = R.sp1; else s.sp2 = R.sp2;
        s.meal = R.meal;
        if (pair) s.pair = true;
        else s.taxi = dist === "L" ? R.taxiLong : R.taxiShort;
      }
      if (k === "sd" && after > 0) { s.after = after; s.afterHol = afterHol; }
      shifts.push(s);
    }

    totalHours += h;
    holidayHours += hHol;
    dayHours[key] = h;
    dayHolidayHours[key] = hHol;
  }

  const usedPm3 = calPm3, usedPm10 = calPm10;

  const sp1 = usedPm3 * R.sp1;
  const sp2 = usedPm10 * R.sp2;
  const meal = (usedPm3 + usedPm10) * R.meal;

  let taxiGross = 0;
  let taxiDeduct = 0;
  if (mode === "basic") {
    const rate = basicDistance === "L" ? R.taxiLong : R.taxiShort;
    // Taxi covers 3PM (finishes 10PM) and 10PM (finishes 7AM next morning)
    // shifts only. 7AM shifts are daytime commutes — no taxi allowance.
    taxiGross = (usedPm3 + usedPm10) * rate;
    taxiDeduct = sameDayPair * 2 * rate;
  } else {
    taxiGross =
      (shortPm3 + shortPm10) * R.taxiShort +
      (longPm3 + longPm10) * R.taxiLong;
    // Detailed mode: deduct exactly the two paired legs at their own distances.
    taxiDeduct = sameDayPairLegSum;
  }
  const taxi = Math.max(0, taxiGross - taxiDeduct);

  const allowanceSubtotal = sp1 + sp2 + meal + taxi;

  const monthlyBasic = Math.max(0, Number(basePay.monthly) || 0);
  const compulsory = Math.max(0, Number(basePay.compulsory) || 0);
  const baseSubtotal = monthlyBasic + compulsory;

  const hourlyRate = monthlyBasic > 0 ? monthlyBasic / R.threshold : 0;
  const nonHolidayHours = Math.max(0, totalHours - holidayHours);
  // In minutes, the threshold is whole minutes too (173.33h is 173h 20m),
  // and the difference is taken in integer minutes so no float dust is paid.
  const otHours = byMin
    ? Math.max(0, toMin(nonHolidayHours) - toMin(R.threshold)) / 60
    : Math.max(0, nonHolidayHours - R.threshold);
  const holidayPay = holidayHours * hourlyRate * 2;
  const overtimePay = otHours * hourlyRate * 1.5;
  const extraSubtotal = holidayPay + overtimePay;

  const grand = allowanceSubtotal + baseSubtotal + extraSubtotal;

  // A count left blank (or missing, e.g. from an imported file) isn't a
  // cross-check, so it can never flag a mismatch.
  const given = (v) => v != null && v !== "";
  const c = counts || {};
  // A roster lists the shifts worked, a short one included (it earns no
  // allowance, but it was still on the roster); leave and shifts given
  // away aren't worked.
  const roster = { am7: 0, pm3: 0, pm10: 0 };
  for (const s of shifts) if (s.k in roster && !s.given && !isLeave(s.duty)) roster[s.k]++;
  const mismatch = {
    pm3: given(c.pm3) && Number(c.pm3) !== roster.pm3,
    pm10: given(c.pm10) && Number(c.pm10) !== roster.pm10,
    am7: given(c.am7) && Number(c.am7) !== roster.am7,
  };
  const hasMismatch = mismatch.pm3 || mismatch.pm10 || mismatch.am7;

  return {
    cal: { pm3: calPm3, pm10: calPm10, am7: cal7am, sd: calSd, sameDayPair, shortPm3, longPm3, shortPm10, longPm10, shortAm7, longAm7 },
    dayHours, dayHolidayHours,
    sp1, sp2, meal, taxi, taxiGross, taxiDeduct,
    allowanceSubtotal,
    monthlyBasic, compulsory, baseSubtotal,
    totalHours, holidayHours, nonHolidayHours, otHours, hourlyRate,
    holidayPay, overtimePay, extraSubtotal,
    duties, leaveShifts, leaveHours, exchangedShifts, exchangedHours,
    extraShifts, extraHours, extraBy,
    sdOtHours: sdOtTotal, sdOtDays,
    shifts,
    grand,
    roster, mismatch, hasMismatch,
    rates, mode, basicDistance,
  };
}

/* ----- shift breakdown -----
   The shift log (totals.shifts) summed per shift type, for the breakdown
   on Home, a watch member's page and a saved result. Per type: n, the
   shifts that count toward hours (worked or on leave; one given away on
   exchange leave is counted apart, as given); extra, the overtime shifts
   among them, and their hours; hours and holiday hours; leave and short
   (half or less: no allowance) shifts; and the allowances they earned.
   Overtime after a Straight Day is its own line (after), and total adds
   everything up, so total.hours is the period's total hours. */
function shiftBreakdown(list) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  // extraAllow / extraHol: what the extra (overtime) shifts alone earned
  // and how much of their time fell on a holiday, for the table's own
  // extra-shift total.
  const blank = (k) => ({ k, n: 0, extra: 0, hours: 0, extraHours: 0, extraAllow: 0, extraHol: 0, hol: 0, leave: 0, short: 0, given: 0, givenHours: 0, allow: 0 });
  const by = {};
  for (const k of SHIFT_KEYS) by[k] = blank(k);
  const total = blank("all");
  const after = { days: 0, hours: 0, hol: 0 };
  for (const s of Array.isArray(list) ? list : []) {
    const row = s && by[s.k];
    if (!row) continue;
    for (const r of [row, total]) {
      if (s.given) { r.given++; r.givenHours += num(s.givenHours); continue; }
      r.n++;
      r.hours += num(s.hours);
      r.hol += num(s.hol);
      const allow = num(s.sp1) + num(s.sp2) + num(s.meal) + num(s.taxi);
      if (s.extra) { r.extra++; r.extraHours += num(s.hours); r.extraAllow += allow; r.extraHol += num(s.hol); }
      if (isLeave(s.duty)) r.leave++;
      if (s.short) r.short++;
      r.allow += allow;
    }
    if (num(s.after) > 0) { after.days++; after.hours += num(s.after); after.hol += num(s.afterHol); }
  }
  total.hours += after.hours;
  total.hol += after.hol;
  return { rows: SHIFT_KEYS.map((k) => by[k]).filter((r) => r.n > 0 || r.given > 0), after, total };
}

/* What a saved shift log is compared on, so History can tell when a
   saved result's breakdown no longer matches the calendar (a shift moved
   to another day, say, with the same pay). */
function shiftLogSig(list) {
  const c = (v) => Math.round((Number(v) || 0) * 100);
  return JSON.stringify((Array.isArray(list) ? list : []).map((s) => [
    s.date, s.k, c(s.hours), c(s.hol), !!s.extra, s.duty || "", !!s.given, !!s.short,
    c(s.sp1) + c(s.sp2) + c(s.meal) + c(s.taxi), c(s.after),
  ]));
}

/* A shift log from storage or a backup file, in the shape the breakdown
   reads: known shift keys and dates, numbers that are finite and >= 0,
   and flags that are true or absent. Anything else is dropped, so a
   hand-edited file can't break a saved result. */
function sanitizeShiftLog(list) {
  if (!Array.isArray(list)) return undefined;
  const n = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const out = [];
  for (const s of list) {
    if (!isPlainObj(s) || !DATE_KEY.test(String(s.date)) || !SHIFT_KEYS.includes(s.k)) continue;
    const r = { date: s.date, k: s.k, hours: n(s.hours) || 0, hol: n(s.hol) || 0 };
    if (typeof s.duty === "string" && Object.prototype.hasOwnProperty.call(DUTY_TYPES, s.duty)) r.duty = s.duty;
    for (const f of ["extra", "short", "pair", "given"]) if (s[f] === true) r[f] = true;
    if (r.given) r.givenHours = n(s.givenHours) || 0;
    if (s.dist === "S" || s.dist === "L") r.dist = s.dist;
    for (const f of ["sp1", "sp2", "meal", "taxi", "after", "afterHol"]) if (n(s[f]) !== undefined) r[f] = s[f];
    out.push(r);
  }
  return out;
}

/* ----- crew (several people on the same shift) -----
   The crew shares one shift calendar (crew.entries). Each member keeps only
   the days that differ for them in member.days: a day entry (leave, a swap,
   an extra shift), or null for a crew day they didn't work. Their own pay
   and taxi distance go with them. Pay is the same aggregate() run on each
   member's merged calendar, with one Short/Long distance per person. */
function blankCrew() { return { entries: {}, members: [], rotations: [], sortBy: "name", watch: "", station: "" }; }
function newMember(name, empNo) {
  return {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: String(name || "").trim(), empNo: String(empNo || "").trim(), rank: "",
    basePay: { monthly: "", compulsory: "" }, dist: "S", days: {},
  };
}

/* One member's calendar: the crew's days with theirs laid over them. */
function memberEntries(crewEntries, member) {
  const out = { ...(crewEntries || {}) };
  for (const [k, v] of Object.entries(member?.days || {})) {
    if (v) out[k] = v; else delete out[k];
  }
  return out;
}
function memberTotals(crewEntries, member, period, rates, anchor) {
  return aggregate(memberEntries(crewEntries, member), period, "basic", member?.dist === "L" ? "L" : "S", null, member?.basePay || {}, rates, anchor);
}

/* Two day entries that pay and read the same: the same shifts, duty marks,
   hours, overtime marks, overtime after a Straight Day and holiday setting.
   Per-shift distance is ignored (crew pay is Short/Long). */
function sameEntry(a, b) {
  const hol = (e) => (e && e.holiday != null ? !!e.holiday : null);
  if (hol(a) !== hol(b) || sdOtHours(a) !== sdOtHours(b)) return false;
  return SHIFT_KEYS.every((k) => {
    if (!!a?.[k] !== !!b?.[k]) return false;
    return !a?.[k] || (shiftDuty(a, k) === shiftDuty(b, k) && effHours(a, k) === effHours(b, k) && otSet(a, k) === otSet(b, k));
  });
}

/* Set one day for a member. A day that matches the crew's drops the
   override; an emptied day the crew works is kept as null (not worked). */
function setMemberDay(crewEntries, member, key, entry) {
  const days = { ...(member.days || {}) };
  const crewDay = crewEntries?.[key];
  const empty = !hasShifts(entry) && (entry?.holiday == null);
  if (empty ? !crewDay : sameEntry(entry, crewDay)) delete days[key];
  else days[key] = empty ? null : entry;
  return { ...member, days };
}

/* Days in the period where a member differs from the crew, oldest first. */
function memberDiffKeys(member, period) {
  const inPeriod = new Set(periodDays(period).map(ymd));
  return Object.keys(member?.days || {}).filter((k) => inPeriod.has(k)).sort();
}

/* Members ordered by name or employee number (numbers compare naturally,
   so "#9" comes before "#10"); people missing that field go last. */
function sortMembers(members, by) {
  const field = by === "empNo" ? "empNo" : "name";
  const cmp = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" });
  return [...(members || [])].sort((a, b) => {
    const x = a[field] || "", y = b[field] || "";
    if (!x !== !y) return x ? -1 : 1;
    return cmp(x, y) || cmp(a.name || "", b.name || "") || cmp(a.empNo || "", b.empNo || "");
  });
}

/* Accept a crew from storage or a backup file only in the expected shape, so
   a hand-edited file can't break the Crew screen. null when unusable. */
function sanitizeCrew(c) {
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  if (!isObj(c)) return null;
  const isKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k);
  // Days get the same cleaning as a restored backup's own days, so a
  // hand-edited file can't leave a malformed day on a watch calendar.
  const dayMap = (m, allowNull) => {
    if (!isObj(m)) return {};
    const out = sanitizeEntries(m);
    if (allowNull) for (const [k, v] of Object.entries(m)) if (isKey(k) && v === null) out[k] = null;
    return out;
  };
  const str = (v, n) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, n) : "");
  const money = (v) => str(v, 20).replace(/[^0-9.]/g, "");
  const seen = new Set();
  const members = (Array.isArray(c.members) ? c.members : []).filter(isObj).map((m, i) => {
    let id = str(m.id, 40) || `m${i}`;
    if (seen.has(id)) id = `${id}-${i}`;
    seen.add(id);
    return {
      id, name: str(m.name, 60), empNo: str(m.empNo, 30), rank: str(m.rank, 40),
      basePay: { monthly: money(m.basePay?.monthly), compulsory: money(m.basePay?.compulsory) },
      dist: m.dist === "L" ? "L" : "S",
      days: dayMap(m.days, true),
    };
  });
  return {
    entries: dayMap(c.entries, false),
    members,
    // rotationAnchor: one rotation for all time, from before rotations
    // were saved per period.
    rotations: sanitizeRotations(Array.isArray(c.rotations) ? c.rotations : c.rotationAnchor),
    sortBy: c.sortBy === "empNo" ? "empNo" : "name",
    watch: str(c.watch, 30), station: str(c.station, 40),
  };
}

/* A crew day copied from someone's own calendar: the shifts, which of them
   are overtime, and the holiday setting. Their leave, swaps, short hours and
   overtime after a Straight Day are personal. */
function crewDayFrom(e) {
  if (!hasShifts(e) && e?.holiday == null) return null;
  const d = blankDay();
  const ot = {};
  for (const k of SHIFT_KEYS) {
    d[k] = !!e[k];
    if (d[k] && otSet(e, k) != null) ot[k] = otSet(e, k);
  }
  if (Object.keys(ot).length) d.ot = ot;
  d.holiday = e.holiday == null ? null : !!e.holiday;
  return d;
}

/* How each duty mark is written on the JFB record sheet. */
const SHEET_CODES = { departmental: "D/L", vacation: "V/L", sick: "S/L", timeoff: "T/O", exchangeLeave: "Exc", exchangeFor: "Exc", orderly: "Ord" };
/* A date as the record sheet writes it: 19/6/26. */
const dmy = (d) => `${d.getDate()}/${d.getMonth() + 1}/${String(d.getFullYear()).slice(-2)}`;
/* "June 16, 2026 - July 15, 2026", as the record sheet's period line. */
function periodLong(period) {
  const f = (d) => `${monthNameLong(d.getMonth())} ${d.getDate()}, ${d.getFullYear()}`;
  return `${f(period.start)} - ${f(period.end)}`;
}

/* A person's shifts laid out for the record sheet: each shift's dates, split
   into regular time (the rotation's shift for that day) and overtime (shifts
   outside it, or marked overtime by hand). With a rotation, col is the 4-day
   cycle the date falls in, so each column reads 7AM → 3PM → 10PM like the
   paper sheet; without one, only shifts marked overtime by hand go under
   overtime. Shifts given away (Exc) stay where they'd have been worked.
   Each item: { d: "19/6/26", code: "D/L" | "" }. */
function shiftSheet(entries, period, anchor) {
  const blank = () => ({ am7: [], pm3: [], pm10: [], sd: [] });
  const regular = blank(), overtime = blank();
  let cycleStart = null;
  const periodAnchor = periodRotation(anchor, period);
  if (periodAnchor) {
    const off = dayOffset(fromYmd(periodAnchor), period.start);
    cycleStart = addDays(period.start, -(((off % 4) + 4) % 4));
  }
  for (const d of periodDays(period)) {
    const key = ymd(d), e = entries[key];
    if (!hasShifts(e)) continue;
    const slot = rotationSlot(key, anchor);
    for (const k of SHIFT_KEYS) {
      if (!e[k]) continue;
      const duty = shiftDuty(e, k);
      const item = { d: dmy(d), code: duty ? SHEET_CODES[duty] : "" };
      if (cycleStart) item.col = Math.floor(dayOffset(cycleStart, d) / 4);
      const set = otSet(e, k);
      ((set == null ? autoOvertime(k, slot) : set) ? overtime : regular)[k].push(item);
    }
  }
  return { regular, overtime };
}

/* One row per person for the crew report, in the given order. */
function crewRows(crew, period, rates, tax) {
  return sortMembers(crew.members, crew.sortBy).map((m) => {
    const t = memberTotals(crew.entries, m, period, rates, crew.rotations);
    const hasBasic = Number(t.monthlyBasic) > 0 && !!tax?.enabled;
    return {
      member: m, totals: t, net: hasBasic ? estimateNet(t, tax).net : null,
      sheet: shiftSheet(memberEntries(crew.entries, m), period, crew.rotations),
    };
  });
}

/* The crew's result for one period, as saved to History (the save adds its
   own `at`). The per-day hour maps and each person's day overrides only
   drive the screens, so they're left out; the sheet keeps what the Word
   record sheets need. Pass rows already worked out to save a second pass. */
function crewSnapshot(crew, period, rates, tax, rows) {
  return {
    periodKey: periodKey(period), period: periodLabel(period),
    watch: crew.watch || "", station: crew.station || "",
    rows: (rows || crewRows(crew, period, rates, tax)).map(({ member: m, totals, net, sheet }) => {
      // The record sheet (below) already lists every shift by date.
      const { dayHours, dayHolidayHours, mismatch, shifts, ...kept } = totals;
      return {
        member: { id: m.id, name: m.name, empNo: m.empNo, rank: m.rank || "", dist: m.dist },
        totals: { ...kept, rates: { ...totals.rates } }, net, sheet,
      };
    }),
  };
}
/* What a crew save is compared on to tell whether it's still current: who,
   their shifts, every line of pay and the hours that reach a report (a tax
   change moves only Est. net; a rate change can move money between lines;
   a short shift under the threshold moves only the hours). */
const SIG_FIELDS = ["sp1", "sp2", "meal", "taxi", "baseSubtotal", "holidayPay", "overtimePay", "grand", "otHours", "holidayHours", "totalHours", "sdOtHours"];
function crewSnapSig(snap) {
  const c = (v) => Math.round((Number(v) || 0) * 100);
  return JSON.stringify([
    snap?.watch || "", snap?.station || "",
    (snap?.rows || []).map((r) => [r.member?.id, r.member?.name, r.member?.empNo, r.member?.rank, r.member?.dist,
      SIG_FIELDS.map((k) => c(r.totals?.[k])), r.net == null ? null : c(r.net), r.totals?.duties, r.sheet]),
  ]);
}

/* Saved crew periods from storage or a backup file, in the shape the
   History screen and the Word export read. Rows missing their totals are
   dropped, totals keep only numbers, and one save per period is kept (the
   latest), each with its own `at` to be found by. */
function sanitizeCrewHistory(list) {
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  if (!Array.isArray(list)) return [];
  // Numbers only, one level down for the cal / duties / rates maps.
  const nums = (o, deep) => {
    const out = {};
    for (const [k, v] of Object.entries(isObj(o) ? o : {})) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
      else if (deep && isObj(v)) out[k] = nums(v, false);
      // otUnit (inside rates) keeps hours shown in the unit they were counted in.
      else if (typeof v === "string" && (k === "mode" || k === "basicDistance" || k === "otUnit")) out[k] = v.slice(0, 10);
    }
    return out;
  };
  const str = (v, n) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, n) : "");
  const items = (a) => (Array.isArray(a) ? a.filter(isObj).map((it) => ({
    d: str(it.d, 12), code: str(it.code, 6), ...(Number.isInteger(it.col) && it.col >= 0 ? { col: it.col } : {}),
  })) : []);
  const part = (p) => ({ am7: items(p?.am7), pm3: items(p?.pm3), pm10: items(p?.pm10), sd: items(p?.sd) });
  const seenAt = new Set();
  const all = list.filter((s) => isObj(s) && typeof s.periodKey === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.periodKey)).map((s, i) => {
    let at = str(s.at, 40);
    // A unique stand-in that still reads as a date (1970, plus i ms).
    if (!at || seenAt.has(at)) at = new Date(i).toISOString();
    seenAt.add(at);
    return { ...s, at };
  });
  const latest = {};
  for (const s of all) if (!latest[s.periodKey] || String(s.at) > String(latest[s.periodKey].at)) latest[s.periodKey] = s;
  return all.filter((s) => latest[s.periodKey] === s).map((s) => ({
    at: s.at,
    periodKey: s.periodKey, period: str(s.period, 60) || periodLabel(periodFor(fromYmd(s.periodKey))),
    watch: str(s.watch, 30), station: str(s.station, 40),
    rows: (Array.isArray(s.rows) ? s.rows : []).filter((r) => isObj(r) && isObj(r.totals) && isObj(r.totals.cal)).map((r) => ({
      member: {
        id: str(r.member?.id, 40), name: str(r.member?.name, 60), empNo: str(r.member?.empNo, 30),
        rank: str(r.member?.rank, 40), dist: r.member?.dist === "L" ? "L" : "S",
      },
      totals: nums(r.totals, true),
      net: Number.isFinite(r.net) ? r.net : null,
      sheet: { regular: part(r.sheet?.regular), overtime: part(r.sheet?.overtime) },
    })),
  }));
}

/* The crew as a CSV spreadsheet, one row per person. Amounts are plain
   numbers (no $ or commas) so a spreadsheet can add them up. A cell that
   starts like a formula is prefixed with ' so it's shown, never run. */
function crewCsv(rows, periodStr) {
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const n2 = (v) => (Math.round((Number(v) || 0) * 100) / 100).toFixed(2);
  const head = ["Period", "Name", "Employee no.", "Rank", "Taxi", "7AM", "3PM", "10PM", "Straight Day", "Leave shifts", "Exchanged out", "Hours", "OT after Straight Day",
    "SP1", "SP2", "Meal", "Taxi allowance", "Allowances", "Monthly basic", "Compulsory", "Holiday pay", "Overtime pay", "Gross", "Est. net",
    // Added later, so they come last: a sheet built on the columns above
    // keeps working.
    "Extra shifts", "Extra shift hours", "Holiday hours", "Overtime hours"];
  const lines = [head.map(cell).join(",")];
  for (const { member: m, totals: t, net } of rows) {
    lines.push([
      periodStr, m.name, m.empNo, m.rank || "", m.dist === "L" ? "Long" : "Short",
      t.cal.am7, t.cal.pm3, t.cal.pm10, t.cal.sd || 0, t.leaveShifts, t.exchangedShifts, n2(t.totalHours), n2(t.sdOtHours),
      n2(t.sp1), n2(t.sp2), n2(t.meal), n2(t.taxi), n2(t.allowanceSubtotal),
      n2(t.monthlyBasic), n2(t.compulsory), n2(t.holidayPay), n2(t.overtimePay), n2(t.grand),
      net == null ? "" : n2(net),
      Number(t.extraShifts) || 0, n2(t.extraHours), n2(t.holidayHours), n2(t.otHours),
    ].map(cell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/* The crew as plain text for pasting into a message: one block per person,
   then the crew's totals. */
function crewText(rows, periodStr) {
  const W = 38;
  const row = (label, value, indent = 2) => {
    const l = " ".repeat(indent) + label;
    const v = String(value);
    return l + " ".repeat(Math.max(1, W - l.length - v.length)) + v;
  };
  const rule = (ch) => ch.repeat(W);
  const lines = [rule("═"), "   NIGHT SHIFT — WATCH SUMMARY", `   Period: ${periodStr}`, `   ${rows.length} ${rows.length === 1 ? "person" : "people"}`, rule("═")];
  let allow = 0, gross = 0;
  for (const { member: m, totals: t, net } of rows) {
    allow += Number(t.allowanceSubtotal) || 0; gross += Number(t.grand) || 0;
    lines.push("", (m.rank ? `${m.rank} ` : "") + (m.name || "Unnamed") + (m.empNo ? ` · #${m.empNo}` : ""));
    lines.push(`  7AM ${t.cal.am7} · 3PM ${t.cal.pm3} · 10PM ${t.cal.pm10}${t.cal.sd > 0 ? ` · SD ${t.cal.sd}` : ""} · ${fmtDur(t.totalHours, t.rates)}`);
    if (t.extraShifts > 0) lines.push(`  ${t.extraShifts} extra shift${t.extraShifts === 1 ? "" : "s"} · ${fmtHM(t.extraHours)}`);
    if (t.sdOtHours > 0) lines.push(`  ${fmtHM(t.sdOtHours)} overtime after Straight Day`);
    if (t.holidayHours > 0) lines.push(`  ${fmtDur(t.holidayHours, t.rates)} holiday (×2)`);
    const off = [t.leaveShifts > 0 && `${t.leaveShifts} on leave`, t.exchangedShifts > 0 && `${t.exchangedShifts} exchanged out`].filter(Boolean);
    if (off.length) lines.push("  " + off.join(" · "));
    lines.push(row("Allowances", fmt(t.allowanceSubtotal)));
    if (Number(t.monthlyBasic) > 0 || Number(t.compulsory) > 0) {
      lines.push(row("Base pay", fmt(t.baseSubtotal)));
      if (t.extraSubtotal > 0) lines.push(row("Holiday + overtime", fmt(t.extraSubtotal)));
      lines.push(row("Gross", fmt(t.grand)));
      if (net != null) lines.push(row("Est. net", fmt(net)));
    }
  }
  lines.push("", rule("═"), row("WATCH ALLOWANCES", fmt(allow)), row("WATCH GROSS", fmt(gross)), rule("═"), "— Night Shift Calculator · Estimate only");
  return lines.join("\n");
}

/* ----- storage -----
   One-shot migration: when MIGRATION changes, rates and tax are force-reset to
   the new defaults. Everything else (entries, snapshots, templates, base pay,
   rates history, theme) is preserved. */
function loadState() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(STORAGE) || "{}"); } catch { s = {}; }
  if (!s || typeof s !== "object" || Array.isArray(s)) s = {};
  if (s._migratedAt !== MIGRATION) {
    s.rates = { ...DEFAULT_RATES };
    s.tax = { ...DEFAULT_TAX };
    s._migratedAt = MIGRATION;
    try { localStorage.setItem(STORAGE, JSON.stringify(s)); } catch {}
  }
  return s;
}
function saveState(s) {
  // Keep the one-shot migration marker through normal App saves. Without it,
  // every reload would treat persisted state as stale and reset custom rates.
  try { localStorage.setItem(STORAGE, JSON.stringify({ ...s, _migratedAt: MIGRATION })); } catch {}
}

/* ----- JM tax calculator (monthly) ----- */
function calcTax(grossMonthly, tx) {
  if (!grossMonthly || grossMonthly <= 0 || !tx?.enabled) {
    return { net: grossMonthly || 0, deductions: 0, lines: [] };
  }
  const lines = [];
  // Clamp config so a bad rate can't deduct more than gross, and no deduction
  // can go negative (which would inflate net pay). Percentages are bounded to
  // [0, 100]; caps and thresholds to >= 0.
  const pct = (v) => Math.min(100, Math.max(0, Number(v) || 0));
  const nonNeg = (v) => Math.max(0, Number(v) || 0);
  const nisPct = pct(tx.nis), nhtPct = pct(tx.nht), eduPct = pct(tx.eduTax), pensionPct = pct(tx.pension);
  const rate1 = pct(tx.payeRate1), rate2 = pct(tx.payeRate2);
  const nisCap = nonNeg(tx.nisCapMonthly), payeThreshold = nonNeg(tx.payeThreshold), payeBreak2 = nonNeg(tx.payeBreak2);
  // NIS — capped
  const nisBase = Math.min(grossMonthly, nisCap);
  const nis = nisBase * (nisPct / 100);
  lines.push({ label: "NIS", pct: nisPct, base: nisBase, value: nis, note: grossMonthly > nisCap ? "capped" : null });
  // NHT
  const nht = grossMonthly * (nhtPct / 100);
  lines.push({ label: "NHT", pct: nhtPct, base: grossMonthly, value: nht });
  // Education tax — on (gross - NIS - pension)
  const pension = grossMonthly * (pensionPct / 100);
  const eduBase = Math.max(0, grossMonthly - nis - pension);
  const eduTax = eduBase * (eduPct / 100);
  lines.push({ label: "Education Tax", pct: eduPct, base: eduBase, value: eduTax });
  if (pension > 0) lines.push({ label: "Pension", pct: pensionPct, base: grossMonthly, value: pension });
  // PAYE — bracket 1 from threshold to break point at rate1, bracket 2 above
  // the break point at rate2. Chargeable income deducts NIS and pension; NHT
  // and Education Tax are not deducted from the PAYE base.
  const aboveThreshold = Math.max(0, grossMonthly - payeThreshold - nis - pension);
  const bracket1Width = Math.max(0, payeBreak2 - payeThreshold);
  const inBracket1 = Math.min(aboveThreshold, bracket1Width);
  const inBracket2 = Math.max(0, aboveThreshold - bracket1Width);
  const paye1 = inBracket1 * (rate1 / 100);
  const paye2 = inBracket2 * (rate2 / 100);
  const paye = paye1 + paye2;
  if (paye1 > 0) lines.push({ label: `Income Tax @ ${rate1}%`, pct: rate1, base: inBracket1, value: paye1 });
  if (paye2 > 0) lines.push({ label: `Income Tax @ ${rate2}%`, pct: rate2, base: inBracket2, value: paye2 });
  const deductions = nis + nht + eduTax + pension + paye;
  return { net: grossMonthly - deductions, deductions, lines, nis, nht, eduTax, pension, paye };
}

/* Estimated net for a period's totals. Meal and taxi allowances are tax-free,
   so deductions are worked out on the rest of the gross (basic, compulsory,
   SP1/SP2, holiday and overtime pay) and taken off the full total. */
function estimateNet(totals, tx) {
  const grand = Number(totals?.grand) || 0;
  const exempt = Math.max(0, Number(totals?.meal) || 0) + Math.max(0, Number(totals?.taxi) || 0);
  const taxable = Math.max(0, grand - exempt);
  const r = calcTax(taxable, tx);
  return { ...r, taxable, exempt, net: grand - r.deductions };
}

/* ----- backup lists -----
   Past rates, templates and saved results from a backup file, kept only in
   the shape the screens read. A hand-edited or foreign file could otherwise
   hold an entry with no rates, no days or no totals, which would crash
   Settings, Templates or History the moment it's drawn. */
const isPlainObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/* Every rate a number >= 0 (a missing one falls back to its default, so it
   can't quietly pay $0); the threshold must stay above 0. */
function sanitizeRates(r) {
  const out = { ...DEFAULT_RATES };
  if (!isPlainObj(r)) return out;
  for (const k of Object.keys(DEFAULT_RATES)) {
    const n = Number(r[k]);
    if (r[k] !== "" && r[k] != null && Number.isFinite(n) && n >= 0 && (k !== "threshold" || n > 0)) out[k] = n;
  }
  return out;
}

function sanitizeRatesHistory(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => isPlainObj(e) && typeof e.effectiveFrom === "string" && DATE_KEY.test(e.effectiveFrom.slice(0, 10)))
    .map((e) => ({ effectiveFrom: e.effectiveFrom.slice(0, 10), rates: sanitizeRates(e.rates) }));
}

function sanitizeTemplates(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter((t) => isPlainObj(t) && isPlainObj(t.days)).map((t, i) => {
    let id = typeof t.id === "string" && t.id ? t.id.slice(0, 40) : `tpl-${i}`;
    if (seen.has(id)) id = `${id}-${i}`;
    seen.add(id);
    const days = {};
    for (let dow = 0; dow < 7; dow++) {
      const d = t.days[dow];
      if (!isPlainObj(d) || !hasShifts(d)) continue;
      const dist = {};
      for (const k of ["am7", "pm3", "pm10"]) dist[k] = d.dist?.[k] === "L" ? "L" : "S";
      days[dow] = { am7: !!d.am7, pm3: !!d.pm3, pm10: !!d.pm10, sd: !!d.sd, dist };
    }
    return { ...t, id, name: typeof t.name === "string" && t.name.trim() ? t.name.slice(0, 60) : "Template", days };
  });
}

/* Saved results need their totals and a unique `at` (History finds, opens
   and deletes each one by it). */
function sanitizeSnapshots(list) {
  if (!Array.isArray(list)) return [];
  const seenAt = new Set();
  return list.filter((s) => isPlainObj(s) && isPlainObj(s.totals)).map((s, i) => {
    let at = typeof s.at === "string" && !Number.isNaN(Date.parse(s.at)) ? s.at : "";
    // A unique stand-in that still reads as a date (1970, plus i ms).
    if (!at || seenAt.has(at)) at = new Date(i).toISOString();
    seenAt.add(at);
    const out = { ...s, at };
    // The shift log is drawn line by line, so it keeps only clean lines.
    if ("shifts" in out.totals) {
      const log = sanitizeShiftLog(out.totals.shifts);
      out.totals = { ...out.totals };
      if (log) out.totals.shifts = log; else delete out.totals.shifts;
    }
    if (typeof out.periodKey !== "string" || !DATE_KEY.test(out.periodKey)) delete out.periodKey;
    if (typeof out.period !== "string") out.period = out.periodKey ? periodLabel(periodFor(fromYmd(out.periodKey))) : "Saved result";
    // A pay slip check keeps only text and numbers: History shows its
    // notes as text, and anything else there (an object, say) would crash it.
    if (!isPlainObj(out.reconcile)) delete out.reconcile;
    else {
      const rc = {};
      for (const [k, v] of Object.entries(out.reconcile)) {
        if (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) rc[k] = v;
      }
      out.reconcile = rc;
    }
    return out;
  });
}

/* ----- Rate history lookup ----- */
/* The Past rates entry in force for a period, or null when none covers it
   (the current rates apply). Newest date first; on a date tie the entry
   saved last wins (an older backup can still hold two entries for one date). */
function rateEntryAt(period, ratesHistory) {
  if (!ratesHistory || ratesHistory.length === 0) return null;
  const sorted = ratesHistory
    .map((entry, i) => ({ entry, i }))
    .sort((a, b) => effDate(b.entry.effectiveFrom) - effDate(a.entry.effectiveFrom) || b.i - a.i);
  const hit = sorted.find(({ entry }) => effDate(entry.effectiveFrom) <= period.start);
  return hit ? hit.entry : null;
}
function ratesAt(period, ratesHistory, currentRates) {
  return rateEntryAt(period, ratesHistory)?.rates || currentRates;
}

/* ----- Templates ----- */
// Template shape: { id, name, days: { 0..6: { am7, pm3, pm10, sd, dist: {am7,pm3,pm10} } } }
function applyTemplate(template, period) {
  const out = {};
  for (const d of periodDays(period)) {
    const t = template.days[d.getDay()];
    if (!hasShifts(t)) continue;
    const e = blankDay();
    for (const k of SHIFT_KEYS) e[k] = !!t[k];
    e.dist = { am7: t.dist?.am7 || "S", pm3: t.dist?.pm3 || "S", pm10: t.dist?.pm10 || "S" };
    out[ymd(d)] = e;
  }
  return out;
}

/* Day-of-week pattern from the period: the first day of each weekday that
   has shifts (a day holding only a holiday override doesn't count). */
function extractTemplateFromWeek(entries, period) {
  const tdays = {};
  for (const d of periodDays(period)) {
    const dow = d.getDay();
    const e = entries[ymd(d)];
    if (!hasShifts(e) || tdays[dow]) continue;
    tdays[dow] = { am7: !!e.am7, pm3: !!e.pm3, pm10: !!e.pm10, sd: !!e.sd, dist: { ...(e.dist || {}) } };
  }
  return tdays;
}

/* ----- iCal export ----- */
function toICS(entries) {
  // A TZID must be defined in the file itself (RFC 5545), or Apple Calendar
  // and Outlook may read the times as floating or UTC. Jamaica keeps UTC−5
  // all year, with no daylight saving.
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Night Shift Calculator//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VTIMEZONE",
    "TZID:America/Jamaica",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0500",
    "TZNAME:EST",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
  const stamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const fmtDt = (d, h, m) => {
    const dt = new Date(d);
    dt.setHours(h, m || 0, 0, 0);
    const y = dt.getFullYear();
    const mo = pad(dt.getMonth() + 1);
    const da = pad(dt.getDate());
    const hh = pad(dt.getHours());
    const mm = pad(dt.getMinutes());
    return `${y}${mo}${da}T${hh}${mm}00`;
  };
  const tz = "America/Jamaica";
  const dutyNote = (e, k) => { const d = shiftDuty(e, k); return d ? ` (${DUTY_TYPES[d].label})` : ""; };
  for (const [key, e] of Object.entries(entries)) {
    if (!e) continue;
    const d = fromYmd(key);
    const next = addDays(d, 1);
    if (e.am7) {
      lines.push("BEGIN:VEVENT",
        `UID:nsc-${key}-am7@nightshift`,
        `DTSTAMP:${stamp}`,
        `DTSTART;TZID=${tz}:${fmtDt(d, 7)}`,
        `DTEND;TZID=${tz}:${fmtDt(d, 15)}`,
        `SUMMARY:7AM shift${dutyNote(e, "am7")}`,
        "END:VEVENT");
    }
    if (e.pm3) {
      lines.push("BEGIN:VEVENT",
        `UID:nsc-${key}-pm3@nightshift`,
        `DTSTAMP:${stamp}`,
        `DTSTART;TZID=${tz}:${fmtDt(d, 15)}`,
        `DTEND;TZID=${tz}:${fmtDt(d, 22)}`,
        `SUMMARY:3PM shift${dutyNote(e, "pm3")}`,
        "END:VEVENT");
    }
    if (e.pm10) {
      lines.push("BEGIN:VEVENT",
        `UID:nsc-${key}-pm10@nightshift`,
        `DTSTAMP:${stamp}`,
        `DTSTART;TZID=${tz}:${fmtDt(d, 22)}`,
        `DTEND;TZID=${tz}:${fmtDt(next, 7)}`,
        `SUMMARY:10PM shift${dutyNote(e, "pm10")}`,
        "END:VEVENT");
    }
    if (e.sd) {
      lines.push("BEGIN:VEVENT",
        `UID:nsc-${key}-sd@nightshift`,
        `DTSTAMP:${stamp}`,
        `DTSTART;TZID=${tz}:${fmtDt(d, 8, 30)}`,
        `DTEND;TZID=${tz}:${fmtDt(d, 16, 30)}`,
        `SUMMARY:Straight Day${dutyNote(e, "sd")}`,
        "END:VEVENT");
    }
    // Overtime after a Straight Day: from 4:30PM for as long as it ran
    // (setHours carries minutes past midnight into the next day).
    const after = Math.round(sdOtHours(e) * 60);
    if (after > 0) {
      lines.push("BEGIN:VEVENT",
        `UID:nsc-${key}-sdot@nightshift`,
        `DTSTAMP:${stamp}`,
        `DTSTART;TZID=${tz}:${fmtDt(d, 16, 30)}`,
        `DTEND;TZID=${tz}:${fmtDt(d, 16, 30 + after)}`,
        "SUMMARY:Overtime after Straight Day",
        "END:VEVENT");
    }
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

const _exports = {
  SHIFT_HOURS, PM10_TOTAL, MAX_SHIFT_HOURS, SHIFT_KEYS, stdHours, effHours,
  SD_OT_SAME_DAY, MAX_SD_OT, sdOtHours, SHIFT_CLASHES, SD_OT_BEFORE_PM10, sdOtMax, clashingShifts, withoutShift, toggleShift, otSet, autoOvertime, isOvertimeShift,
  LEAVE_TYPES, DUTY_TYPES, DUTY_KEYS, LEAVE_KEYS, shiftDuty, isLeave, isGivenAway, worksShift, hasShifts,
  SHIFTS, SHIFT_LABEL, SHIFT_ORDER, SHIFT_START, clockLabel, shiftSpan, afterSpan,
  JAMAICA_UTC_MIN, REMIND_BEFORE_MIN, shiftReminders,
  shiftBreakdown, shiftLogSig, sanitizeShiftLog,
  DEFAULT_RATES, DEFAULT_TAX, STORAGE, APP_VERSION,
  APP_CREDIT, CONTACT_EMAIL, JFB_LOGO,
  pad, ymd, fromYmd, effDate, addDays, sameDay, monthName, monthNameLong,
  periodFor, shiftPeriod, periodLabel, periodKey, periodDays,
  easterSunday, jamaicaHolidays, holidayName, isJamaicaHoliday, holidaysInPeriod,
  numFmt, fmtDate, fmt, fmtShort, fmtH, fmtH0, fmtHM, fmtHMc, fmtDur, OT_UNITS, inMinutes, summaryText,
  blankDay, sanitizeEntries, clearPeriodEntries, autofillPattern, aggregate,
  rotationEntries, planEntries, totalsError, totalsEntries, fillDays, mergePeriodFill,
  ROTATION_SLOTS, rotationSlot, extraShiftKeys, rotationStats, am7InPeriod,
  anchorAt, periodRotation, latestAnchor, sanitizeRotations, setRotationFrom, rotationChangesIn, hasRotationIn,
  sanitizeRates, sanitizeRatesHistory, sanitizeTemplates, sanitizeSnapshots,
  calcTax, estimateNet, rateEntryAt, ratesAt, applyTemplate, extractTemplateFromWeek, toICS,
  blankCrew, newMember, memberEntries, memberTotals, sameEntry, setMemberDay, memberDiffKeys,
  sortMembers, sanitizeCrew, crewDayFrom, crewRows, crewCsv, crewText,
  SHEET_CODES, dmy, periodLong, shiftSheet, crewSnapshot, crewSnapSig, sanitizeCrewHistory,
  loadState, saveState,
};

if (typeof window !== "undefined") Object.assign(window, _exports);
if (typeof module !== "undefined" && module.exports) module.exports = _exports;
