const assert = require("assert");
const {
  aggregate,
  calcTax,
  estimateNet,
  DEFAULT_TAX,
  summaryText,
  fmtShort,
  CONTACT_EMAIL,
  ratesAt,
  periodFor,
  fromYmd,
  clearPeriodEntries,
  loadState,
  saveState,
  STORAGE,
  autofillPattern,
  rotationEntries,
  totalsError,
  totalsEntries,
  mergePeriodFill,
  ymd,
  fmt,
  rotationSlot,
  extraShiftKeys,
  rotationStats,
  am7InPeriod,
  shiftDuty,
  isLeave,
  isGivenAway,
  worksShift,
  LEAVE_KEYS,
  DUTY_KEYS,
  DUTY_TYPES,
  toICS,
  hasShifts,
  fillDays,
  rateEntryAt,
  applyTemplate,
  extractTemplateFromWeek,
  fmtH0,
  fmtHM,
  fmtHMc,
  fmtDur,
  memberTotals,
  newMember,
  blankDay,
  DEFAULT_RATES,
  jamaicaHolidays,
  isJamaicaHoliday,
  toggleShift,
  clashingShifts,
  sdOtMax,
  SD_OT_BEFORE_PM10,
  MAX_SD_OT,
} = require("./helpers.jsx");

function round2(n) {
  return Math.round(n * 100) / 100;
}

function validateBasic(all3, all10, extra10After3) {
  return extra10After3 <= Math.min(all3, all10);
}

function computeBasic(all3, all10, extra10After3) {
  const SP1 = 66.6,
    SP2 = 200,
    MEAL = 950,
    TAXI = 950;
  return round2(
    all3 * SP1 +
      all10 * SP2 +
      (all3 + all10) * MEAL +
      Math.max(0, all3 + all10 - extra10After3 * 2) * TAXI,
  );
}

function computeEstimatedNetPay(grossMonthly) {
  const PAYE_THRESHOLD_MONTHLY = 1902360 / 12;
  const PAYE_BAND_LIMIT_MONTHLY = 6000000 / 12;
  const PAYE_RATE_LOWER = 0.25;
  const PAYE_RATE_UPPER = 0.3;
  const NIS_RATE = 0.03;
  const NIS_ANNUAL_CAP = 5000000;
  const NHT_RATE = 0.02;
  const EDU_TAX_RATE = 0.0225;
  const gross = Math.max(0, grossMonthly);
  const nisMonthlyCap = NIS_ANNUAL_CAP / 12;
  const nisMonthly = Math.min(gross, nisMonthlyCap) * NIS_RATE;
  const nhtMonthly = gross * NHT_RATE;
  // Education Tax base excludes NIS (and pension); mirrors calcTax in helpers.jsx.
  const eduTaxMonthly = Math.max(0, gross - nisMonthly) * EDU_TAX_RATE;
  // PAYE chargeable income deducts only the threshold and NIS — NHT and
  // Education Tax are NOT deductible from the PAYE base (JM rules).
  const chargeableIncome = Math.max(
    0,
    gross - PAYE_THRESHOLD_MONTHLY - nisMonthly,
  );
  const bandWidth = PAYE_BAND_LIMIT_MONTHLY - PAYE_THRESHOLD_MONTHLY;
  const lowerBand = Math.min(chargeableIncome, bandWidth);
  const upperBand = Math.max(0, chargeableIncome - bandWidth);
  const payeMonthly = lowerBand * PAYE_RATE_LOWER + upperBand * PAYE_RATE_UPPER;
  return round2(gross - nisMonthly - nhtMonthly - eduTaxMonthly - payeMonthly);
}

// Existing sanity checks
assert.strictEqual(computeBasic(0, 0, 0), 0);
assert.strictEqual(computeBasic(1, 1, 0), 4066.6);
assert.strictEqual(computeBasic(2, 2, 2), 4333.2);
assert.strictEqual(validateBasic(3, 2, 2), true);
assert.strictEqual(validateBasic(3, 2, 3), false);
assert.strictEqual(computeEstimatedNetPay(0), 0);
assert.strictEqual(computeEstimatedNetPay(50000), 46408.75);
assert.strictEqual(computeEstimatedNetPay(200000), 176767.5);
assert.strictEqual(computeEstimatedNetPay(800000), 582163.75);

// Direct coverage of the shipping tax engine (calcTax) — guards the real
// function rather than a parallel reimplementation.
const taxNear = (g, expected) =>
  assert.ok(
    Math.abs(calcTax(g, DEFAULT_TAX).net - expected) < 0.01,
    `calcTax(${g}).net = ${calcTax(g, DEFAULT_TAX).net}, expected ~${expected}`,
  );
taxNear(0, 0);
taxNear(50000, 46408.75);
taxNear(200000, 176767.5);
taxNear(800000, 582163.75);

// computeEstimatedNetPay must mirror calcTax (pension = 0) at every level.
for (const g of [0, 50000, 200000, 800000, 1234567]) {
  assert.ok(
    Math.abs(computeEstimatedNetPay(g) - calcTax(g, DEFAULT_TAX).net) < 0.01,
    `tax model drift at ${g}: ${computeEstimatedNetPay(g)} vs ${calcTax(g, DEFAULT_TAX).net}`,
  );
}

// Disabling tax returns gross unchanged.
assert.strictEqual(
  calcTax(200000, { ...DEFAULT_TAX, enabled: false }).net,
  200000,
);

// Upgrade-plan section 2: test coverage expansion for allowance combinations
assert.strictEqual(computeBasic(3, 0, 0), 5899.8); // SP1-only
assert.strictEqual(computeBasic(0, 4, 0), 8400); // SP2-only
assert.strictEqual(computeBasic(5, 5, 3), 14633); // mixed shifts + reduced taxi trips
assert.strictEqual(computeBasic(7, 2, 0), 17966.2);
assert.strictEqual(computeBasic(7, 2, 2), 14166.2);

// edge cases: zero counts and extra10After3 values beyond effective taxi reduction range
assert.strictEqual(computeBasic(0, 5, 0), 10500);
assert.strictEqual(computeBasic(5, 0, 0), 9833);
assert.strictEqual(computeBasic(1, 1, 8), 2166.6); // taxi floor at zero, never negative

// validation boundaries
assert.strictEqual(validateBasic(0, 0, 0), true);
assert.strictEqual(validateBasic(1, 0, 0), true);
assert.strictEqual(validateBasic(1, 0, 1), false);

// PAYE band threshold boundary checks
const PAYE_BAND_LIMIT_MONTHLY = 6000000 / 12;
const PAYE_THRESHOLD_MONTHLY = 1902360 / 12;
const NIS_RATE = 0.03;
const NHT_RATE = 0.02;
const EDU_TAX_RATE = 0.0225;
const taxableDeductionRate = NIS_RATE + NHT_RATE + EDU_TAX_RATE;
const grossAtUpperBandStart =
  (PAYE_THRESHOLD_MONTHLY + PAYE_BAND_LIMIT_MONTHLY) /
  (1 - taxableDeductionRate);

const netAtUpperBandStart = computeEstimatedNetPay(grossAtUpperBandStart);
const netAboveUpperBandStart = computeEstimatedNetPay(
  grossAtUpperBandStart + 1000,
);
assert.ok(netAboveUpperBandStart > netAtUpperBandStart);

// Holiday-hours rule: every hour worked on a public holiday earns holiday pay
// (×2), the rotation's own shift included. A 10PM is split at midnight and
// each part goes by the day it lands on (2h before midnight, 7h after).
const HOL_PERIOD = { start: new Date(2026, 4, 16), end: new Date(2026, 5, 15) };
const HOL_COUNTS = { am7: "", pm3: "", pm10: "" };
const HOL_BASEPAY = { monthly: 173330, compulsory: 0 }; // hourlyRate = 1000 exactly
const HOL_RATES = {
  sp1: 66.6,
  sp2: 200,
  meal: 950,
  taxiShort: 950,
  taxiLong: 2000,
  threshold: 173.33,
};
const D = (opts = {}) => ({
  am7: !!opts.am7,
  pm3: !!opts.pm3,
  pm10: !!opts.pm10,
  holiday: opts.holiday ?? null,
  dist: { am7: "S", pm3: "S", pm10: "S" },
  ...(opts.hours ? { hours: opts.hours } : {}),
});
const HOL = "2026-05-25"; // Labour Day (JM): the 23rd is a Saturday, kept on the Monday
const PREV = "2026-05-24";
const PLAIN = "2026-05-20";
const agg = (entries) =>
  aggregate(
    entries,
    HOL_PERIOD,
    "basic",
    "S",
    HOL_COUNTS,
    HOL_BASEPAY,
    HOL_RATES,
  );
const agg2 = (entries, rates, basePay) =>
  aggregate(entries, HOL_PERIOD, "basic", "S", HOL_COUNTS, basePay, rates);
const holNear = (actual, expected) =>
  assert.ok(Math.abs(actual - expected) < 0.01);

// 1. Non-holiday baseline: nothing counts as holiday hours.
let r = agg({ [PLAIN]: D({ am7: 1, pm3: 1, pm10: 1 }) });
assert.strictEqual(r.holidayHours, 0);
holNear(r.holidayPay, 0);

// 2. Lone 10PM on a holiday → its 2h before midnight; the 7h after land on
//    the 26th, an ordinary day.
r = agg({ [HOL]: D({ pm10: 1, holiday: true }) });
assert.strictEqual(r.holidayHours, 2);
holNear(r.holidayPay, 4000);

// 3. Lone 7AM on a holiday (the rotation's regular shift) → all 8h.
r = agg({ [HOL]: D({ am7: 1, holiday: true }) });
assert.strictEqual(r.holidayHours, 8);
holNear(r.holidayPay, 16000);
assert.strictEqual(r.nonHolidayHours, 0);

// 4. Lone 3PM on a holiday → all 7h.
r = agg({ [HOL]: D({ pm3: 1, holiday: true }) });
assert.strictEqual(r.holidayHours, 7);

// 5. 7AM + 3PM on a holiday → 8h + 7h.
r = agg({ [HOL]: D({ am7: 1, pm3: 1, holiday: true }) });
assert.strictEqual(r.holidayHours, 15);
holNear(r.holidayPay, 30000);

// 6. 7AM + 3PM + 10PM on a holiday → 8h + 7h + 10PM start (2h) = 17h.
r = agg({ [HOL]: D({ am7: 1, pm3: 1, pm10: 1, holiday: true }) });
assert.strictEqual(r.holidayHours, 17);
holNear(r.holidayPay, 34000);
assert.strictEqual(r.dayHolidayHours[HOL], 17);
assert.strictEqual(r.totalHours, 24); // am7 8 + pm3 7 + pm10 9
assert.strictEqual(r.nonHolidayHours, 7); // the 10PM's 7h on the 26th

// 7. 10PM the night before a holiday: its 7h after midnight are worked on
//    the holiday. They stay on the start day's total (and its marker).
r = agg({ [PREV]: D({ pm10: 1 }) });
assert.strictEqual(r.holidayHours, 7);
holNear(r.holidayPay, 14000);
assert.strictEqual(r.dayHolidayHours[PREV], 7);
assert.strictEqual(r.totalHours, 9);
// ...unless the next day is set as not a holiday.
r = agg({ [PREV]: D({ pm10: 1 }), [HOL]: D({ holiday: false }) });
assert.strictEqual(r.holidayHours, 0);
// ...then a 7AM on the holiday is 8h more.
r = agg({ [PREV]: D({ pm10: 1 }), [HOL]: D({ am7: 1, holiday: true }) });
assert.strictEqual(r.holidayHours, 15);
assert.strictEqual(r.dayHolidayHours[HOL], 8);

// 8. Two holidays in a row (a 10PM on Christmas runs into Boxing Day): all
//    9h are holiday hours.
r = aggregate(
  { "2026-12-25": D({ pm10: 1 }) },
  { start: new Date(2026, 11, 16), end: new Date(2027, 0, 15) },
  "basic",
  "S",
  HOL_COUNTS,
  HOL_BASEPAY,
  HOL_RATES,
);
assert.strictEqual(r.holidayHours, 9);

// Weekend public holidays are kept on the weekday the Holidays (Public
// General) Act moves them to: Labour Day from a Saturday or Sunday to the
// Monday; New Year's, Emancipation, Independence and Christmas Day from a
// Sunday to the Monday; Christmas on a Sunday makes the 26th and 27th the
// holidays; Boxing Day on a Sunday moves to the 27th. Saturdays otherwise
// stay. Checked against the Ministry of Labour's announcements (Labour Day
// 2021 on Mon 24 May, Independence Day 2023 on Mon 7 Aug, Christmas 2022
// on Mon 26 and Tue 27 Dec, Boxing Day 2021 on Mon 27 Dec).
{
  const names = (y) =>
    Object.fromEntries(
      jamaicaHolidays(y).list.map((h) => [ymd(h.date), h.name]),
    );
  const y21 = names(2021),
    y22 = names(2022),
    y23 = names(2023),
    y26 = names(2026),
    y27 = names(2027),
    y28 = names(2028);
  assert.strictEqual(y21["2021-05-24"], "Labour Day (observed)");
  assert.strictEqual(y26["2026-05-25"], "Labour Day (observed)");
  assert.strictEqual(y26["2026-05-23"], undefined);
  assert.ok(!isJamaicaHoliday(fromYmd("2026-05-23")));
  assert.ok(isJamaicaHoliday(fromYmd("2026-05-25")));
  assert.strictEqual(y28["2028-05-23"], "Labour Day"); // a Tuesday
  assert.strictEqual(y26["2026-08-01"], "Emancipation Day"); // Saturday stays
  assert.strictEqual(y27["2027-08-02"], "Emancipation Day (observed)");
  assert.strictEqual(y23["2023-08-07"], "Independence Day (observed)");
  assert.strictEqual(y28["2028-08-07"], "Independence Day (observed)");
  assert.strictEqual(y23["2023-01-02"], "New Year's Day (observed)");
  assert.strictEqual(y28["2028-01-01"], "New Year's Day"); // Saturday stays
  assert.strictEqual(y22["2022-12-25"], undefined);
  assert.strictEqual(y22["2022-12-26"], "Christmas Day (observed)");
  assert.strictEqual(y22["2022-12-27"], "Boxing Day (observed)");
  assert.strictEqual(y21["2021-12-25"], "Christmas Day"); // Saturday stays
  assert.strictEqual(y21["2021-12-27"], "Boxing Day (observed)");
  assert.strictEqual(y26["2026-12-26"], "Boxing Day"); // Saturday stays
  // Ten holidays every year, never two on one date.
  for (let y = 2020; y <= 2035; y++) {
    assert.strictEqual(Object.keys(names(y)).length, 10, `holidays in ${y}`);
  }
}

// Partial-hours rule: actual hours always count toward total/overtime/holiday
// hours, but a shift earns its full per-shift allowance only when MORE THAN half
// its standard hours were worked (half or less => no allowance credit).

// Backward compat: an entry with no hours override uses the standard hours.
r = agg({ [PLAIN]: D({ am7: 1 }) });
assert.strictEqual(r.totalHours, 8);
assert.strictEqual(r.cal.am7, 1);

// Worked more than half (6h of 8h): full allowance credit, actual hours total.
r = agg({ [PLAIN]: D({ am7: 1, hours: { am7: 6 } }) });
assert.strictEqual(r.totalHours, 6);
assert.strictEqual(r.cal.am7, 1);

// Worked exactly half (4h of 8h) or less: hours count, but no allowance credit.
r = agg({ [PLAIN]: D({ am7: 1, hours: { am7: 4 } }) });
assert.strictEqual(r.totalHours, 4);
assert.strictEqual(r.cal.am7, 0);
r = agg({ [PLAIN]: D({ am7: 1, hours: { am7: 3 } }) });
assert.strictEqual(r.totalHours, 3);
assert.strictEqual(r.cal.am7, 0);

// A half-or-less pm3 shift earns no SP1/meal; a >half one does.
let rNone = agg({ [PLAIN]: D({ pm3: 1, hours: { pm3: 3 } }) }); // 3 <= 3.5
let rFull = agg({ [PLAIN]: D({ pm3: 1, hours: { pm3: 4 } }) }); // 4 > 3.5
assert.strictEqual(rNone.cal.pm3, 0);
holNear(rNone.sp1, 0);
assert.strictEqual(rFull.cal.pm3, 1);
holNear(rFull.sp1, HOL_RATES.sp1);

// Invalid/blank override falls back to the standard hours.
r = agg({ [PLAIN]: D({ pm3: 1, hours: { pm3: "" } }) });
assert.strictEqual(r.totalHours, 7);
r = agg({ [PLAIN]: D({ pm3: 1, hours: { pm3: "abc" } }) });
assert.strictEqual(r.totalHours, 7);
// One shift can't run past a day: a typo like "77" counts as 24h, not 77.
r = agg({ [PLAIN]: D({ pm3: 1, hours: { pm3: "77" } }) });
assert.strictEqual(r.totalHours, 24);
r = agg({ [PLAIN]: D({ pm10: 1, hours: { pm10: 24 } }) });
assert.strictEqual(r.totalHours, 24);

// pm10 partial on a holiday (am7 + pm10): pm10 total 6h, counted from its
// 10PM start, so 10PM–midnight (2h) is holiday pay, on top of the 7AM's 8h.
// The other 4h (midnight–4AM) land on the 26th, an ordinary day.
r = agg({ [HOL]: D({ am7: 1, pm10: 1, holiday: true, hours: { pm10: 6 } }) });
holNear(r.holidayHours, 8 + 2);
assert.strictEqual(r.totalHours, 8 + 6);
assert.strictEqual(r.cal.pm10, 1); // 6 > 4.5 => full allowance credit

// A short 10PM the night before a holiday: in from 10PM, left at 3AM (5h).
// Midnight–3AM (3h) is on the holiday; 10PM–midnight isn't.
r = agg({ [PREV]: D({ pm10: 1, hours: { pm10: "5" } }) });
holNear(r.holidayHours, 3);
assert.strictEqual(r.totalHours, 5);
// Shorter than 2h: all of it is before midnight, none on the holiday.
r = agg({ [PREV]: D({ pm10: 1, hours: { pm10: "1.5" } }) });
holNear(r.holidayHours, 0);
// Held over to 10AM (12h) on a holiday's eve: 2h before midnight, 10h on it.
r = agg({ [PREV]: D({ pm10: 1, hours: { pm10: "12" } }) });
holNear(r.holidayHours, 10);
// The standard 9h still splits 2h + 7h.
r = agg({ [PREV]: D({ pm10: 1 }) });
holNear(r.holidayHours, 7);
r = agg({ [HOL]: D({ pm10: 1, holiday: true }) });
holNear(r.holidayHours, 2);

// pm10 worked half or less (4h <= 4.5) earns no allowance credit.
r = agg({ [PLAIN]: D({ pm10: 1, hours: { pm10: 4 } }) });
assert.strictEqual(r.cal.pm10, 0);
assert.strictEqual(r.totalHours, 4);

// Input-validation guards: bad rates/tax (via Settings, import, or corrupted
// storage) must never yield NaN/Infinity or negative pay.
const GUARD_RATES = {
  sp1: 66.6,
  sp2: 200,
  meal: 950,
  taxiShort: 950,
  taxiLong: 2000,
  threshold: 173.33,
};
const oneShift = { [PLAIN]: D({ am7: 1, pm3: 1 }) }; // 15h on a non-holiday day

// threshold = 0 must not divide into Infinity/NaN (was: hourlyRate=Infinity → NaN grand).
let g = agg2(
  oneShift,
  { ...GUARD_RATES, threshold: 0 },
  { monthly: 173330, compulsory: 0 },
);
assert.ok(Number.isFinite(g.hourlyRate), "hourlyRate finite when threshold=0");
assert.ok(Number.isFinite(g.holidayPay), "holidayPay finite when threshold=0");
assert.ok(Number.isFinite(g.grand), "grand finite when threshold=0");

// Negative threshold falls back to default; OT is not inflated.
g = agg2(
  oneShift,
  { ...GUARD_RATES, threshold: -100 },
  { monthly: 173330, compulsory: 0 },
);
assert.strictEqual(g.otHours, 0);

// Negative allowance rates clamp to 0 (never a negative allowance).
g = agg2(
  oneShift,
  { ...GUARD_RATES, sp1: -100, meal: -50 },
  { monthly: 0, compulsory: 0 },
);
assert.ok(g.sp1 >= 0 && g.meal >= 0 && g.allowanceSubtotal >= 0);

// Negative base pay is treated as 0.
g = agg2(oneShift, GUARD_RATES, { monthly: -5000, compulsory: -100 });
assert.strictEqual(g.monthlyBasic, 0);
assert.strictEqual(g.compulsory, 0);
assert.ok(g.hourlyRate >= 0 && g.holidayPay >= 0);

// Tax rate > 100% can't deduct more than gross from that line.
let tr = calcTax(100000, { ...DEFAULT_TAX, nis: 150 });
assert.ok(tr.nis <= 100000, "NIS clamped so it can't exceed gross");

// Negative tax rate can't create a refund (negative deduction).
tr = calcTax(100000, { ...DEFAULT_TAX, nis: -10 });
assert.ok(tr.nis >= 0, "NIS deduction never negative");
assert.ok(tr.deductions >= 0, "total deductions never negative");

// summaryText: tidy breakdown with a Total line; Estimated Net only when
// provided; never emits NaN/undefined.
const stTotals = agg2(oneShift, GUARD_RATES, {
  monthly: 173330,
  compulsory: 0,
});
const stWithNet = summaryText(stTotals, "May 16 – Jun 15, 2026", 150000);
assert.ok(stWithNet.includes("GROSS TOTAL"));
assert.ok(stWithNet.includes("Estimated Net"));
assert.ok(!/NaN|undefined/.test(stWithNet));
const stNoNet = summaryText(stTotals, "May 16 – Jun 15, 2026");
assert.ok(!stNoNet.includes("Estimated Net"));

// ratesAt: effective-from dates are parsed as LOCAL midnight (like period.start),
// so a rate effective on the same date a period starts must apply on that date —
// regardless of the host machine's timezone.
const currentRates = {
  sp1: 1,
  sp2: 1,
  meal: 1,
  taxiShort: 1,
  taxiLong: 1,
  threshold: 173.33,
};
const aprRates = { ...currentRates, sp1: 50 };
const mayRates = { ...currentRates, sp1: 99 };
const history = [
  { effectiveFrom: "2026-04-16", rates: aprRates },
  { effectiveFrom: "2026-05-16", rates: mayRates },
];
// Period starting on the May boundary date picks the May rates (boundary is inclusive).
assert.strictEqual(
  ratesAt(periodFor(fromYmd("2026-05-16")), history, currentRates).sp1,
  99,
  "ratesAt: period starting on effective date uses that date's rates",
);
// Period starting on the April boundary date picks the April rates.
assert.strictEqual(
  ratesAt(periodFor(fromYmd("2026-04-16")), history, currentRates).sp1,
  50,
  "ratesAt: April period uses April rates",
);
// A future-only effective date falls back to currentRates.
assert.strictEqual(
  ratesAt(
    periodFor(fromYmd("2026-03-16")),
    [{ effectiveFrom: "2026-05-16", rates: mayRates }],
    currentRates,
  ).sp1,
  1,
  "ratesAt: future-only history falls back to current rates",
);
// Empty/absent history returns current rates.
assert.strictEqual(
  ratesAt(periodFor(fromYmd("2026-05-16")), [], currentRates).sp1,
  1,
);

// Resetting the current period must preserve shifts stored for other periods.
const resetPeriod = periodFor(fromYmd("2026-05-20"));
const entriesAcrossPeriods = {
  "2026-05-15": D({ pm3: 1 }), // preceding period
  "2026-05-16": D({ am7: 1 }), // current period boundary
  "2026-06-15": D({ pm10: 1 }), // current period boundary
  "2026-06-16": D({ pm3: 1 }), // following period
};
assert.deepStrictEqual(clearPeriodEntries(entriesAcrossPeriods, resetPeriod), {
  "2026-05-15": entriesAcrossPeriods["2026-05-15"],
  "2026-06-16": entriesAcrossPeriods["2026-06-16"],
});

// Normal saves must retain the one-shot migration marker; otherwise a reload
// resets customized rates and tax settings back to defaults every session.
const stored = new Map();
global.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  setItem: (key, value) => stored.set(key, value),
};
const customRates = { ...GUARD_RATES, sp1: 4321 };
const customTax = { ...DEFAULT_TAX, pension: 7 };
saveState({ rates: customRates, tax: customTax });
let persisted = loadState();
assert.deepStrictEqual(persisted.rates, customRates);
assert.deepStrictEqual(persisted.tax, customTax);
assert.ok(persisted._migratedAt, "saveState persists the migration marker");

// Malformed-but-valid JSON storage must recover safely instead of crashing.
stored.set(STORAGE, "null");
persisted = loadState();
assert.deepStrictEqual(persisted.rates, {
  sp1: 66.6,
  sp2: 200,
  meal: 950,
  taxiShort: 950,
  taxiLong: 2000,
  threshold: 173.33,
});
assert.deepStrictEqual(persisted.tax, DEFAULT_TAX);

// ----- Simple (Home) setup: rotation phase, totals placement, merge -----
// Omitting phase must reproduce the original autofill output exactly.
const AF_OPTS = {
  startKey: "2026-05-16",
  pattern: "rotation",
  days: "rest",
  defaultDist: "S",
};
assert.deepStrictEqual(
  autofillPattern(HOL_PERIOD, AF_OPTS),
  autofillPattern(HOL_PERIOD, { ...AF_OPTS, phase: 0 }),
);
const shiftOn = (entries, key) => {
  const e = entries[key];
  if (!e) return null;
  return e.am7 ? "am7" : e.pm3 ? "pm3" : e.pm10 ? "pm10" : null;
};
// First 7AM on day k of the period: the days before it are the tail of the
// previous cycle (k=1: rest; k=2: 10PM, rest; k=3: 3PM, 10PM, rest).
const expectedStarts = [
  ["am7", "pm3", "pm10", null, "am7"],
  [null, "am7", "pm3", "pm10", null],
  ["pm10", null, "am7", "pm3", "pm10"],
  ["pm3", "pm10", null, "am7", "pm3"],
];
const firstDays = [
  "2026-05-16",
  "2026-05-17",
  "2026-05-18",
  "2026-05-19",
  "2026-05-20",
];
expectedStarts.forEach((expected, k) => {
  const rot = rotationEntries(HOL_PERIOD, k, "L");
  assert.deepStrictEqual(
    firstDays.map((key) => shiftOn(rot, key)),
    expected,
    `rotation with first 7AM on day ${k}`,
  );
  for (const e of Object.values(rot)) {
    assert.strictEqual(e.holiday, null, "rotation keeps real holidays");
    assert.deepStrictEqual(e.dist, { am7: "L", pm3: "L", pm10: "L" });
  }
});
// Rotation from the wizard == the same rotation from Auto-fill (same engine).
{
  const viaWizard = rotationEntries(HOL_PERIOD, 1, "S");
  const viaAutofill = autofillPattern(HOL_PERIOD, {
    startKey: "2026-05-17",
    pattern: "rotation",
    days: "rest",
    defaultDist: "S",
  });
  assert.deepStrictEqual(
    viaWizard,
    Object.assign({}, viaAutofill), // day 0 (16th) is a rest day either way
  );
}

// Totals: exact counts land on the calendar, one shift/pair per day.
{
  const t = { pm3: 8, pm10: 7, am7: 8, pairs: 0 };
  assert.strictEqual(totalsError(HOL_PERIOD, t), null);
  const te = totalsEntries(HOL_PERIOD, t, "S");
  const r = agg(te);
  assert.strictEqual(r.cal.pm3, 8);
  assert.strictEqual(r.cal.pm10, 7);
  assert.strictEqual(r.cal.am7, 8);
  assert.strictEqual(r.cal.sameDayPair, 0);
  assert.strictEqual(r.holidayHours, 0, "totals never guess holiday pay");
  assert.strictEqual(Object.keys(te).length, 23);
  // Allowances match the documented Quick contract.
  holNear(r.sp1, 8 * 66.6);
  holNear(r.sp2, 7 * 200);
  holNear(r.meal, 15 * 950);
  holNear(r.taxi, 15 * 950);
  // Every placed day is inside the period, never on a public holiday, and
  // keeps the automatic holiday flag (no override that could stick later).
  const inPeriod = new Set(
    Array.from({ length: 31 }, (_, i) => ymd(new Date(2026, 4, 16 + i))),
  );
  for (const [k, e] of Object.entries(te)) {
    assert.ok(inPeriod.has(k), `${k} inside period`);
    assert.notStrictEqual(k, HOL, "totals never land on a public holiday");
    assert.strictEqual(e.holiday, null);
  }
}
// Totals with back-to-back 3PM+10PM days apply the same-day taxi deduction.
{
  const te = totalsEntries(
    HOL_PERIOD,
    { pm3: 5, pm10: 5, am7: 0, pairs: 2 },
    "L",
  );
  const r = aggregate(
    te,
    HOL_PERIOD,
    "basic",
    "L",
    HOL_COUNTS,
    HOL_BASEPAY,
    HOL_RATES,
  );
  assert.strictEqual(r.cal.pm3, 5);
  assert.strictEqual(r.cal.pm10, 5);
  assert.strictEqual(r.cal.sameDayPair, 2);
  holNear(r.taxi, (10 - 2 * 2) * 2000);
}
// Invalid totals are rejected and produce no entries.
assert.ok(totalsError(HOL_PERIOD, { pm3: 1, pm10: 3, am7: 0, pairs: 2 }));
assert.ok(totalsError(HOL_PERIOD, { pm3: 20, pm10: 20, am7: 0, pairs: 0 }));
assert.deepStrictEqual(
  totalsEntries(HOL_PERIOD, { pm3: 20, pm10: 20, am7: 0, pairs: 0 }, "S"),
  {},
);
// A full period of single shifts fits exactly: 31 days minus Labour Day = 30
// working days. One more shift day is rejected. Even fully packed, no holiday
// hours appear: a 10PM never lands the night before the holiday either, as
// its hours after midnight would be holiday hours.
{
  const full = { pm3: 10, pm10: 10, am7: 10, pairs: 0 };
  assert.strictEqual(totalsError(HOL_PERIOD, full), null);
  const te = totalsEntries(HOL_PERIOD, full, "S");
  assert.strictEqual(Object.keys(te).length, 30);
  assert.strictEqual(te[HOL], undefined);
  assert.ok(!te[PREV].pm10);
  assert.strictEqual(agg(te).holidayHours, 0);
  assert.ok(totalsError(HOL_PERIOD, { ...full, am7: 11 }));
}
// Every mix of totals keeps its counts and never implies holiday pay.
for (let pm10 = 0; pm10 <= 30; pm10 += 3) {
  for (let pairs = 0; pairs <= Math.min(pm10, 6); pairs += 2) {
    for (const am7 of [0, 4, 9]) {
      const t = { am7, pm3: pairs + 2, pm10, pairs };
      if (totalsError(HOL_PERIOD, t)) continue;
      const r = agg(totalsEntries(HOL_PERIOD, t, "S"));
      const tag = JSON.stringify(t);
      assert.strictEqual(r.holidayHours, 0, tag);
      assert.strictEqual(r.cal.pm10, pm10, tag);
      assert.strictEqual(r.cal.pm3, pairs + 2, tag);
      assert.strictEqual(r.cal.am7, am7, tag);
      assert.strictEqual(r.cal.sameDayPair, pairs, tag);
    }
  }
}
// All 10PMs: 29 nights don't run into Labour Day (30 working days less the
// 24th). Those fit, with no holiday hours; one more is rejected.
{
  const t = { am7: 0, pm3: 0, pm10: 29, pairs: 0 };
  assert.strictEqual(totalsError(HOL_PERIOD, t), null);
  const te = totalsEntries(HOL_PERIOD, t, "S");
  assert.strictEqual(te[PREV], undefined);
  assert.strictEqual(agg(te).holidayHours, 0);
  assert.strictEqual(agg(te).cal.pm10, 29);
  assert.ok(/10PM/.test(totalsError(HOL_PERIOD, { ...t, pm10: 30 })));
}

// mergePeriodFill: replace clears only this period; keep fills empty days only.
{
  const saved = {
    "2026-05-15": D({ pm3: 1 }), // previous period — never touched
    "2026-05-16": D({ pm10: 1 }), // logged day in this period
    "2026-05-20": D({ am7: 1 }),
  };
  const fill = {
    "2026-05-16": D({ am7: 1 }),
    "2026-05-17": D({ pm3: 1 }),
  };
  assert.deepStrictEqual(mergePeriodFill(saved, HOL_PERIOD, fill, true), {
    "2026-05-15": saved["2026-05-15"],
    "2026-05-16": fill["2026-05-16"],
    "2026-05-17": fill["2026-05-17"],
  });
  assert.deepStrictEqual(mergePeriodFill(saved, HOL_PERIOD, fill, false), {
    "2026-05-15": saved["2026-05-15"],
    "2026-05-16": saved["2026-05-16"],
    "2026-05-17": fill["2026-05-17"],
    "2026-05-20": saved["2026-05-20"],
  });
}

// Rotation fills keep logged days by default (Home setup, Fill my rotation and
// Auto-fill alike). A kept shift on one of the new rotation's off days stays,
// counts as extra against that rotation, and the anchor never changes the pay.
{
  const am7Key = "2026-05-16"; // 16 7AM, 17 3PM, 18 10PM, 19 off
  const logged = { "2026-05-19": D({ pm3: 1 }) };
  const merged = mergePeriodFill(
    logged,
    HOL_PERIOD,
    rotationEntries(HOL_PERIOD, am7Key, "S"),
    false,
  );
  assert.deepStrictEqual(merged["2026-05-19"], logged["2026-05-19"]);
  const run = (anchor) =>
    aggregate(merged, HOL_PERIOD, "basic", "S", {}, {}, DEFAULT_RATES, anchor);
  assert.strictEqual(run(am7Key).extraShifts, 1);
  assert.strictEqual(run(null).extraShifts, 0);
  assert.strictEqual(run(am7Key).grand, run(null).grand);
}

// Rotation anchored on ANY 7AM day: the cycle runs both ways, so the days
// before the chosen date are filled too (not just the days after it).
{
  // Anchor on May 22 (offset 6). 22 = 7AM → 21 rest, 20 10PM, 19 3PM, 18 7AM,
  // 17 rest, 16 10PM; forward 23 3PM, 24 10PM, 25 rest, 26 7AM.
  const rot = rotationEntries(HOL_PERIOD, "2026-05-22", "S");
  const want = {
    "2026-05-16": "pm10",
    "2026-05-17": null,
    "2026-05-18": "am7",
    "2026-05-19": "pm3",
    "2026-05-20": "pm10",
    "2026-05-21": null,
    "2026-05-22": "am7",
    "2026-05-23": "pm3",
    "2026-05-24": "pm10",
    "2026-05-25": null,
    "2026-05-26": "am7",
  };
  for (const [k, v] of Object.entries(want)) {
    assert.strictEqual(shiftOn(rot, k), v, `anchor May 22 → ${k}`);
  }
  // Same rotation from an equivalent anchor 4 days earlier, a numeric offset,
  // or a 7AM date outside the period (last period / next period).
  assert.deepStrictEqual(rotationEntries(HOL_PERIOD, "2026-05-18", "S"), rot);
  assert.deepStrictEqual(rotationEntries(HOL_PERIOD, 6, "S"), rot);
  assert.deepStrictEqual(rotationEntries(HOL_PERIOD, "2026-05-14", "S"), rot);
  assert.deepStrictEqual(rotationEntries(HOL_PERIOD, "2026-06-15", "S"), rot);
  // Every day of the period is covered by the cycle: 31 days → 23 shift days.
  assert.strictEqual(Object.keys(rot).length, 23);
}

// Missing count keys (e.g. an imported file) are "not entered": no mismatch.
{
  const r = aggregate(
    { [PLAIN]: D({ pm3: 1 }) },
    HOL_PERIOD,
    "basic",
    "S",
    {},
    HOL_BASEPAY,
    HOL_RATES,
  );
  assert.strictEqual(r.hasMismatch, false);
  const r2 = aggregate(
    { [PLAIN]: D({ pm3: 1 }) },
    HOL_PERIOD,
    "basic",
    "S",
    { pm3: "2" },
    HOL_BASEPAY,
    HOL_RATES,
  );
  assert.strictEqual(r2.mismatch.pm3, true);
  assert.strictEqual(r2.mismatch.pm10, false);
  // A 3PM left early is still a 3PM on the roster (it only loses its
  // allowance); one on leave isn't worked.
  const short = D({ pm3: 1 });
  short.hours = { pm3: "3" };
  const leave = D({ pm3: 1 });
  leave.duty = { pm3: "sick" };
  const r3 = aggregate(
    { [PLAIN]: short, "2026-05-21": leave },
    HOL_PERIOD,
    "basic",
    "S",
    { pm3: "1" },
    HOL_BASEPAY,
    HOL_RATES,
  );
  assert.strictEqual(r3.cal.pm3, 0, "no allowance for either");
  assert.strictEqual(r3.roster.pm3, 1);
  assert.strictEqual(r3.hasMismatch, false);
}

// Saved rotation: slot for any date from one 7AM anchor, both directions and
// across pay periods; it matches what rotationEntries generates.
{
  const A = "2026-05-22"; // a 7AM
  assert.strictEqual(rotationSlot("2026-05-22", A), "am7");
  assert.strictEqual(rotationSlot("2026-05-23", A), "pm3");
  assert.strictEqual(rotationSlot("2026-05-24", A), "pm10");
  assert.strictEqual(rotationSlot("2026-05-25", A), "off");
  assert.strictEqual(rotationSlot("2026-05-21", A), "off");
  assert.strictEqual(rotationSlot("2026-05-18", A), "am7");
  assert.strictEqual(rotationSlot("2026-07-01", A), "am7"); // 40 days on
  assert.strictEqual(
    rotationSlot("2026-06-29", A),
    rotationSlot("2026-06-29", "2026-06-27"),
  );
  assert.strictEqual(rotationSlot("2026-05-22", null), null);

  const rot = rotationEntries(HOL_PERIOD, A, "S");
  for (const [k, e] of Object.entries(rot)) {
    const on = ["am7", "pm3", "pm10"].filter((x) => e[x]);
    assert.deepStrictEqual(
      on,
      [rotationSlot(k, A)],
      `rotation matches slot on ${k}`,
    );
  }
  // every day the generator leaves empty is an off day
  for (
    let d = new Date(HOL_PERIOD.start);
    d <= HOL_PERIOD.end;
    d.setDate(d.getDate() + 1)
  ) {
    if (!rot[ymd(d)]) assert.strictEqual(rotationSlot(ymd(d), A), "off");
  }

  // extras: a shift on an off day, and a second shift on a working day
  assert.deepStrictEqual(extraShiftKeys({ pm3: true }, "off"), ["pm3"]);
  assert.deepStrictEqual(extraShiftKeys({ pm3: true, pm10: true }, "pm3"), [
    "pm10",
  ]);
  assert.deepStrictEqual(extraShiftKeys({ am7: true }, "am7"), []);
  assert.deepStrictEqual(extraShiftKeys({ am7: true }, null), []);

  const withExtra = { ...rot, "2026-05-25": D({ am7: 1 }) };
  withExtra["2026-05-23"] = D({ pm3: 1, pm10: 1 });
  const st = rotationStats(withExtra, HOL_PERIOD, A);
  assert.strictEqual(st.extra, 2);
  assert.strictEqual(st.off, 31 - Object.keys(rot).length);
  assert.deepStrictEqual(rotationStats(withExtra, HOL_PERIOD, null), {
    extra: 0,
    off: 0,
  });

  assert.strictEqual(am7InPeriod(HOL_PERIOD, "2026-07-01"), "2026-05-18");
  assert.strictEqual(am7InPeriod(HOL_PERIOD, null), null);

  // Extra shifts in the totals: counted, with their hours per shift and in
  // all, only when the rotation is passed; they stay part of total hours.
  const withAnchor = aggregate(
    withExtra,
    HOL_PERIOD,
    "basic",
    "S",
    HOL_COUNTS,
    HOL_BASEPAY,
    HOL_RATES,
    A,
  );
  assert.strictEqual(withAnchor.extraShifts, 2);
  assert.strictEqual(withAnchor.extraHours, 17); // 7AM 8h + 10PM 9h
  assert.deepStrictEqual(withAnchor.extraBy, {
    am7: { n: 1, h: 8 },
    pm3: { n: 0, h: 0 },
    pm10: { n: 1, h: 9 },
    sd: { n: 0, h: 0 },
  });
  const noAnchor = agg(withExtra);
  assert.strictEqual(noAnchor.extraShifts, 0);
  assert.strictEqual(noAnchor.extraHours, 0);
  assert.strictEqual(noAnchor.totalHours, withAnchor.totalHours);
  assert.strictEqual(
    noAnchor.grand,
    withAnchor.grand,
    "extras aren't paid twice",
  );
  // A short extra shift counts its real hours; one given away isn't extra.
  const shortExtra = {
    ...withExtra,
    "2026-05-25": D({ am7: 1, hours: { am7: "4.5" } }),
  };
  shortExtra["2026-05-23"] = {
    ...D({ pm3: 1, pm10: 1 }),
    duty: { pm10: "exchangeLeave" },
  };
  const se = aggregate(
    shortExtra,
    HOL_PERIOD,
    "basic",
    "S",
    HOL_COUNTS,
    HOL_BASEPAY,
    HOL_RATES,
    A,
  );
  assert.strictEqual(se.extraShifts, 1);
  assert.strictEqual(se.extraHours, 4.5);
  // Crew members get the same count from the watch's rotation.
  const mem = newMember("A", "1");
  assert.strictEqual(
    memberTotals(withExtra, mem, HOL_PERIOD, HOL_RATES, A).extraShifts,
    2,
  );
  assert.strictEqual(
    memberTotals(withExtra, mem, HOL_PERIOD, HOL_RATES).extraShifts,
    0,
  );
  const txt = summaryText(withAnchor, "May 16 – Jun 15, 2026");
  assert.ok(/Extra shifts ×2\s+17h/.test(txt), "summary lists extra shifts");
  assert.ok(!summaryText(noAnchor, "x").includes("Extra shifts"));
}

// Overtime counted in minutes: each shift to the whole minute, and the
// threshold too (173.33h is 173h 20m = 10,400 minutes).
{
  const MIN_RATES = { ...HOL_RATES, otUnit: "minutes" };
  const aggM = (entries) => agg2(entries, MIN_RATES, HOL_BASEPAY);
  // `hours` worked in the period: 24h shifts from May 16 (one shift is at
  // most a day), then the rest on the next day. Clear of the holiday.
  const one = (hours) => {
    const out = {};
    let left = Number(hours),
      i = 0;
    for (; left > 24; i++, left -= 24) {
      out[ymd(new Date(2026, 4, 16 + i))] = D({ am7: 1, hours: { am7: "24" } });
    }
    const rest = i ? String(Math.round(left * 1e6) / 1e6) : hours;
    out[ymd(new Date(2026, 4, 16 + i))] = D({ am7: 1, hours: { am7: rest } });
    return out;
  };
  // Exactly 173h 20m: a sliver of overtime in decimal hours, none in minutes.
  const exact = String(173 + 1 / 3);
  assert.ok(agg(one(exact)).otHours > 0);
  assert.strictEqual(aggM(one(exact)).otHours, 0);
  assert.strictEqual(aggM(one(exact)).overtimePay, 0);
  // 183h 30m = 11,010 min → 610 min over = 10h 10m at $1,000/h × 1.5.
  const m = aggM(one("183.5"));
  assert.strictEqual(Math.round(m.otHours * 60), 610);
  assert.strictEqual(round2(m.overtimePay), 15250);
  assert.strictEqual(round2(agg(one("183.5")).overtimePay), 15255); // 10.17h
  // A short shift typed as 6h 40m is stored as 6.666667h and counts 400 min.
  const s = aggM(one("6.666667"));
  assert.strictEqual(Math.round(s.totalHours * 60 * 1e6) / 1e6, 400);
  // Holiday hours also go to the minute: the 7AM's 480 + the 10PM's
  // pre-midnight leg, 120 (10PM to midnight)...
  const hol = aggM({ [HOL]: D({ am7: 1, pm10: 1, hours: { pm10: "8" } }) });
  assert.strictEqual(Math.round(hol.holidayHours * 60 * 1e6) / 1e6, 600);
  // ...and the night before, the rest of the 10PM's 480: 360 after midnight.
  const eve = aggM({ [PREV]: D({ pm10: 1, hours: { pm10: "8" } }) });
  assert.strictEqual(Math.round(eve.holidayHours * 60 * 1e6) / 1e6, 360);
  // Formatting.
  assert.strictEqual(fmtHM(0), "0m");
  assert.strictEqual(fmtHM(0.75), "45m");
  assert.strictEqual(fmtHM(9), "9h");
  assert.strictEqual(fmtHM(16 + 2 / 3), "16h\u00a040m");
  assert.strictEqual(fmtHM(1234.5), "1,234h\u00a030m");
  assert.strictEqual(fmtDur(16.5, MIN_RATES), "16h\u00a030m");
  assert.strictEqual(fmtDur(16.5, HOL_RATES), "16.5h");
  assert.strictEqual(fmtHMc(13 + 2 / 3), "13h40");
  assert.strictEqual(fmtHMc(9), "9h");
  assert.strictEqual(fmtHMc(0.75), "45m");
  // Single-digit minutes keep two digits: 7h 5m is 7h05, never 7h5 (7h50?).
  assert.strictEqual(fmtHMc(7 + 5 / 60), "7h05");
  assert.strictEqual(fmtHMc(13 + 1 / 60), "13h01");
  const mt = summaryText(m, "x");
  assert.ok(mt.includes("Overtime ×1.5 · 10h\u00a010m"), "summary in h m");
  assert.ok(
    summaryText(agg(one("183.5")), "x").includes("Overtime ×1.5 · 10.17h"),
  );
}

// ratesAt: two Past rates entries with the same date — the one saved last
// wins (older backups can hold such duplicates).
assert.strictEqual(
  ratesAt(
    periodFor(fromYmd("2026-09-20")),
    [
      { effectiveFrom: "2026-04-01", rates: { sp1: 1 } },
      { effectiveFrom: "2026-04-01", rates: { sp1: 2 } },
      { effectiveFrom: "2026-01-01", rates: { sp1: 3 } },
    ],
    { sp1: 0 },
  ).sp1,
  2,
);

// Money formatting: negatives get a leading minus, no "-0.00".
assert.strictEqual(fmt(-500), "−$500.00");
assert.strictEqual(fmt(1234.5), "$1,234.50");
assert.strictEqual(fmt(-0.001), "$0.00");
assert.strictEqual(fmtShort(-1500), "−$1.5k");
assert.strictEqual(fmtShort(1500), "$1.5k");
assert.strictEqual(fmtShort(-0.2), "$0");
// Just under $1,000 rounds up into the "k" form, never "$1,000".
assert.strictEqual(fmtShort(999.6), "$1.0k");
assert.strictEqual(fmtShort(999.4), "$999");
// A year's earnings past a million read in millions, not "$2,100.0k".
assert.strictEqual(fmtShort(2100000), "$2.1M");
assert.strictEqual(fmtShort(2606500), "$2.61M");
assert.strictEqual(fmtShort(999949), "$999.9k");
assert.strictEqual(fmtShort(999950), "$1.0M");
assert.strictEqual(fmtShort(-1250000), "−$1.25M");

// Footnotes: the copied summary ends with the same "Estimate only" note the
// app shows, and the contact address is set.
assert.ok(stNoNet.endsWith("— Night Shift Calculator · Estimate only"));
assert.ok(/^[^@\s]+@[^@\s]+\.[a-z]+$/.test(CONTACT_EMAIL));

// Meal and taxi are tax-free: deductions are on the rest of the gross and
// come off the full total.
{
  const t = { grand: 200000, meal: 9500, taxi: 9500 };
  const r = estimateNet(t, DEFAULT_TAX);
  const taxedOnly = calcTax(181000, DEFAULT_TAX);
  assert.strictEqual(r.taxable, 181000);
  assert.strictEqual(r.exempt, 19000);
  assert.ok(Math.abs(r.deductions - taxedOnly.deductions) < 0.005);
  assert.ok(Math.abs(r.net - (200000 - taxedOnly.deductions)) < 0.005);
  // Less tax than treating the whole gross as taxable.
  assert.ok(r.net > calcTax(200000, DEFAULT_TAX).net);
  // Nothing taxable (allowances only): no deductions at all.
  const allMealTaxi = estimateNet(
    { grand: 1900, meal: 950, taxi: 950 },
    DEFAULT_TAX,
  );
  assert.strictEqual(allMealTaxi.deductions, 0);
  assert.strictEqual(allMealTaxi.net, 1900);
  // Tax switched off: net is the gross.
  assert.strictEqual(
    estimateNet(t, { ...DEFAULT_TAX, enabled: false }).net,
    200000,
  );
  // Legacy snapshot totals without meal/taxi: everything is taxable.
  assert.ok(
    Math.abs(
      estimateNet({ grand: 200000 }, DEFAULT_TAX).net -
        calcTax(200000, DEFAULT_TAX).net,
    ) < 0.005,
  );
}

// Leave and orderly duty, marked per shift.
{
  const withDuty = (opts, duty) => ({ ...D(opts), duty });
  const base = agg({ [PLAIN]: D({ pm3: 1, pm10: 1 }) });

  // Every leave type: hours kept, no SP1/SP2/meal/taxi for that shift.
  for (const kind of LEAVE_KEYS) {
    const r = agg({ [PLAIN]: withDuty({ pm3: 1 }, { pm3: kind }) });
    assert.strictEqual(r.sp1, 0, kind);
    assert.strictEqual(r.meal, 0, kind);
    assert.strictEqual(r.taxi, 0, kind);
    assert.strictEqual(r.cal.pm3, 0, kind);
    assert.strictEqual(r.totalHours, 7, kind);
    assert.strictEqual(r.leaveHours, 7, kind);
    assert.strictEqual(r.leaveShifts, 1, kind);
    assert.strictEqual(r.duties[kind], 1, kind);
    assert.ok(isLeave(kind));
  }

  // Leave on one shift of a 3PM+10PM day: the 10PM keeps its SP2, meal
  // and taxi, and with no paid pair there's no same-day taxi deduction.
  let r = agg({ [PLAIN]: withDuty({ pm3: 1, pm10: 1 }, { pm3: "sick" }) });
  assert.strictEqual(r.sp1, 0);
  holNear(r.sp2, HOL_RATES.sp2);
  holNear(r.meal, HOL_RATES.meal);
  holNear(r.taxi, HOL_RATES.taxiShort);
  assert.strictEqual(r.cal.sameDayPair, 0);
  assert.strictEqual(r.totalHours, base.totalHours);

  // Leave hours still count toward overtime.
  const many = {};
  for (let i = 0; i < 20; i++) {
    const k = ymd(new Date(2026, 4, 26 + i)); // clear of Labour Day
    many[k] = withDuty({ pm10: 1 }, { pm10: "vacation" });
  }
  r = agg(many);
  assert.strictEqual(r.totalHours, 180);
  holNear(r.otHours, 180 - 173.33);
  assert.strictEqual(r.sp2, 0);
  assert.strictEqual(r.leaveShifts, 20);

  // On a holiday, leave hours are ordinary hours, never holiday ×2. The
  // worked shift keeps the holiday rule as before.
  r = agg({ [HOL]: D({ am7: 1, pm3: 1, holiday: true }) });
  assert.strictEqual(r.holidayHours, 15);
  r = agg({
    [HOL]: withDuty({ am7: 1, pm3: 1, holiday: true }, { pm3: "sick" }),
  });
  assert.strictEqual(r.holidayHours, 8); // the 7AM only
  assert.strictEqual(r.nonHolidayHours, 7);
  holNear(r.holidayPay, 16000);
  // Leave on either side of midnight: no holiday hours from either 10PM.
  r = agg({
    [PREV]: withDuty({ pm10: 1 }, { pm10: "vacation" }),
    [HOL]: withDuty({ pm10: 1, holiday: true }, { pm10: "vacation" }),
  });
  assert.strictEqual(r.holidayHours, 0);
  assert.strictEqual(r.totalHours, 18);

  // Orderly duty is a worked shift: allowances paid as normal.
  r = agg({
    [PLAIN]: withDuty({ pm3: 1, pm10: 1 }, { pm3: "orderly", pm10: "orderly" }),
  });
  holNear(r.grand, base.grand);
  assert.strictEqual(r.duties.orderly, 2);
  assert.strictEqual(r.leaveShifts, 0);

  // A mark on a shift that isn't on, or an unknown value, is ignored.
  r = agg({
    [PLAIN]: withDuty({ pm3: 1, pm10: 1 }, { am7: "sick", pm3: "bogus" }),
  });
  holNear(r.grand, base.grand);
  assert.strictEqual(r.leaveShifts, 0);
  assert.strictEqual(
    shiftDuty(withDuty({ pm3: 1 }, { am7: "sick" }), "am7"),
    null,
  );

  // Summary text lists leave; calendar export names it.
  r = agg({ [PLAIN]: withDuty({ pm3: 1, pm10: 1 }, { pm3: "sick" }) });
  const txt = summaryText(r, "May 16 – Jun 15, 2026", null);
  assert.ok(/LEAVE & DUTIES/.test(txt));
  assert.ok(/Sick leave\s+1 shift/.test(txt));
  assert.ok(!/NaN|undefined/.test(txt));
  assert.ok(!/LEAVE & DUTIES/.test(summaryText(base, "x", null)));
  assert.ok(
    /SUMMARY:3PM shift \(Sick leave\)/.test(
      toICS({ [PLAIN]: withDuty({ pm3: 1 }, { pm3: "sick" }) }),
    ),
  );
}

// Exchange leave and exchange for: a shift swap between two people.
{
  const withDuty = (opts, duty) => ({ ...D(opts), duty });
  const none = agg({});
  const base = agg({ [PLAIN]: D({ pm3: 1, pm10: 1 }) });

  // Every duty mark has a known pay rule, and the codes are unique.
  for (const k of DUTY_KEYS) {
    assert.ok(["full", "hours", "none"].includes(DUTY_TYPES[k].pay), k);
  }
  const codes = DUTY_KEYS.map((k) => DUTY_TYPES[k].code);
  assert.strictEqual(new Set(codes).size, codes.length);
  assert.ok(isGivenAway("exchangeLeave"));
  assert.ok(!isGivenAway("exchangeFor"));
  assert.ok(!isGivenAway("vacation"));
  assert.ok(!isLeave("exchangeLeave"));

  // Exchange leave: no hours and no allowances, as if not on the calendar.
  let r = agg({
    [PLAIN]: withDuty(
      { pm3: 1, pm10: 1 },
      { pm3: "exchangeLeave", pm10: "exchangeLeave" },
    ),
  });
  holNear(r.grand, none.grand);
  assert.strictEqual(r.totalHours, 0);
  assert.strictEqual(r.sp1 + r.sp2 + r.meal + r.taxi, 0);
  assert.strictEqual(r.cal.pm3 + r.cal.pm10, 0);
  assert.strictEqual(r.exchangedShifts, 2);
  assert.strictEqual(r.exchangedHours, 16);
  assert.strictEqual(r.duties.exchangeLeave, 2);
  assert.strictEqual(r.leaveShifts, 0);
  assert.strictEqual(r.dayHours[PLAIN], 0);

  // One leg of a 3PM+10PM day given away: the 10PM is paid alone, with no
  // same-day pair deduction.
  r = agg({ [PLAIN]: withDuty({ pm3: 1, pm10: 1 }, { pm3: "exchangeLeave" }) });
  assert.strictEqual(r.sp1, 0);
  holNear(r.sp2, HOL_RATES.sp2);
  holNear(r.taxi, HOL_RATES.taxiShort);
  assert.strictEqual(r.cal.sameDayPair, 0);
  assert.strictEqual(r.totalHours, 9);

  // An hours override on a given-away shift is ignored.
  r = agg({
    [PLAIN]: {
      ...withDuty({ am7: 1 }, { am7: "exchangeLeave" }),
      hours: { am7: "12" },
    },
  });
  assert.strictEqual(r.totalHours, 0);

  // Exchange for: covering someone else's shift is paid in full.
  r = agg({
    [PLAIN]: withDuty(
      { pm3: 1, pm10: 1 },
      { pm3: "exchangeFor", pm10: "exchangeFor" },
    ),
  });
  holNear(r.grand, base.grand);
  assert.strictEqual(r.totalHours, base.totalHours);
  assert.strictEqual(r.duties.exchangeFor, 2);
  assert.strictEqual(r.exchangedShifts, 0);

  // On a holiday, a shift given away earns nothing; the one worked is ×2.
  r = agg({
    [HOL]: withDuty(
      { am7: 1, pm3: 1, holiday: true },
      { am7: "exchangeLeave" },
    ),
  });
  assert.strictEqual(r.holidayHours, 7);
  assert.strictEqual(r.totalHours, 7);
  // A given-away 10PM the night before brings no holiday hours either.
  r = agg({
    [PREV]: withDuty({ pm10: 1 }, { pm10: "exchangeLeave" }),
    [HOL]: D({ am7: 1, holiday: true }),
  });
  assert.strictEqual(r.holidayHours, 8);
  assert.strictEqual(r.totalHours, 8);
  // ...while a worked one does (its 7h after midnight).
  r = agg({
    [PREV]: withDuty({ pm10: 1 }, { pm10: "exchangeFor" }),
    [HOL]: D({ am7: 1, holiday: true }),
  });
  assert.strictEqual(r.holidayHours, 15);

  // Rotation: a shift given away is never an extra; one worked for someone
  // else on an off day is.
  const ANCHOR = "2026-05-17"; // 7AM; so 05-20 is an off day
  assert.strictEqual(rotationSlot(PLAIN, ANCHOR), "off");
  assert.deepStrictEqual(
    extraShiftKeys(withDuty({ pm3: 1 }, { pm3: "exchangeLeave" }), "off"),
    [],
  );
  assert.deepStrictEqual(
    extraShiftKeys(withDuty({ pm3: 1 }, { pm3: "exchangeFor" }), "off"),
    ["pm3"],
  );
  assert.ok(!worksShift(withDuty({ pm3: 1 }, { pm3: "exchangeLeave" }), "pm3"));
  assert.ok(worksShift(withDuty({ pm3: 1 }, { pm3: "exchangeFor" }), "pm3"));
  assert.ok(!worksShift(undefined, "pm3"));

  // Summary text and calendar export name both.
  r = agg({
    [PLAIN]: withDuty(
      { pm3: 1, pm10: 1 },
      { pm3: "exchangeLeave", pm10: "exchangeFor" },
    ),
  });
  const txt = summaryText(r, "May 16 – Jun 15, 2026", null);
  assert.ok(/Exchange leave\s+1 shift/.test(txt));
  assert.ok(/Exchange for\s+1 shift/.test(txt));
  assert.ok(/Exchanged away \(not paid\)\s+7\.00h/.test(txt));
  assert.ok(!/NaN|undefined/.test(txt));
  assert.ok(
    /SUMMARY:3PM shift \(Exchange leave\)/.test(
      toICS({ [PLAIN]: withDuty({ pm3: 1 }, { pm3: "exchangeLeave" }) }),
    ),
  );
}

// Shared helpers: hasShifts, fillDays, rateEntryAt, templates, ICS timezone.
{
  assert.ok(!hasShifts(null));
  assert.ok(!hasShifts({ holiday: true }));
  assert.ok(hasShifts({ pm10: true }));
  assert.strictEqual(fmtH0(183.333), "183.33");
  assert.strictEqual(fmtH0(7.5), "7.5");

  // fillDays: keep leaves logged days alone; never touches other days.
  const logged = { a: { pm3: true }, b: { holiday: true }, z: { am7: true } };
  const fill = { a: { am7: true }, b: { pm10: true } };
  const kept = fillDays(logged, fill, true);
  assert.deepStrictEqual(kept.a, { pm3: true });
  // A holiday-only day has no shifts, so it is filled, but its holiday
  // override is the person's own choice and must survive the fill (losing it
  // silently adds or removes holiday ×2 pay).
  assert.deepStrictEqual(kept.b, { pm10: true, holiday: true });
  const offHol = fillDays(
    { b: { holiday: false } },
    { b: { pm10: true, holiday: null } },
    true,
  );
  assert.strictEqual(offHol.b.holiday, false);
  assert.ok(offHol.b.pm10);
  // Fill-generated days still get no override of their own.
  assert.strictEqual(
    fillDays({}, { c: { am7: true, holiday: null } }, true).c.holiday,
    null,
  );
  // Through mergePeriodFill (keep mode) and the pay engine: a day marked as a
  // holiday before an auto-fill still pays holiday hours afterwards.
  {
    const p = periodFor(fromYmd("2026-06-20"));
    const fill = { "2026-06-17": { ...blankDay(), am7: true, pm3: true } };
    const merged = mergePeriodFill(
      { "2026-06-17": { holiday: true } },
      p,
      fill,
      false,
    );
    assert.strictEqual(merged["2026-06-17"].holiday, true);
    const r = aggregate(
      merged,
      p,
      "basic",
      "S",
      {},
      { monthly: 173330 },
      DEFAULT_RATES,
    );
    assert.strictEqual(r.holidayHours, 15); // 7AM 8h + 3PM 7h
  }
  assert.deepStrictEqual(kept.z, { am7: true });
  assert.deepStrictEqual(fillDays(logged, fill, false).a, { am7: true });
  assert.deepStrictEqual(logged.a, { pm3: true }); // input not mutated
  // Without keep (Auto-fill one shift type, or a template, with "Keep days"
  // off), a day's shifts are replaced but its holiday override stays, as
  // when a day is pasted: Heroes Day marked "Not a holiday" mustn't turn
  // back into holiday ×2 pay because the day was refilled.
  {
    const p = periodFor(fromYmd("2026-10-20"));
    const before = {
      "2026-10-19": { ...blankDay(), am7: true, holiday: false },
      "2026-10-20": { ...blankDay(), pm10: true, holiday: true },
    };
    const refill = autofillPattern(p, {
      startKey: "2026-10-16",
      pattern: "pm3",
      days: "rest",
      defaultDist: "S",
    });
    const replaced = fillDays(before, refill, false);
    assert.strictEqual(replaced["2026-10-19"].holiday, false);
    assert.ok(replaced["2026-10-19"].pm3 && !replaced["2026-10-19"].am7);
    assert.strictEqual(replaced["2026-10-20"].holiday, true);
    assert.ok(replaced["2026-10-20"].pm3 && !replaced["2026-10-20"].pm10);
    const r = aggregate(
      replaced,
      p,
      "basic",
      "S",
      {},
      { monthly: 173330 },
      DEFAULT_RATES,
    );
    assert.strictEqual(r.holidayHours, 7); // only the 20th's 3PM, set by hand
    // Templates take the same path.
    const tpl = applyTemplate(
      { days: { 1: { pm3: true, dist: {} } } }, // Mondays
      p,
    );
    assert.strictEqual(
      fillDays(before, tpl, false)["2026-10-19"].holiday,
      false,
    );
  }

  // rateEntryAt agrees with ratesAt, and is null before the first entry.
  const hist = [
    { effectiveFrom: "2026-04-01", rates: { sp1: 1 } },
    { effectiveFrom: "2026-06-01", rates: { sp1: 2 } },
  ];
  const may = periodFor(fromYmd("2026-05-20"));
  assert.strictEqual(rateEntryAt(may, hist).rates.sp1, 1);
  assert.strictEqual(rateEntryAt(periodFor(fromYmd("2026-02-20")), hist), null);
  assert.strictEqual(rateEntryAt(may, []), null);

  // Templates: a day holding only a holiday override isn't the weekday's
  // pattern; the next one with shifts is.
  const tp = periodFor(fromYmd("2026-05-20")); // May 16 (Sat) – Jun 15
  const tdays = extractTemplateFromWeek(
    {
      "2026-05-18": { holiday: true }, // Monday, no shifts
      "2026-05-25": { am7: true, dist: { am7: "L" } }, // next Monday
    },
    tp,
  );
  assert.ok(tdays[1].am7);
  assert.strictEqual(Object.keys(tdays).length, 1);
  const applied = applyTemplate({ days: tdays }, tp);
  assert.ok(applied["2026-05-18"].am7 && applied["2026-06-15"].am7);
  assert.strictEqual(applied["2026-05-18"].dist.am7, "L");
  assert.strictEqual(Object.keys(applied).length, 5); // 5 Mondays

  // ICS declares the timezone its events use.
  const ics = toICS({ [PLAIN]: { pm10: true } });
  assert.ok(/BEGIN:VTIMEZONE\r\nTZID:America\/Jamaica/.test(ics));
  assert.ok(/TZOFFSETTO:-0500/.test(ics));
  assert.ok(/DTEND;TZID=America\/Jamaica:20260521T070000/.test(ics));
}

// ----- Crew -----
{
  const H = require("./helpers.jsx");
  const p = periodFor(fromYmd("2026-05-20")); // May 16 – Jun 15
  const crewEntries = rotationEntries(p, "2026-05-16", "S");
  const solo = (m) =>
    aggregate(
      H.memberEntries(crewEntries, m),
      p,
      "basic",
      m.dist,
      null,
      m.basePay,
      DEFAULT_RATES,
    );

  // With no days of their own, a member is paid exactly as the crew calendar
  // logged as their own (same engine, Short/Long per person).
  const a = { ...H.newMember("A. Brown", "200"), dist: "L" };
  a.basePay = { monthly: "180000", compulsory: "5000" };
  const ta = H.memberTotals(crewEntries, a, p, DEFAULT_RATES);
  assert.strictEqual(
    ta.grand,
    aggregate(crewEntries, p, "basic", "L", null, a.basePay, DEFAULT_RATES)
      .grand,
  );
  assert.strictEqual(ta.basicDistance, "L");

  // A leave day replaces the crew's day; a null day removes it (not worked).
  const crewDay = crewEntries["2026-05-17"]; // 3PM
  assert.ok(crewDay.pm3);
  const leave = { ...crewDay, duty: { pm3: "vacation" } };
  const b = H.setMemberDay(crewEntries, H.newMember("B"), "2026-05-17", leave);
  assert.deepStrictEqual(Object.keys(b.days), ["2026-05-17"]);
  const tb = solo(b);
  assert.strictEqual(tb.cal.pm3, ta.cal.pm3 - 1);
  assert.strictEqual(tb.leaveShifts, 1);
  assert.strictEqual(tb.totalHours, ta.totalHours); // leave hours still count
  const off = H.setMemberDay(crewEntries, b, "2026-05-17", blankDay());
  assert.strictEqual(off.days["2026-05-17"], null);
  assert.strictEqual(
    H.memberEntries(crewEntries, off)["2026-05-17"],
    undefined,
  );
  assert.strictEqual(solo(off).totalHours, ta.totalHours - 7);
  // Setting the day back to the crew's drops the override.
  const back = H.setMemberDay(crewEntries, off, "2026-05-17", {
    ...crewDay,
    dist: { am7: "L", pm3: "L", pm10: "L" },
  });
  assert.deepStrictEqual(back.days, {});
  // Clearing a day the crew doesn't work leaves no override behind.
  const restDay = "2026-05-19"; // off in the rotation
  assert.ok(!crewEntries[restDay]);
  assert.deepStrictEqual(
    H.setMemberDay(crewEntries, back, restDay, blankDay()).days,
    {},
  );
  // An extra shift on an off day is theirs alone.
  const extra = H.setMemberDay(crewEntries, back, restDay, {
    ...blankDay(),
    pm10: true,
  });
  assert.strictEqual(solo(extra).cal.pm10, ta.cal.pm10 + 1);
  assert.deepStrictEqual(H.memberDiffKeys(extra, p), [restDay]);
  assert.deepStrictEqual(
    H.memberDiffKeys(extra, periodFor(fromYmd("2026-07-01"))),
    [],
  );

  // sameEntry ignores distance and blank hours, not duty or real hours.
  assert.ok(H.sameEntry({ pm3: true }, { pm3: true, hours: { pm3: "" } }));
  assert.ok(!H.sameEntry({ pm3: true }, { pm3: true, hours: { pm3: "3" } }));
  assert.ok(!H.sameEntry({ pm3: true }, leave));
  assert.ok(!H.sameEntry({ pm3: true }, { pm3: true, holiday: true }));

  // Sorting: by name, or by employee number in natural order, blanks last.
  const ms = [
    { id: "1", name: "Cole", empNo: "10" },
    { id: "2", name: "adams", empNo: "9" },
    { id: "3", name: "Baker", empNo: "" },
  ];
  assert.deepStrictEqual(
    H.sortMembers(ms, "name").map((m) => m.id),
    ["2", "3", "1"],
  );
  assert.deepStrictEqual(
    H.sortMembers(ms, "empNo").map((m) => m.id),
    ["2", "1", "3"],
  );
  assert.strictEqual(ms[0].id, "1"); // input not reordered

  // Storage and backups: only the expected shape gets through.
  assert.strictEqual(H.sanitizeCrew(null), null);
  assert.strictEqual(H.sanitizeCrew([]), null);
  const clean = H.sanitizeCrew({
    entries: {
      "2026-05-16": { am7: true },
      junk: { pm3: true },
      "2026-05-17": 5,
    },
    members: [
      {
        id: "x",
        name: "N",
        empNo: 12,
        basePay: { monthly: "1,000" },
        dist: "Z",
        days: { "2026-05-16": null, bad: null },
      },
      { id: "x", name: "Dup id" },
      "nope",
    ],
    rotationAnchor: "soon",
    sortBy: "empNo",
  });
  assert.deepStrictEqual(Object.keys(clean.entries), ["2026-05-16"]);
  assert.strictEqual(clean.members.length, 2);
  assert.notStrictEqual(clean.members[0].id, clean.members[1].id);
  assert.strictEqual(clean.members[0].empNo, "12");
  assert.strictEqual(clean.members[0].basePay.monthly, "1000");
  assert.strictEqual(clean.members[0].dist, "S");
  assert.deepStrictEqual(clean.members[0].days, { "2026-05-16": null });
  assert.deepStrictEqual(clean.rotations, []);
  assert.strictEqual(clean.sortBy, "empNo");
  assert.deepStrictEqual(H.sanitizeCrew(H.blankCrew()), H.blankCrew());

  // Restoring a backup: day entries come back in the calendar's shape.
  const days = H.sanitizeEntries({
    "2026-05-16": {
      pm3: 1,
      pm10: true,
      dist: { pm3: "L", pm10: "X" },
      hours: { pm3: "5", pm10: "", am7: "-2" },
      duty: { pm10: "sick", pm3: "made-up" },
    },
    "2026-05-17": { holiday: true },
    "2026-05-18": { holiday: "yes" },
    "2026-05-19": null,
    later: { am7: true },
  });
  assert.deepStrictEqual(Object.keys(days), ["2026-05-16", "2026-05-17"]);
  assert.deepStrictEqual(days["2026-05-16"], {
    am7: false,
    pm3: true,
    pm10: true,
    sd: false,
    holiday: null,
    dist: { am7: "S", pm3: "L", pm10: "S" },
    hours: { pm3: "5" },
    duty: { pm10: "sick" },
  });
  assert.strictEqual(days["2026-05-17"].holiday, true);
  assert.deepStrictEqual(H.sanitizeEntries("x"), {});

  // Copying someone's day to the crew keeps shifts and holiday, not their
  // leave or short hours.
  const copied = H.crewDayFrom({
    pm3: true,
    holiday: false,
    duty: { pm3: "sick" },
    hours: { pm3: "2" },
  });
  assert.ok(copied.pm3 && copied.holiday === false);
  assert.strictEqual(copied.duty, undefined);
  assert.strictEqual(copied.hours, undefined);
  assert.strictEqual(H.crewDayFrom(undefined), null);

  // Reports: one CSV row per person in the crew's order, plain numbers, and
  // a name that looks like a formula is never run by a spreadsheet.
  const crew = {
    entries: crewEntries,
    members: [
      { ...a, name: '=HYPERLINK("x")' },
      { ...H.newMember("Lee, K.", "100") },
    ],
    sortBy: "empNo",
  };
  const rows = H.crewRows(crew, p, DEFAULT_RATES, DEFAULT_TAX);
  assert.deepStrictEqual(
    rows.map((r) => r.member.empNo),
    ["100", "200"],
  );
  assert.strictEqual(rows[0].net, null); // no monthly basic: no net
  assert.ok(rows[1].net > 0 && rows[1].net < rows[1].totals.grand);
  const csv = H.crewCsv(rows, "May 16 – Jun 15, 2026").split("\r\n");
  assert.strictEqual(csv.length, 4); // header, 2 people, trailing newline
  assert.ok(csv[1].includes('"Lee, K."'));
  assert.ok(csv[2].includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(csv[2].includes(rows[1].totals.grand.toFixed(2)));
  assert.ok(!/\$/.test(csv.join("")));
  const txt = H.crewText(rows, "May 16 – Jun 15, 2026");
  assert.ok(txt.includes("2 people"));
  assert.ok(txt.includes("Lee, K. · #100"));
  assert.ok(
    txt.includes(fmt(rows[0].totals.grand + rows[1].totals.grand)),
    "crew gross is the sum of everyone's",
  );
}

// ----- Crew record sheets and History -----
{
  const H = require("./helpers.jsx");
  const D = require("./crewdoc.jsx");
  const p = periodFor(fromYmd("2026-06-20")); // Jun 16 – Jul 15
  const crew = H.blankCrew();
  crew.watch = "D WATCH";
  crew.station = "Port Antonio";
  crew.rotations = H.sanitizeRotations("2026-06-19");
  crew.entries = rotationEntries(p, "2026-06-19", "S");
  const a = {
    ...H.newMember("Lloyd <Johnson> & Co", "87004"),
    rank: "A/Asst Supt",
  };
  a.days["2026-07-01"] = {
    ...crew.entries["2026-07-01"],
    duty: { am7: "departmental" },
  };
  a.days["2026-07-03"] = {
    ...crew.entries["2026-07-03"],
    duty: { pm10: "exchangeLeave" },
  };
  a.days["2026-07-04"] = {
    ...blankDay(),
    pm10: true,
    duty: { pm10: "exchangeFor" },
  };
  crew.members = [a, H.newMember("Roydel Weir", "02176")];

  // The sheet: rotation shifts are regular time, one 4-day cycle per column
  // (the cycle holding Jun 16 started on the 15th), dated d/m/yy with codes.
  const sheet = H.shiftSheet(
    H.memberEntries(crew.entries, a),
    p,
    crew.rotations,
  );
  assert.deepStrictEqual(sheet.regular.pm3[0], {
    d: "16/6/26",
    code: "",
    col: 0,
  });
  assert.deepStrictEqual(sheet.regular.am7[0], {
    d: "19/6/26",
    code: "",
    col: 1,
  });
  assert.ok(
    sheet.regular.am7.some(
      (x) => x.d === "1/7/26" && x.code === "D/L" && x.col === 4,
    ),
  );
  assert.ok(
    sheet.regular.pm10.some((x) => x.d === "3/7/26" && x.code === "Exc"),
  );
  // A shift outside the rotation is overtime, in its cycle's column.
  assert.deepStrictEqual(sheet.overtime.pm10, [
    { d: "4/7/26", code: "Exc", col: 4 },
  ]);
  assert.strictEqual(sheet.regular.pm10.slice(-1)[0].d, "15/7/26");
  // No rotation: everything is regular time, in date order.
  const flat = H.shiftSheet(H.memberEntries(crew.entries, a), p, null);
  assert.strictEqual(flat.overtime.pm10.length, 0);
  assert.strictEqual(flat.regular.pm10.length, sheet.regular.pm10.length + 1);
  assert.strictEqual(flat.regular.pm10[0].col, undefined);
  assert.strictEqual(H.periodLong(p), "June 16, 2026 - July 15, 2026");

  // A crew save keeps what History and the Word sheets need, survives a
  // storage round trip, and its signature changes with the crew.
  const snap = H.crewSnapshot(crew, p, DEFAULT_RATES, DEFAULT_TAX);
  assert.strictEqual(snap.periodKey, "2026-06-16");
  assert.strictEqual(snap.rows.length, 2);
  assert.strictEqual(snap.rows[0].member.rank, "A/Asst Supt");
  assert.strictEqual(snap.rows[0].totals.dayHours, undefined);
  assert.strictEqual(snap.rows[0].member.days, undefined);
  const stored = H.sanitizeCrewHistory(
    JSON.parse(JSON.stringify([snap, { periodKey: "nope" }, null])),
  );
  assert.strictEqual(stored.length, 1);
  assert.strictEqual(H.crewSnapSig(stored[0]), H.crewSnapSig(snap));
  assert.deepStrictEqual(H.sanitizeCrewHistory("x"), []);
  const moved = { ...crew, members: [{ ...a, days: {} }, crew.members[1]] };
  assert.notStrictEqual(
    H.crewSnapSig(H.crewSnapshot(moved, p, DEFAULT_RATES, DEFAULT_TAX)),
    H.crewSnapSig(snap),
  );
  assert.strictEqual(
    H.crewSnapSig(H.crewSnapshot(crew, p, DEFAULT_RATES, DEFAULT_TAX)),
    H.crewSnapSig(snap),
  );
  // A tax change moves only Est. net; the save must read as changed.
  assert.notStrictEqual(
    H.crewSnapSig(
      H.crewSnapshot(
        {
          ...crew,
          members: crew.members.map((m) => ({
            ...m,
            basePay: { monthly: "150000", compulsory: "" },
          })),
        },
        p,
        DEFAULT_RATES,
        { ...DEFAULT_TAX, pension: 5 },
      ),
    ),
    H.crewSnapSig(
      H.crewSnapshot(
        {
          ...crew,
          members: crew.members.map((m) => ({
            ...m,
            basePay: { monthly: "150000", compulsory: "" },
          })),
        },
        p,
        DEFAULT_RATES,
        DEFAULT_TAX,
      ),
    ),
  );
  // Imports: one save per period (the latest), each with its own `at`, and
  // totals keep only numbers.
  const raw = JSON.parse(JSON.stringify(snap));
  delete raw.at;
  raw.rows[0].totals.sp1 = "abc";
  raw.rows[0].totals.cal.am7 = {};
  const twice = H.sanitizeCrewHistory([
    raw,
    { ...raw, periodKey: "2026-05-16" },
    { ...raw, periodKey: "2026-05-16", at: "2026-06-01T00:00:00.000Z" },
  ]);
  assert.strictEqual(twice.length, 2);
  assert.strictEqual(new Set(twice.map((x) => x.at)).size, 2);
  assert.ok(!Number.isNaN(new Date(twice[0].at).getTime()));
  assert.strictEqual(
    twice.find((x) => x.periodKey === "2026-05-16").at,
    "2026-06-01T00:00:00.000Z",
  );
  assert.strictEqual(twice[0].rows[0].totals.sp1, undefined);
  assert.strictEqual(twice[0].rows[0].totals.cal.am7, undefined);
  assert.ok(!H.crewCsv(twice[0].rows, "p").includes("object"));
  // Rank, watch and station come through sanitizeCrew.
  const kept = H.sanitizeCrew(JSON.parse(JSON.stringify(crew)));
  assert.strictEqual(kept.watch, "D WATCH");
  assert.strictEqual(kept.members[0].rank, "A/Asst Supt");

  // The .docx: a valid stored ZIP (CRC checked) with the five parts Word
  // needs, one page per person, text escaped.
  assert.strictEqual(D.crc32(Buffer.from("123456789")), 0xcbf43926);
  const bytes = Buffer.from(D.crewDocx(snap));
  const files = {};
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = bytes.readUInt32LE(eocd + 16);
  for (let i = 0; i < bytes.readUInt16LE(eocd + 10); i++) {
    assert.strictEqual(bytes.readUInt32LE(at), 0x02014b50);
    const size = bytes.readUInt32LE(at + 20);
    const nameLen = bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLen);
    const local = bytes.readUInt32LE(at + 42);
    const start = local + 30 + bytes.readUInt16LE(local + 26);
    const data = bytes.subarray(start, start + size);
    assert.strictEqual(D.crc32(data), bytes.readUInt32LE(at + 16), name);
    files[name] = data.toString("utf8");
    at += 46 + nameLen;
  }
  assert.deepStrictEqual(Object.keys(files).sort(), [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/_rels/document.xml.rels",
    "word/document.xml",
    "word/styles.xml",
  ]);
  const doc = files["word/document.xml"];
  assert.strictEqual((doc.match(/<w:pageBreakBefore\/>/g) || []).length, 1);
  assert.ok(doc.includes("Lloyd &lt;Johnson&gt; &amp; Co"));
  assert.ok(doc.includes("T&amp;H:") && !/T&H/.test(doc));
  assert.ok(doc.includes("Period: June 16, 2026 - July 15, 2026"));
  assert.ok(doc.includes(">D WATCH<") && doc.includes(">Port Antonio<"));
  assert.ok(doc.includes('w:h="20160"')); // legal paper
  assert.strictEqual(
    D.crewDocxName(snap),
    "D-WATCH-record-sheets-2026-06-16.docx",
  );
  assert.strictEqual(
    D.crewDocxName({ ...snap, watch: "" }),
    "watch-record-sheets-2026-06-16.docx",
  );
  // Every date box row has its 7 boxes, however many dates there are.
  const many = {
    ...snap.rows[0],
    sheet: {
      regular: {
        am7: Array.from({ length: 20 }, (_, i) => ({
          d: `${i + 1}/6/26`,
          code: "",
        })),
      },
      overtime: {},
    },
  };
  assert.ok(D.documentXml({ ...snap, rows: [many] }).includes("20/6/26"));
}

// ----- Saved watches keep the overtime unit -----
// A watch saved while counting in minutes must still read in minutes after a
// reload (sanitizeCrewHistory runs on every load), or its Word sheets and
// summary come back in decimal hours.
{
  const H = require("./helpers.jsx");
  const p = H.periodFor(new Date(2026, 5, 20));
  const crew = {
    ...H.blankCrew(),
    entries: H.rotationEntries(p, H.ymd(p.start), "S"),
    members: [H.newMember("A. Person", "1")],
  };
  const rates = { ...DEFAULT_RATES, otUnit: "minutes" };
  const snap = {
    ...H.crewSnapshot(crew, p, rates, DEFAULT_TAX),
    at: "2026-07-01T00:00:00.000Z",
  };
  const back = H.sanitizeCrewHistory(JSON.parse(JSON.stringify([snap])));
  assert.strictEqual(back[0].rows[0].totals.rates.otUnit, "minutes");
  assert.strictEqual(back[0].rows[0].totals.mode, "basic");
  // The watch's plain-text summary shows hours in that unit too.
  const txt = H.crewText(back[0].rows, back[0].period);
  assert.ok(/\d+h( \d+m)?\n/.test(txt.replace(/ /g, " ")), txt);
  assert.ok(
    !/\d\.\d+h/.test(txt),
    "no decimal hours in a by-the-minute summary",
  );
}

// ----- Backup lists are sanitised -----
// Past rates, templates and saved results from a hand-edited backup keep
// only entries the screens can draw.
{
  const H = require("./helpers.jsx");
  const hist = H.sanitizeRatesHistory([
    {
      effectiveFrom: "2026-01-01",
      rates: { sp1: "70", threshold: 0, meal: -5 },
    },
    { effectiveFrom: "2025-06-01T00:00:00Z", rates: null },
    { effectiveFrom: 20260101 },
    "junk",
  ]);
  assert.strictEqual(hist.length, 2);
  assert.strictEqual(hist[0].rates.sp1, 70);
  assert.strictEqual(
    hist[0].rates.threshold,
    DEFAULT_RATES.threshold,
    "a 0 threshold falls back",
  );
  assert.strictEqual(
    hist[0].rates.meal,
    DEFAULT_RATES.meal,
    "a negative rate falls back",
  );
  assert.strictEqual(hist[1].effectiveFrom, "2025-06-01");
  assert.deepStrictEqual(hist[1].rates, DEFAULT_RATES);
  assert.deepStrictEqual(H.sanitizeRatesHistory("x"), []);

  const tpls = H.sanitizeTemplates([
    {
      id: "a",
      name: "Week",
      days: {
        1: { pm3: true, dist: { pm3: "L" } },
        2: { holiday: true },
        9: { am7: true },
      },
    },
    { id: "a", days: {} },
    { name: "No days" },
    null,
  ]);
  assert.strictEqual(tpls.length, 2);
  assert.deepStrictEqual(Object.keys(tpls[0].days), ["1"]);
  assert.strictEqual(tpls[0].days[1].dist.pm3, "L");
  assert.notStrictEqual(tpls[0].id, tpls[1].id, "template ids stay unique");
  assert.strictEqual(tpls[1].name, "Template");
  // A sanitised template applies without throwing.
  H.applyTemplate(tpls[0], H.periodFor(new Date(2026, 5, 20)));

  const snaps = H.sanitizeSnapshots([
    {
      at: "2026-07-01T00:00:00.000Z",
      periodKey: "2026-06-16",
      totals: { grand: 5 },
    },
    {
      at: "2026-07-01T00:00:00.000Z",
      totals: { grand: 6 },
      periodKey: "bad",
      reconcile: "x",
    },
    { at: "2026-07-02T00:00:00.000Z" },
    42,
  ]);
  assert.strictEqual(snaps.length, 2);
  assert.notStrictEqual(
    snaps[0].at,
    snaps[1].at,
    "each saved result keeps a unique at",
  );
  assert.strictEqual(snaps[0].period, "Jun 16 – Jul 15, 2026");
  assert.strictEqual(snaps[1].periodKey, undefined);
  assert.strictEqual(snaps[1].reconcile, undefined);
  // A pay slip check keeps its text and numbers, nothing that can't be shown.
  const [checked] = H.sanitizeSnapshots([
    {
      at: "2026-07-01T00:00:00.000Z",
      totals: { grand: 5 },
      reconcile: { grand: "5", sp1: 2, notes: { a: 1 }, meal: NaN },
    },
  ]);
  assert.deepStrictEqual(checked.reconcile, { grand: "5", sp1: 2 });
}

// ----- Straight Day, overtime after it, and overtime marks -----
{
  const H = require("./helpers.jsx");
  const Doc = require("./crewdoc.jsx");
  const SD = (opts = {}) => ({
    ...D(opts),
    sd: true,
    ...(opts.sdOt != null ? { sdOt: opts.sdOt } : {}),
    ...(opts.duty ? { duty: opts.duty } : {}),
  });

  // 8:30AM–4:30PM: 8h, no SP1, SP2, meal or taxi; ×2 on a public holiday.
  let t = agg({ [PLAIN]: SD() });
  assert.strictEqual(t.totalHours, 8);
  assert.strictEqual(t.cal.sd, 1);
  assert.strictEqual(t.allowanceSubtotal, 0);
  assert.strictEqual(t.holidayHours, 0);
  t = agg({ [HOL]: SD() });
  assert.strictEqual(t.holidayHours, 8);
  holNear(t.holidayPay, 16000);
  assert.ok(hasShifts({ sd: true }));

  // Overtime after it: in the day's hours, and split at midnight for
  // holiday pay (up to 7h 30m from 4:30PM on the day, the rest after).
  t = agg({ [PLAIN]: SD({ sdOt: "2.5" }) });
  assert.strictEqual(t.totalHours, 10.5);
  assert.strictEqual(t.dayHours[PLAIN], 10.5);
  assert.strictEqual(t.sdOtHours, 2.5);
  assert.strictEqual(t.sdOtDays, 1);
  t = agg({ [PREV]: SD({ sdOt: 10 }) });
  assert.strictEqual(t.totalHours, 18);
  assert.strictEqual(
    t.holidayHours,
    2.5,
    "the part after midnight is the holiday's",
  );
  t = agg({ [HOL]: SD({ sdOt: 10 }) });
  assert.strictEqual(t.holidayHours, 15.5, "8h + 7h 30m on the holiday");
  // None on leave, given away or without a Straight Day; at most 16h.
  assert.strictEqual(H.sdOtHours(SD({ sdOt: 3, duty: { sd: "sick" } })), 0);
  assert.strictEqual(
    H.sdOtHours(SD({ sdOt: 3, duty: { sd: "exchangeLeave" } })),
    0,
  );
  assert.strictEqual(H.sdOtHours({ ...D(), sdOt: 3 }), 0);
  assert.strictEqual(H.sdOtHours(SD({ sdOt: 40 })), 16);
  assert.strictEqual(H.sdOtHours(SD({ sdOt: "" })), 0);
  t = agg({ [PLAIN]: SD({ sdOt: 3, duty: { sd: "vacation" } }) });
  assert.strictEqual(t.totalHours, 8);
  assert.strictEqual(t.leaveHours, 8);
  // Counted in minutes, it's whole minutes too.
  t = agg2(
    { [PLAIN]: SD({ sdOt: "0.333333" }) },
    { ...HOL_RATES, otUnit: "minutes" },
    HOL_BASEPAY,
  );
  assert.strictEqual(Math.round(t.sdOtHours * 60), 20);
  assert.strictEqual(Math.round(t.totalHours * 60), 500);
  // Over the threshold, it's paid as overtime like any other hour.
  const full = {};
  for (const d of H.periodDays(HOL_PERIOD)) {
    if (ymd(d) !== HOL) full[ymd(d)] = D({ am7: 1 });
  }
  const before = agg(full);
  const after = agg({
    ...full,
    [PLAIN]: { ...full[PLAIN], sd: true, sdOt: "2" },
  });
  holNear(after.otHours - before.otHours, 10);
  holNear(after.overtimePay - before.overtimePay, 15000);

  // Overtime marks: by default a shift the rotation doesn't call for is
  // overtime; a mark set by hand wins either way, with a rotation or not.
  const ANCHOR = "2026-05-18"; // 7AM; the 20th is a 10PM, the 21st off
  assert.strictEqual(rotationSlot("2026-05-21", ANCHOR), "off");
  assert.ok(H.isOvertimeShift(SD(), "sd", "off"));
  assert.ok(H.isOvertimeShift(D({ pm3: 1 }), "pm3", "off"));
  assert.ok(!H.isOvertimeShift(D({ am7: 1 }), "am7", "am7"));
  assert.ok(
    !H.isOvertimeShift({ ...D({ pm3: 1 }), ot: { pm3: false } }, "pm3", "off"),
  );
  assert.ok(
    H.isOvertimeShift({ ...D({ am7: 1 }), ot: { am7: true } }, "am7", "am7"),
  );
  assert.ok(
    H.isOvertimeShift({ ...D({ pm3: 1 }), ot: { pm3: true } }, "pm3", null),
  );
  // A given-away shift never is; a stray or malformed mark is ignored.
  assert.ok(
    !H.isOvertimeShift(
      { ...D({ pm3: 1 }), duty: { pm3: "exchangeLeave" }, ot: { pm3: true } },
      "pm3",
      null,
    ),
  );
  assert.ok(!H.isOvertimeShift({ ...D(), ot: { pm3: true } }, "pm3", null));
  assert.strictEqual(H.otSet({ ot: { pm3: "yes" } }, "pm3"), null);
  const marked = {
    "2026-05-20": { ...D({ pm10: 1 }), ot: { pm10: true } },
    "2026-05-21": { ...SD({ sdOt: "2.5" }), ot: { sd: false } },
    "2026-05-22": D({ pm3: 1 }), // a 7AM day: its 3PM is extra
  };
  const withRot = aggregate(
    marked,
    HOL_PERIOD,
    "basic",
    "S",
    HOL_COUNTS,
    HOL_BASEPAY,
    HOL_RATES,
    ANCHOR,
  );
  assert.strictEqual(withRot.extraShifts, 2);
  assert.deepStrictEqual(withRot.extraBy.pm3, { n: 1, h: 7 });
  assert.deepStrictEqual(withRot.extraBy.pm10, { n: 1, h: 9 });
  assert.strictEqual(withRot.extraBy.sd.n, 0);
  assert.strictEqual(withRot.grand, agg(marked).grand, "marks never pay");
  assert.strictEqual(agg(marked).extraShifts, 1, "no rotation: marks only");
  assert.strictEqual(rotationStats(marked, HOL_PERIOD, null).extra, 1);
  assert.strictEqual(rotationStats(marked, HOL_PERIOD, ANCHOR).extra, 2);
  assert.ok(
    /OT after Straight Day\s+2h\s30m/.test(summaryText(withRot, "x")),
    "summary lists overtime after a Straight Day",
  );

  // Backups: Straight Days, marks and overtime survive; junk doesn't.
  const clean = H.sanitizeEntries({
    "2026-05-21": {
      sd: true,
      sdOt: "2.5",
      ot: { sd: false, pm3: "no" },
      hours: { sd: "6" },
      duty: { sd: "orderly" },
    },
    "2026-05-22": { pm3: true, sdOt: "3" },
    "2026-05-23": { sd: true, sdOt: "-1" },
  });
  assert.deepStrictEqual(clean["2026-05-21"], {
    ...blankDay(),
    sd: true,
    sdOt: "2.5",
    ot: { sd: false },
    hours: { sd: "6" },
    duty: { sd: "orderly" },
  });
  assert.strictEqual(clean["2026-05-22"].sdOt, undefined);
  assert.strictEqual(clean["2026-05-23"].sdOt, undefined);

  // The watch: a mark or overtime on its own is a real difference for one
  // person; copying your day brings its shifts and marks, not your overtime.
  const crewDay = D({ pm3: 1 });
  assert.ok(!H.sameEntry(crewDay, { ...crewDay, ot: { pm3: true } }));
  assert.ok(!H.sameEntry(SD(), SD({ sdOt: "1" })));
  assert.ok(H.sameEntry(SD(), SD({ sdOt: "" })));
  const one = H.setMemberDay(
    { "2026-05-22": crewDay },
    H.newMember("A", "1"),
    "2026-05-22",
    { ...crewDay, ot: { pm3: false } },
  );
  assert.deepStrictEqual(one.days["2026-05-22"].ot, { pm3: false });
  const copied = H.crewDayFrom({ ...SD({ sdOt: "2" }), ot: { sd: false } });
  assert.ok(copied.sd);
  assert.deepStrictEqual(copied.ot, { sd: false });
  assert.strictEqual(copied.sdOt, undefined);
  const cleanCrew = H.sanitizeCrew({
    entries: { "2026-05-21": { sd: 1, sdOt: "x", hours: 5, dist: "L" } },
    members: [
      {
        id: "a",
        days: {
          "2026-05-22": { pm3: "yes", ot: { pm3: true } },
          "2026-05-23": null,
        },
      },
    ],
  });
  assert.deepStrictEqual(cleanCrew.entries["2026-05-21"], {
    ...blankDay(),
    sd: true,
  });
  assert.deepStrictEqual(cleanCrew.members[0].days["2026-05-22"], {
    ...blankDay(),
    pm3: true,
    ot: { pm3: true },
  });
  assert.strictEqual(cleanCrew.members[0].days["2026-05-23"], null);

  // Record sheets: a Straight Day goes under Overtime unless marked
  // otherwise, gets its own row, and overtime after it is in Remarks.
  const ents = {
    "2026-05-20": { ...D({ pm10: 1 }), ot: { pm10: true } },
    "2026-05-21": SD({ sdOt: "2.5" }),
    "2026-05-22": { ...SD(), ot: { sd: false } },
  };
  const sheet = H.shiftSheet(ents, HOL_PERIOD, ANCHOR);
  assert.deepStrictEqual(
    sheet.overtime.sd.map((x) => x.d),
    ["21/5/26"],
  );
  assert.deepStrictEqual(
    sheet.regular.sd.map((x) => x.d),
    ["22/5/26"],
  );
  assert.deepStrictEqual(
    sheet.overtime.pm10.map((x) => x.d),
    ["20/5/26"],
  );
  const flat = H.shiftSheet(ents, HOL_PERIOD, null);
  assert.strictEqual(flat.overtime.sd.length, 0);
  assert.deepStrictEqual(
    flat.overtime.pm10.map((x) => x.d),
    ["20/5/26"],
  );
  const crew = {
    ...H.blankCrew(),
    entries: ents,
    rotations: H.sanitizeRotations(ANCHOR),
    members: [H.newMember("A", "1")],
  };
  const snap = H.crewSnapshot(crew, HOL_PERIOD, DEFAULT_RATES, DEFAULT_TAX);
  const xml = Doc.documentXml(snap);
  assert.ok(xml.includes("8:30am-4:30pm"));
  assert.ok(xml.includes("OT after Straight Day: 2h\u00a030m"));
  assert.strictEqual(xml.split("S/P 1").length, 2, "side boxes once a sheet");
  const plain = H.crewSnapshot(
    { ...crew, entries: { "2026-05-20": D({ pm10: 1 }) } },
    HOL_PERIOD,
    DEFAULT_RATES,
    DEFAULT_TAX,
  );
  assert.ok(!Doc.documentXml(plain).includes("8:30am-4:30pm"));
  const back = H.sanitizeCrewHistory(
    JSON.parse(JSON.stringify([{ ...snap, at: "2026-06-01T00:00:00.000Z" }])),
  );
  assert.deepStrictEqual(
    back[0].rows[0].sheet.overtime.sd,
    snap.rows[0].sheet.overtime.sd,
  );
  assert.strictEqual(back[0].rows[0].totals.sdOtHours, 2.5);
  // Hours that don't move pay still mark a saved watch as changed.
  const less = H.crewSnapshot(
    { ...crew, entries: { ...ents, "2026-05-21": SD({ sdOt: "1" }) } },
    HOL_PERIOD,
    DEFAULT_RATES,
    DEFAULT_TAX,
  );
  assert.strictEqual(less.rows[0].totals.grand, snap.rows[0].totals.grand);
  assert.notStrictEqual(H.crewSnapSig(less), H.crewSnapSig(snap));
  const rows = H.crewRows(crew, HOL_PERIOD, DEFAULT_RATES, DEFAULT_TAX);
  const csv = H.crewCsv(rows, "x").split("\r\n");
  const head = csv[0].split(",");
  const cells = csv[1].split(",");
  assert.strictEqual(cells[head.indexOf("Straight Day")], "2");
  assert.strictEqual(cells[head.indexOf("OT after Straight Day")], "2.50");
  const txt = H.crewText(rows, "x");
  assert.ok(txt.includes("SD 2") && txt.includes("2h\u00a030m overtime after"));

  // Calendar file: 8:30AM to 4:30PM, then the overtime from 4:30PM (9h
  // runs to 1:30AM the next day).
  const ics = toICS({ [PLAIN]: SD({ sdOt: "9" }) });
  assert.ok(ics.includes("DTSTART;TZID=America/Jamaica:20260520T083000"));
  assert.ok(ics.includes("DTEND;TZID=America/Jamaica:20260520T163000"));
  assert.ok(ics.includes("SUMMARY:Straight Day"));
  assert.ok(ics.includes("DTEND;TZID=America/Jamaica:20260521T013000"));

  // Templates keep Straight Days.
  const dow = fromYmd(PLAIN).getDay();
  const tdays = extractTemplateFromWeek({ [PLAIN]: SD() }, HOL_PERIOD);
  assert.strictEqual(tdays[dow].sd, true);
  const applied = applyTemplate({ days: tdays }, HOL_PERIOD);
  assert.ok(applied[PLAIN].sd && !applied[PLAIN].am7);
  assert.strictEqual(
    H.sanitizeTemplates([{ days: tdays }])[0].days[dow].sd,
    true,
  );
}

// ----- Shift log and breakdown -----
// Every line of the shift log is a shift's own share of the totals, so the
// log adds up to them exactly, whatever is on the calendar.
{
  const H = require("./helpers.jsx");
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const near = (a, b, msg) =>
    assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);
  const sum = (list, f) => list.reduce((a, s) => a + (Number(f(s)) || 0), 0);
  const p = H.periodFor(new Date(2026, 11, 20)); // holds Christmas and Boxing Day
  for (let run = 0; run < 300; run++) {
    const entries = {};
    for (const d of H.periodDays(p)) {
      if (rnd() < 0.3) continue;
      const e = H.blankDay();
      for (const k of ["am7", "pm3", "pm10"]) e[k] = rnd() < 0.4;
      if (!e.am7 && !e.pm3 && rnd() < 0.2) e.sd = true;
      for (const k of H.SHIFT_KEYS) {
        if (!e[k]) continue;
        e.dist[k] = rnd() < 0.5 ? "L" : "S";
        if (rnd() < 0.25) {
          e.hours = { ...e.hours, [k]: String(Math.round(rnd() * 140) / 10) };
        }
        if (rnd() < 0.2) e.duty = { ...e.duty, [k]: pick(H.DUTY_KEYS) };
        if (rnd() < 0.15) e.ot = { ...e.ot, [k]: rnd() < 0.5 };
      }
      if (e.sd && rnd() < 0.5) e.sdOt = String(Math.round(rnd() * 100) / 10);
      if (rnd() < 0.08) e.holiday = rnd() < 0.5;
      entries[H.ymd(d)] = e;
    }
    const rates = {
      ...H.DEFAULT_RATES,
      otUnit: rnd() < 0.5 ? "minutes" : "hours",
    };
    const t = H.aggregate(
      entries,
      p,
      rnd() < 0.5 ? "basic" : "advanced",
      rnd() < 0.5 ? "L" : "S",
      null,
      { monthly: "200000", compulsory: "" },
      rates,
      rnd() < 0.6 ? "2026-12-16" : null,
    );
    const log = t.shifts;
    near(
      sum(log, (s) => s.hours + (s.after || 0)),
      t.totalHours,
      "hours",
    );
    near(
      sum(log, (s) => s.hol + (s.afterHol || 0)),
      t.holidayHours,
      "hol",
    );
    for (const f of ["sp1", "sp2", "meal", "taxi"]) {
      near(
        sum(log, (s) => s[f]),
        t[f],
        f,
      );
    }
    assert.strictEqual(log.filter((s) => s.extra).length, t.extraShifts);
    near(
      sum(
        log.filter((s) => s.extra),
        (s) => s.hours,
      ),
      t.extraHours,
      "x",
    );
    assert.strictEqual(log.filter((s) => s.given).length, t.exchangedShifts);
    near(
      sum(log, (s) => s.givenHours),
      t.exchangedHours,
      "given hours",
    );
    assert.strictEqual(
      log.filter((s) => H.isLeave(s.duty)).length,
      t.leaveShifts,
    );
    assert.strictEqual(log.filter((s) => s.sp1).length, t.cal.pm3);
    assert.strictEqual(log.filter((s) => s.sp2).length, t.cal.pm10);
    assert.strictEqual(log.filter((s) => s.pair).length, t.cal.sameDayPair * 2);
    assert.ok(log.every((s) => !s.given || s.hours === 0));
    // The breakdown adds up to the same totals.
    const b = H.shiftBreakdown(log);
    near(b.total.hours, t.totalHours, "breakdown hours");
    near(b.total.hol, t.holidayHours, "breakdown holiday hours");
    near(b.total.allow, t.sp1 + t.sp2 + t.meal + t.taxi, "breakdown money");
    near(b.after.hours, t.sdOtHours, "breakdown OT after SD");
    assert.strictEqual(b.after.days, t.sdOtDays);
    assert.strictEqual(b.total.extra, t.extraShifts);
    // The extra-shift total row: its shifts, time, allowances and holiday
    // time are those of the log's extra shifts, and the rows add up to it.
    const xs = log.filter((s) => s.extra && !s.given);
    assert.strictEqual(b.total.extra, xs.length);
    near(b.total.extraHours, t.extraHours, "breakdown extra hours");
    near(
      b.total.extraAllow,
      sum(
        xs,
        (s) => (s.sp1 || 0) + (s.sp2 || 0) + (s.meal || 0) + (s.taxi || 0),
      ),
      "breakdown extra allowances",
    );
    near(
      b.total.extraHol,
      sum(xs, (s) => s.hol),
      "breakdown extra holiday",
    );
    near(
      b.rows.reduce((a, r) => a + r.extraAllow, 0),
      b.total.extraAllow,
      "extra allowances by row",
    );
    assert.ok(b.total.extraAllow <= b.total.allow + 1e-9);
    assert.strictEqual(
      b.rows.reduce((a, r) => a + r.n + r.given, 0),
      log.length,
    );
    // A saved log comes back from storage unchanged.
    assert.deepStrictEqual(
      H.sanitizeShiftLog(JSON.parse(JSON.stringify(log))),
      log,
    );
    assert.strictEqual(
      H.shiftLogSig(JSON.parse(JSON.stringify(log))),
      H.shiftLogSig(log),
    );
  }

  // In date order, and in the order the shifts start within a day.
  const day = H.blankDay();
  day.pm10 = true;
  day.pm3 = true;
  day.am7 = true;
  const two = H.blankDay();
  two.sd = true;
  two.sdOt = "2.5";
  const t = H.aggregate(
    { "2026-12-18": day, "2026-12-17": two },
    p,
    "basic",
    "S",
    null,
    {},
    H.DEFAULT_RATES,
  );
  assert.deepStrictEqual(
    t.shifts.map((s) => s.date.slice(8) + s.k),
    ["17sd", "18am7", "18pm3", "18pm10"],
  );
  // The 3PM and 10PM share a day: meal on both, no taxi on either.
  const [, , pm3, pm10] = t.shifts;
  assert.ok(pm3.pair && pm10.pair && !pm3.taxi && !pm10.taxi);
  assert.strictEqual(pm3.sp1, H.DEFAULT_RATES.sp1);
  assert.strictEqual(pm10.meal, H.DEFAULT_RATES.meal);
  assert.ok(!t.shifts[1].sp1 && !t.shifts[1].meal, "a 7AM earns none");
  // Times: from the usual start, for as long as it ran.
  assert.strictEqual(H.shiftSpan(t.shifts[0]), "8:30AM–4:30PM");
  assert.strictEqual(H.afterSpan(t.shifts[0]), "4:30PM–7PM");
  assert.strictEqual(H.shiftSpan(pm10), "10PM–7AM");
  assert.strictEqual(H.shiftSpan({ k: "pm10", hours: 5 }), "10PM–3AM");
  assert.strictEqual(
    H.shiftSpan({ k: "pm3", hours: 4 + 40 / 60 }),
    "3PM–7:40PM",
  );
  assert.strictEqual(
    H.shiftSpan({ k: "pm3", hours: 0, given: true, givenHours: 7 }),
    "3PM–10PM",
  );
  assert.strictEqual(H.clockLabel(0), "12AM");
  assert.strictEqual(H.clockLabel(12 * 60), "12PM");
  assert.strictEqual(H.shiftSpan({ k: "nope" }), "");

  // A 10PM the night before Christmas: 2h on the 24th, 7h holiday.
  const eve = H.blankDay();
  eve.pm10 = true;
  const xmas = H.aggregate(
    { "2026-12-24": eve },
    p,
    "basic",
    "S",
    null,
    {},
    H.DEFAULT_RATES,
  );
  assert.strictEqual(xmas.shifts[0].hol, 7);
  assert.strictEqual(xmas.shifts[0].hours, 9);

  // Short and given-away shifts say so.
  const short = H.blankDay();
  short.pm3 = true;
  short.hours = { pm3: "3" };
  short.pm10 = true;
  short.duty = { pm10: "exchangeLeave" };
  const st = H.aggregate(
    { "2026-12-18": short },
    p,
    "basic",
    "S",
    null,
    {},
    H.DEFAULT_RATES,
  ).shifts;
  assert.ok(st[0].short && !st[0].sp1 && !st[0].meal && st[0].hours === 3);
  assert.ok(st[1].given && st[1].givenHours === 9 && st[1].hours === 0);
  const sb = H.shiftBreakdown(st);
  assert.strictEqual(sb.total.n, 1);
  assert.strictEqual(sb.total.given, 1);
  assert.strictEqual(sb.total.short, 1);

  // A saved result keeps only clean lines of its log.
  const [snap] = H.sanitizeSnapshots([
    {
      at: "2026-12-20T00:00:00.000Z",
      totals: {
        grand: 1,
        shifts: [
          { date: "2026-12-18", k: "pm3", hours: 7, hol: 0, sp1: 66.6 },
          { date: "bad", k: "pm3", hours: 7 },
          { date: "2026-12-18", k: "zz", hours: 7 },
          { date: "2026-12-18", k: "am7", hours: -3, extra: "yes", sp1: {} },
          "junk",
        ],
      },
    },
  ]);
  assert.deepStrictEqual(snap.totals.shifts, [
    { date: "2026-12-18", k: "pm3", hours: 7, hol: 0, sp1: 66.6 },
    { date: "2026-12-18", k: "am7", hours: 0, hol: 0 },
  ]);
  const [noLog] = H.sanitizeSnapshots([{ totals: { shifts: "x" } }]);
  assert.ok(!("shifts" in noLog.totals));
  // A shift moved to another day changes the log's signature.
  const moved = JSON.parse(JSON.stringify(t.shifts));
  moved[0].date = "2026-12-19";
  assert.notStrictEqual(H.shiftLogSig(moved), H.shiftLogSig(t.shifts));
  // Watch saves leave the log out (the record sheet lists the shifts).
  const crew = { ...H.blankCrew(), entries: { "2026-12-18": day } };
  crew.members = [H.newMember("A", "1")];
  const cs = H.crewSnapshot(crew, p, H.DEFAULT_RATES, H.DEFAULT_TAX);
  assert.ok(!("shifts" in cs.rows[0].totals));

  // The text summary lists the shifts per type and every shift; a result
  // saved before the log was kept has neither.
  const rot = H.rotationEntries(p, "2026-12-16", "S");
  rot["2026-12-19"] = { ...H.blankDay(), pm3: true };
  rot["2026-12-22"].hours = { pm10: "5" };
  const rt = H.aggregate(rot, p, "basic", "S", null, {}, H.DEFAULT_RATES, [
    { from: "", anchor: "2026-12-16" },
  ]);
  const txt = H.summaryText(rt, "x");
  assert.ok(/SHIFTS\s+\d+ · /.test(txt), txt);
  assert.ok(/3PM ×\d+ \(1 extra\)/.test(txt), "extra shifts per type");
  assert.ok(/Sat 19 {2}\+3PM\s+7h/.test(txt), "the extra 3PM in the log");
  assert.ok(/Tue 22 {2}10PM {2}10PM–3AM\s+5h/.test(txt), "a short 10PM");
  assert.ok(!/NaN|undefined/.test(txt));
  const legacy = { ...rt };
  delete legacy.shifts;
  assert.ok(!/SHIFT LOG/.test(H.summaryText(legacy, "x")));
  // The watch CSV adds extra shifts and hours as its last columns.
  const csvRows = H.crewRows(
    { ...crew, entries: rot, rotations: [{ from: "", anchor: "2026-12-16" }] },
    p,
    H.DEFAULT_RATES,
    H.DEFAULT_TAX,
  );
  const [head, first] = H.crewCsv(csvRows, "x")
    .split("\r\n")
    .map((l) => l.split(","));
  assert.deepStrictEqual(head.slice(-4), [
    "Extra shifts",
    "Extra shift hours",
    "Holiday hours",
    "Overtime hours",
  ]);
  assert.strictEqual(head.indexOf("Est. net"), 23, "older columns stay put");
  assert.strictEqual(first[head.indexOf("Extra shifts")], "1");
  assert.strictEqual(first[head.indexOf("Extra shift hours")], "7.00");
  assert.ok(/1 extra shift · 7h/.test(H.crewText(csvRows, "x")));
  console.log("shift log tests passed");
}

// ----- Service worker -----
let swChecks = Promise.resolve();
// Offline start needs every file index.html loads to be precached, and the
// precache list must only name files that exist (a typo is a silent miss).
{
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");
  const swSrc = fs.readFileSync(path.join(__dirname, "sw.js"), "utf8");
  const assets = JSON.parse(
    swSrc.match(/const ASSETS = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]/, "]"),
  );
  for (const a of assets) {
    if (a === "./") continue;
    assert.ok(
      fs.existsSync(path.join(__dirname, a)),
      `sw.js precaches missing file ${a}`,
    );
  }
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const local = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((u) => !/^https?:/.test(u));
  // The loader in index.html fetches the app's code by name (FILES), and
  // Babel by URL, rather than through src attributes.
  const files = JSON.parse(
    html.match(/var FILES = (\[[\s\S]*?\]);/)[1].replace(/,\s*\]/, "]"),
  );
  assert.ok(files.length > 10 && files.includes("app.jsx"), "loader FILES");
  for (const u of [...local, ...files]) {
    assert.ok(
      assets.includes("./" + u.replace(/^\.\//, "")),
      `index.html loads ${u} but sw.js doesn't precache it`,
    );
  }
  for (const u of new Set(html.match(/https:\/\/unpkg\.com\/[^"'\s]+/g))) {
    assert.ok(swSrc.includes(`"${u}"`), `sw.js doesn't precache ${u}`);
  }

  // The app shell is network-first. A failed response (404/5xx during a
  // deploy) must not replace the cached index.html, or the next offline start
  // opens an error page instead of the app. A slow network doesn't hold up
  // a launch: after SLOW_MS the saved copy opens, and the network's copy
  // still replaces it for next time.
  const handlers = {};
  const puts = [];
  const cache = {
    put: (k, v) => {
      puts.push([k, v]);
      return Promise.resolve();
    },
  };
  let saved;
  const timers = [];
  const ctx = {
    self: {
      addEventListener: (t, fn) => {
        handlers[t] = fn;
      },
      location: { origin: "https://x.test" },
    },
    caches: {
      open: () => Promise.resolve(cache),
      match: () => Promise.resolve(saved),
    },
    URL,
    Promise,
    // Timers run only when a test says so (fire), so "slow" is exact.
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: () => {},
    Response: { error: () => ({ ok: false, status: 0, error: true }) },
    fetch: null,
  };
  vm.runInNewContext(swSrc, ctx);
  const page = (status) => ({
    ok: status >= 200 && status < 300,
    status,
    clone() {
      return this;
    },
  });
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const fire = () => timers.splice(0).forEach((fn) => fn());
  const navigate = (network, savedCopy) => {
    puts.length = 0;
    timers.length = 0;
    saved = savedCopy;
    ctx.fetch = () => network;
    const kept = [];
    let responded;
    handlers.fetch({
      request: { method: "GET", url: "https://x.test/night-shift-calculator/" },
      preloadResponse: undefined,
      respondWith: (p) => {
        responded = p;
      },
      waitUntil: (p) => kept.push(p),
    });
    return { responded, kept };
  };
  swChecks = (async () => {
    for (const [status, cached] of [
      [200, 1],
      [404, 0],
      [503, 0],
    ]) {
      const res = page(status);
      const { responded, kept } = navigate(Promise.resolve(res));
      assert.strictEqual(await responded, res, `the network's ${status}`);
      await Promise.all(kept);
      assert.strictEqual(
        puts.length,
        cached,
        `a ${status} index.html is ${cached ? "" : "not "}cached`,
      );
    }
    // Slow network: the saved copy opens once SLOW_MS passes, and the
    // network's copy, when it comes, is saved for next time.
    const old = { saved: true };
    let arrive;
    const late = new Promise((r) => (arrive = r));
    let { responded, kept } = navigate(late, old);
    let opened = null;
    responded.then((r) => (opened = r));
    await tick();
    assert.strictEqual(opened, null, "waits for the network at first");
    fire();
    await tick();
    assert.strictEqual(opened, old, "opens the saved copy when slow");
    arrive(page(200));
    await Promise.all(kept);
    assert.strictEqual(puts.length, 1, "the late copy is saved");
    // Slow, and nothing saved yet (first visit): it waits for the network.
    ({ responded, kept } = navigate(Promise.resolve(page(200)), undefined));
    fire();
    assert.strictEqual((await responded).status, 200, "first visit waits");
    // Offline: the saved copy, or an error if there's none.
    ({ responded } = navigate(Promise.reject(new Error("offline")), old));
    assert.strictEqual(await responded, old, "offline opens the saved copy");
    ({ responded } = navigate(Promise.reject(new Error("offline")), undefined));
    assert.ok((await responded).error, "offline with nothing saved");
  })();
}

// Formatting: the cached Intl formatters give exactly what toLocaleString
// and toLocaleDateString gave, which is what every screen and record
// sheet was written against.
{
  const H = require("./helpers.jsx");
  const loc = (v, o) => v.toLocaleString("en-JM", o);
  const two = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  for (let i = -2000; i <= 2000; i++) {
    const v = i * 137.913 + (i % 7) / 3;
    const a = Math.abs(v);
    const money = "$" + loc(a, two);
    assert.strictEqual(
      H.fmt(v),
      v < 0 && money !== "$0.00" ? "−" + money : money,
    );
    assert.strictEqual(H.fmtH(v), loc(v, two));
    assert.strictEqual(
      H.fmtH0(v / 100),
      loc(Math.round(v) / 100, { maximumFractionDigits: 2 }),
    );
    assert.strictEqual(H.numFmt(Math.round(a), 0, 3), loc(Math.round(a)));
  }
  assert.strictEqual(H.fmtShort(2612345), "$2.61M");
  assert.strictEqual(H.fmtShort(-1500), "−$1.5k");
  assert.strictEqual(H.fmtHM(25 / 3), "8h\u00a020m");
  const day = new Date(2026, 11, 16, 15, 5);
  for (const o of [
    { weekday: "long", month: "long", day: "numeric" },
    { weekday: "short", month: "short", day: "numeric" },
    { month: "short", day: "numeric", year: "numeric" },
    { month: "short", year: "numeric" },
  ]) {
    assert.strictEqual(H.fmtDate(day, o), day.toLocaleDateString("en-US", o));
  }
  const withTime = {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  };
  assert.strictEqual(
    H.fmtDate(day, withTime),
    day.toLocaleString("en-US", withTime),
  );
  // A corrupt saved date reads as before instead of throwing.
  assert.strictEqual(
    H.fmtDate(new Date("nope"), { month: "short" }),
    "Invalid Date",
  );
}

swChecks.then(
  () => console.log("calc tests passed"),
  (err) => {
    console.error(err);
    process.exitCode = 1;
  },
);

// Day editor: shifts that overlap can't share a day.
{
  const day = () => ({ ...blankDay() });
  // A Straight Day (8:30AM–4:30PM) overlaps a 7AM and a 3PM, not a 10PM.
  let e = toggleShift(toggleShift(day(), "am7", "S"), "pm3", "S");
  assert.deepStrictEqual(clashingShifts(e, "sd"), ["am7", "pm3"]);
  e = {
    ...e,
    hours: { am7: "6", pm3: "5" },
    duty: { pm3: "vacation" },
    ot: { am7: true },
  };
  e = toggleShift(e, "sd", "S");
  assert.strictEqual(e.sd, true);
  assert.strictEqual(e.am7, false);
  assert.strictEqual(e.pm3, false);
  // The removed shifts' own settings go with them.
  assert.strictEqual(e.hours, undefined);
  assert.strictEqual(e.duty, undefined);
  assert.strictEqual(e.ot, undefined);
  // Ticking a 7AM back takes the Straight Day (and its overtime) off.
  e = toggleShift({ ...e, sdOt: "3" }, "am7", "L");
  assert.strictEqual(e.am7, true);
  assert.strictEqual(e.sd, false);
  assert.strictEqual(e.sdOt, undefined);
  assert.strictEqual(e.dist.am7, "L");
  // 7AM, 3PM and 10PM follow on from each other: all three can be worked.
  e = toggleShift(
    toggleShift(toggleShift(day(), "am7", "S"), "pm3", "S"),
    "pm10",
    "S",
  );
  assert.ok(e.am7 && e.pm3 && e.pm10);
  assert.deepStrictEqual(clashingShifts(e, "pm10"), []);
  // A Straight Day and a 10PM can share a day, but overtime after the
  // Straight Day ends when the 10PM starts: 5h 30m at most.
  e = toggleShift(day(), "sd", "S");
  assert.strictEqual(sdOtMax(e), MAX_SD_OT);
  e = toggleShift({ ...e, sdOt: "8" }, "pm10", "S");
  assert.strictEqual(e.sdOt, String(SD_OT_BEFORE_PM10));
  assert.strictEqual(sdOtMax(e), SD_OT_BEFORE_PM10);
  // Overtime already inside that stays as typed.
  e = toggleShift({ ...toggleShift(day(), "sd", "S"), sdOt: "4" }, "pm10", "S");
  assert.strictEqual(e.sdOt, "4");
  // Unticking a shift drops only its own settings.
  e = toggleShift(
    { ...day(), pm3: true, pm10: true, hours: { pm3: "6", pm10: "8" } },
    "pm3",
    "S",
  );
  assert.strictEqual(e.pm3, false);
  assert.deepStrictEqual(e.hours, { pm10: "8" });
  console.log("shift overlap tests passed");
}

// Rotation history: changing the rotation for one pay period leaves every
// earlier period on the rotation it had.
{
  const H = require("./helpers.jsx");
  const may = periodFor(fromYmd("2026-05-20")); // May 16 – Jun 15
  const jun = periodFor(fromYmd("2026-06-20")); // Jun 16 – Jul 15
  const jul = periodFor(fromYmd("2026-07-20")); // Jul 16 – Aug 15
  const A = "2026-05-22",
    B = "2026-06-17"; // B is A's cycle moved by a day
  assert.notStrictEqual(rotationSlot("2026-06-17", A), "am7");

  // A rotation saved before plans existed holds for all time.
  let plan = H.sanitizeRotations(A);
  assert.deepStrictEqual(plan, [{ from: "", anchor: A }]);
  assert.strictEqual(
    rotationSlot("2020-01-01", plan),
    rotationSlot("2020-01-01", A),
  );

  // Change it for June: May keeps A, June and later take B.
  plan = H.setRotationFrom(plan, jun, B);
  assert.deepStrictEqual(plan, [
    { from: "", anchor: A },
    { from: "2026-06-16", anchor: B },
  ]);
  for (const d of H.periodDays(may))
    assert.strictEqual(rotationSlot(ymd(d), plan), rotationSlot(ymd(d), A));
  for (const d of H.periodDays(jun))
    assert.strictEqual(rotationSlot(ymd(d), plan), rotationSlot(ymd(d), B));
  assert.strictEqual(H.periodRotation(plan, jul), B);
  assert.strictEqual(am7InPeriod(may, plan), am7InPeriod(may, A));

  // May's extra-shift count is unchanged by June's new rotation.
  const mayFill = rotationEntries(may, A, "S");
  assert.strictEqual(rotationStats(mayFill, may, plan).extra, 0);
  assert.deepStrictEqual(
    aggregate(mayFill, may, "basic", "S", {}, {}, DEFAULT_RATES, plan)
      .extraShifts,
    aggregate(mayFill, may, "basic", "S", {}, {}, DEFAULT_RATES, A).extraShifts,
  );

  // Stop it for July only: June keeps B.
  plan = H.setRotationFrom(plan, jul, null);
  assert.strictEqual(H.periodRotation(plan, jun), B);
  assert.strictEqual(H.periodRotation(plan, jul), null);
  assert.strictEqual(rotationSlot("2026-07-20", plan), null);
  assert.strictEqual(H.hasRotationIn(plan, jul), false);
  assert.strictEqual(H.latestAnchor(plan), B);
  // The picker on a period with none starts from the latest rotation.
  assert.strictEqual(rotationSlot(am7InPeriod(jul, plan), B), "am7");

  // Going back and changing May leaves June's own rotation alone.
  plan = H.setRotationFrom(plan, may, B);
  assert.strictEqual(H.periodRotation(plan, may), B);
  assert.strictEqual(H.periodRotation(plan, jun), B);
  assert.strictEqual(H.periodRotation(plan, H.shiftPeriod(may, -1)), A);

  // Setting the rotation a period already has adds nothing; the same cycle
  // from another 7AM counts as the same.
  const same = H.setRotationFrom([{ from: "", anchor: A }], jun, "2026-05-26");
  assert.deepStrictEqual(same, [{ from: "", anchor: A }]);
  // First rotation ever holds from its period, not before.
  const first = H.setRotationFrom([], jun, B);
  assert.deepStrictEqual(first, [{ from: "2026-06-16", anchor: B }]);
  assert.strictEqual(H.periodRotation(first, may), null);

  // Bad shapes from a hand-edited backup are dropped.
  assert.deepStrictEqual(H.sanitizeRotations("soon"), []);
  assert.deepStrictEqual(H.sanitizeRotations(null), []);
  assert.deepStrictEqual(
    H.sanitizeRotations([
      { from: "x", anchor: A },
      { from: "2026-06-16", anchor: "y" },
      3,
      { from: "2026-07-16", anchor: B },
    ]),
    [{ from: "2026-07-16", anchor: B }],
  );

  // Record sheet columns follow the period's own rotation.
  const plan2 = H.setRotationFrom(H.sanitizeRotations(A), jun, B);
  const junFill = rotationEntries(jun, B, "S");
  const sheet = H.shiftSheet(junFill, jun, plan2);
  assert.strictEqual(Object.values(sheet.overtime).flat().length, 0);
  assert.deepStrictEqual(sheet, H.shiftSheet(junFill, jun, B));

  // A crew saved with one rotationAnchor comes back as a plan.
  assert.deepStrictEqual(
    H.sanitizeCrew({
      ...H.blankCrew(),
      rotations: undefined,
      rotationAnchor: A,
    }).rotations,
    [{ from: "", anchor: A }],
  );
  console.log("rotation history tests passed");
}

// A rotation changed partway through a pay period: days before the change
// keep the old cycle, the change day and after take the new one.
{
  const H = require("./helpers.jsx");
  const jun = periodFor(fromYmd("2026-06-20")); // Jun 16 – Jul 15
  const jul = periodFor(fromYmd("2026-07-20"));
  const A = "2026-05-22",
    B = "2026-06-29"; // a different cycle from A's
  const change = "2026-06-28";
  let plan = H.setRotationFrom(H.sanitizeRotations(A), jun, B, change);
  assert.deepStrictEqual(plan, [
    { from: "", anchor: A },
    { from: change, anchor: B },
  ]);
  // The period's first day still speaks for the old rotation.
  assert.strictEqual(H.periodRotation(plan, jun), A);
  assert.strictEqual(H.periodRotation(plan, jul), B);
  assert.deepStrictEqual(H.rotationChangesIn(plan, jun), [
    { from: change, anchor: B },
  ]);
  assert.deepStrictEqual(H.rotationChangesIn(plan, jul), []);
  for (const d of H.periodDays(jun)) {
    const k = ymd(d);
    assert.strictEqual(
      rotationSlot(k, plan),
      rotationSlot(k, k < change ? A : B),
    );
  }

  // The fill covers the change day on, on the new cycle only.
  const fill = rotationEntries(jun, B, "S", change);
  assert.ok(Object.keys(fill).every((k) => k >= change));
  assert.deepStrictEqual(
    fill,
    Object.fromEntries(
      Object.entries(rotationEntries(jun, B, "S")).filter(([k]) => k >= change),
    ),
  );

  // Replacing from the change day leaves earlier days (and other periods)
  // alone; nothing on the new rotation counts as extra.
  const before = rotationEntries(jun, A, "S");
  const outside = { "2026-05-20": before["2026-06-17"] || { am7: true } };
  const merged = mergePeriodFill(
    { ...outside, ...before },
    jun,
    fill,
    true,
    change,
  );
  for (const k of Object.keys(before))
    if (k < change) assert.deepStrictEqual(merged[k], before[k]);
  assert.deepStrictEqual(merged["2026-05-20"], outside["2026-05-20"]);
  for (const d of H.periodDays(jun)) {
    const k = ymd(d);
    if (k >= change) assert.deepStrictEqual(merged[k], fill[k]);
  }
  assert.strictEqual(rotationStats(merged, jun, plan).extra, 0);
  assert.strictEqual(
    aggregate(merged, jun, "basic", "S", {}, {}, DEFAULT_RATES, plan)
      .extraShifts,
    0,
  );
  // Without the change saved, the new days would read as extras.
  assert.ok(rotationStats(merged, jun, A).extra > 0);

  // planEntries fills each side of the change with its own cycle.
  const inJun = H.periodDays(jun)
    .map(ymd)
    .filter((k) => merged[k]);
  assert.deepStrictEqual(
    H.planEntries(jun, plan, "S"),
    Object.fromEntries(inJun.map((k) => [k, merged[k]])),
  );

  // Setting the whole period again replaces the mid-period change.
  const whole = H.setRotationFrom(plan, jun, B);
  assert.deepStrictEqual(whole, [
    { from: "", anchor: A },
    { from: "2026-06-16", anchor: B },
  ]);
  assert.deepStrictEqual(H.rotationChangesIn(whole, jun), []);
  // So does stopping it for the period.
  const stopped = H.setRotationFrom(plan, jun, null);
  assert.strictEqual(H.hasRotationIn(stopped, jun), false);
  assert.strictEqual(rotationSlot(change, stopped), null);
  // A later change in the same period replaces an earlier-saved one after it.
  const later = H.setRotationFrom(plan, jun, A, "2026-06-20");
  assert.deepStrictEqual(later, [{ from: "", anchor: A }]);

  // A rotation that starts partway through a period with none before it
  // still counts as this period's rotation.
  const fresh = H.setRotationFrom([], jun, B, change);
  assert.deepStrictEqual(fresh, [{ from: change, anchor: B }]);
  assert.strictEqual(H.periodRotation(fresh, jun), null);
  assert.strictEqual(H.hasRotationIn(fresh, jun), true);
  assert.strictEqual(rotationSlot("2026-06-20", fresh), null);
  // A start day outside the period falls back to the period's first day.
  assert.deepStrictEqual(H.setRotationFrom([], jun, B, "2026-08-01"), [
    { from: "2026-06-16", anchor: B },
  ]);
  // clearPeriodEntries with a start day only clears from it.
  const cleared = clearPeriodEntries(merged, jun, change);
  assert.ok(Object.keys(cleared).every((k) => k < change));
  assert.deepStrictEqual(cleared["2026-05-20"], outside["2026-05-20"]);
  console.log("mid-period rotation tests passed");
}

// ----- Save online (cloud.jsx): comparing data and the sync rules -----
{
  const C = require("./cloud.jsx");
  const H = require("./helpers.jsx");

  // stableJson: the same data gives the same text whatever the key order
  // (Postgres hands jsonb keys back in its own order).
  assert.strictEqual(
    C.stableJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: "x" } }),
    C.stableJson({ a: { c: "x", d: [1, { y: 2, z: 1 }] }, b: 1 }),
  );
  assert.strictEqual(C.stableJson({ a: undefined, b: null }), '{"b":null}');
  assert.strictEqual(C.stableJson([undefined, 1]), "[null,1]");
  assert.strictEqual(
    C.stableJson({ x: 'é\n"' }),
    JSON.stringify({ x: 'é\n"' }),
  );

  // hashText: steady, 16 hex digits, and moved by any change.
  const h1 = C.hashText(
    C.stableJson({ entries: { "2026-06-01": { pm3: true } } }),
  );
  assert.match(h1, /^[0-9a-f]{16}$/);
  assert.strictEqual(
    h1,
    C.hashText(C.stableJson({ entries: { "2026-06-01": { pm3: true } } })),
  );
  assert.notStrictEqual(
    h1,
    C.hashText(C.stableJson({ entries: { "2026-06-01": { pm3: false } } })),
  );
  assert.notStrictEqual(C.hashText(""), C.hashText(" "));

  // isBlankState: a fresh install (rates, theme, an empty watch) has nothing
  // to keep; any shift, saved period, template or watch person does.
  const fresh = {
    mode: "basic",
    entries: {},
    rates: H.DEFAULT_RATES,
    theme: "dark",
    snapshots: [],
    templates: [],
    crew: H.blankCrew(),
    crewHistory: [],
    onboarded: false,
  };
  assert.strictEqual(C.isBlankState(fresh), true);
  assert.strictEqual(C.isBlankState(null), true);
  assert.strictEqual(C.isBlankState({ ...fresh, onboarded: true }), false);
  assert.strictEqual(
    C.isBlankState({ ...fresh, entries: { "2026-06-01": { pm3: true } } }),
    false,
  );
  assert.strictEqual(C.isBlankState({ ...fresh, snapshots: [{}] }), false);
  assert.strictEqual(C.isBlankState({ ...fresh, templates: [{}] }), false);
  assert.strictEqual(C.isBlankState({ ...fresh, crewHistory: [{}] }), false);
  assert.strictEqual(
    C.isBlankState({
      ...fresh,
      crew: { ...H.blankCrew(), members: [H.newMember("A", "1")] },
    }),
    false,
  );
  assert.strictEqual(
    C.isBlankState({
      ...fresh,
      crew: { ...H.blankCrew(), entries: { "2026-06-01": { pm3: true } } },
    }),
    false,
  );

  // syncPlan, case by case. same() is only asked when it matters.
  const never = () => {
    throw new Error("same() asked when it didn't matter");
  };
  const loc = (hash, blank, same = never) => ({ hash, blank, same });
  const row = (rev) => ({ rev, data: {} });
  // Never compared with the online copy here (first sign-in on this device).
  const unlinked = { rev: null, hash: null };
  assert.strictEqual(C.syncPlan(unlinked, null, loc("a", true)), "none");
  assert.strictEqual(C.syncPlan(unlinked, null, loc("a", false)), "push");
  assert.strictEqual(C.syncPlan(unlinked, row(4), loc("a", true)), "pull");
  assert.strictEqual(
    C.syncPlan(
      unlinked,
      row(4),
      loc("a", false, () => true),
    ),
    "adopt",
  );
  assert.strictEqual(
    C.syncPlan(
      unlinked,
      row(4),
      loc("a", false, () => false),
    ),
    "ask",
  );
  // rev 0: there was no online copy when this device last looked.
  const none = { rev: 0, hash: "a" };
  assert.strictEqual(C.syncPlan(none, null, loc("a", true)), "none");
  assert.strictEqual(C.syncPlan(none, null, loc("b", false)), "push");
  assert.strictEqual(C.syncPlan(none, row(1), loc("a", true)), "pull");
  assert.strictEqual(
    C.syncPlan(
      none,
      row(1),
      loc("b", false, () => false),
    ),
    "ask",
  );
  // In step at rev 3.
  const linked = { rev: 3, hash: "a" };
  assert.strictEqual(C.syncPlan(linked, row(3), loc("a", false)), "none");
  assert.strictEqual(C.syncPlan(linked, row(3), loc("b", false)), "push");
  assert.strictEqual(
    C.syncPlan(linked, row(3), loc("b", true)),
    "push",
    "clearing everything here still saves",
  );
  assert.strictEqual(
    C.syncPlan(linked, row(5), loc("a", false)),
    "pull",
    "another device saved; this one didn't change",
  );
  assert.strictEqual(
    C.syncPlan(linked, row(5), loc("b", false)),
    "ask",
    "both changed",
  );
  assert.strictEqual(
    C.syncPlan(linked, null, loc("a", false)),
    "gone",
    "deleted on another device",
  );
  assert.strictEqual(C.syncPlan(linked, null, loc("b", false)), "gone");

  // Two devices taking turns, by the rules above: whoever saves first wins,
  // the other loads it, and only a real clash asks.
  {
    let server = null; // { rev, data }
    const dev = () => ({ meta: { rev: null, hash: null }, data: null });
    const hashOf = (d) => C.hashText(C.stableJson(d));
    const look = (d) => {
      const local = {
        hash: hashOf(d.data),
        blank: C.isBlankState(d.data),
        same: () =>
          !!server && C.stableJson(server.data) === C.stableJson(d.data),
      };
      const plan = C.syncPlan(d.meta, server, local);
      if (plan === "push") {
        server = {
          rev: (server ? server.rev : 0) + 1,
          data: JSON.parse(JSON.stringify(d.data)),
        };
        d.meta = { rev: server.rev, hash: local.hash };
      } else if (plan === "pull") {
        d.data = JSON.parse(JSON.stringify(server.data));
        d.meta = { rev: server.rev, hash: hashOf(d.data) };
      } else if (plan === "adopt" || plan === "none") {
        d.meta = { rev: server ? server.rev : 0, hash: local.hash };
      }
      return plan;
    };
    const phone = dev();
    const ipad = dev();
    phone.data = {
      ...fresh,
      onboarded: true,
      entries: { "2026-06-01": { pm3: true } },
    };
    ipad.data = { ...fresh };
    assert.strictEqual(look(phone), "push");
    assert.strictEqual(server.rev, 1);
    assert.strictEqual(
      look(ipad),
      "pull",
      "a blank second device loads the online copy",
    );
    assert.deepStrictEqual(ipad.data, phone.data);
    assert.strictEqual(look(ipad), "none");
    ipad.data = {
      ...ipad.data,
      entries: { ...ipad.data.entries, "2026-06-02": { pm10: true } },
    };
    assert.strictEqual(look(ipad), "push");
    assert.strictEqual(
      look(phone),
      "pull",
      "the phone picks up the iPad's change",
    );
    assert.deepStrictEqual(phone.data, ipad.data);
    phone.data = { ...phone.data, basePay: { monthly: "1", compulsory: "" } };
    ipad.data = { ...ipad.data, basePay: { monthly: "2", compulsory: "" } };
    assert.strictEqual(look(phone), "push");
    assert.strictEqual(
      look(ipad),
      "ask",
      "both changed: ask, never overwrite silently",
    );
    assert.strictEqual(server.data.basePay.monthly, "1");
  }

  // cloudSummary: what each copy holds, in a line.
  assert.strictEqual(C.cloudSummary(fresh), "No shifts or saved periods");
  assert.strictEqual(
    C.cloudSummary({
      entries: { a: {}, b: {} },
      snapshots: [{}],
      crew: { members: [{}, {}, {}] },
    }),
    "2 days of shifts · 1 saved period · 3 people on the watch",
  );
  assert.strictEqual(C.cloudSummary({ entries: { a: {} } }), "1 day of shifts");
  assert.strictEqual(C.cloudSummary(null), "Nothing saved");

  // cloudAgo
  const t0 = Date.parse("2026-12-09T12:00:00Z");
  assert.strictEqual(C.cloudAgo("2026-12-09T11:59:40Z", t0), "just now");
  assert.strictEqual(C.cloudAgo("2026-12-09T11:55:00Z", t0), "5 min ago");
  assert.strictEqual(C.cloudAgo("2026-12-09T09:00:00Z", t0), "3 h ago");
  assert.strictEqual(C.cloudAgo("", t0), "");
  assert.ok(/^\d{1,2} \w{3}, /.test(C.cloudAgo("2026-12-01T09:00:00Z", t0)));

  // cloudJwtExp reads a JWT's expiry (base64url, unpadded); junk gives 0.
  const b64u = (o) =>
    Buffer.from(JSON.stringify(o))
      .toString("base64")
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
  assert.strictEqual(
    C.cloudJwtExp(
      `${b64u({ alg: "EdDSA" })}.${b64u({ sub: "u-é~?", exp: 1796836804 })}.sig`,
    ),
    1796836804000,
  );
  assert.strictEqual(C.cloudJwtExp("nope"), 0);

  // This device's link survives a reload, and junk in storage can't break it.
  const was = global.localStorage;
  const mem = new Map();
  global.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  assert.deepStrictEqual(C.loadCloudMeta(), C.blankCloudMeta());
  const m = {
    user: { id: "u1", email: "a@b.co", name: "a" },
    uid: "u1",
    email: "a@b.co",
    rev: 7,
    hash: h1,
    at: "2026-12-09T12:00:00Z",
  };
  C.saveCloudMeta(m);
  assert.deepStrictEqual(C.loadCloudMeta(), m);
  mem.set(
    C.CLOUD_KEY,
    JSON.stringify({ user: { id: 5 }, rev: -2, hash: 9, at: {} }),
  );
  assert.deepStrictEqual(C.loadCloudMeta(), C.blankCloudMeta());
  mem.set(C.CLOUD_KEY, "{not json");
  assert.deepStrictEqual(C.loadCloudMeta(), C.blankCloudMeta());
  mem.set(C.CLOUD_KEY, "[]");
  assert.deepStrictEqual(C.loadCloudMeta(), C.blankCloudMeta());
  global.localStorage = was;

  console.log("save online tests passed");
}

// ----- Shift reminders -----
{
  const H = require("./helpers.jsx");
  const C = require("./cloud.jsx");
  const fs = require("fs");
  const day = (k, extra) => ({ ...H.blankDay(), [k]: true, ...extra });
  // 10AM in Jamaica (3PM UTC) on Wed 16 Dec 2026; the rotation puts a 7AM on the 16th.
  const now = Date.UTC(2026, 11, 16, 15, 0);
  const plan = [{ from: "", anchor: "2026-12-16" }];

  // The rotation alone: 7AM, 3PM, 10PM, off. Today's 7AM (reminder 6AM) has passed.
  let r = H.shiftReminders({}, plan, now, 7);
  assert.deepStrictEqual(
    r.map((x) => [x.day, x.shift, x.at]),
    [
      ["2026-12-17", "pm3", "2026-12-17T19:00:00.000Z"],
      ["2026-12-18", "pm10", "2026-12-19T02:00:00.000Z"],
      ["2026-12-20", "am7", "2026-12-20T11:00:00.000Z"],
      ["2026-12-21", "pm3", "2026-12-21T19:00:00.000Z"],
      ["2026-12-22", "pm10", "2026-12-23T02:00:00.000Z"],
    ],
  );
  assert.deepStrictEqual(
    { title: r[0].title, body: r[0].body },
    { title: "3PM shift in 1 hour", body: "Starts at 3PM · Thu 17 Dec" },
  );

  // A day's own shifts stand in for the rotation: leave and a shift given
  // away get none; a Straight Day is at 7:30AM; a duty is named.
  const entries = {
    "2026-12-17": day("pm3", { duty: { pm3: "vacation" } }),
    "2026-12-18": {
      ...day("pm10"),
      am7: true,
      dist: { am7: "S", pm3: "S", pm10: "S" },
      duty: { am7: "orderly" },
    },
    "2026-12-19": day("sd"),
    "2026-12-20": day("am7", { duty: { am7: "exchangeLeave" } }),
  };
  r = H.shiftReminders(entries, plan, now, 4);
  assert.deepStrictEqual(
    r.map((x) => [x.day, x.shift, x.at]),
    [
      ["2026-12-18", "am7", "2026-12-18T11:00:00.000Z"],
      ["2026-12-18", "pm10", "2026-12-19T02:00:00.000Z"],
      ["2026-12-19", "sd", "2026-12-19T12:30:00.000Z"],
    ],
  );
  assert.strictEqual(r[0].body, "Starts at 7AM · Fri 18 Dec · Orderly duty");
  assert.strictEqual(r[2].title, "Straight Day in 1 hour");
  assert.strictEqual(r[2].body, "Starts at 8:30AM · Sat 19 Dec");

  // Only to come; the window and the cap; no rotation and nothing logged: none.
  assert.strictEqual(
    H.shiftReminders({}, plan, Date.UTC(2026, 11, 17, 19, 0), 0).length,
    0,
    "a reminder due now has gone",
  );
  assert.strictEqual(
    H.shiftReminders({}, plan, Date.UTC(2026, 11, 17, 18, 59), 0).length,
    1,
  );
  assert.strictEqual(H.shiftReminders({}, plan, now, 28).length, 21);
  assert.strictEqual(H.shiftReminders({}, plan, now, 400).length, 64);
  assert.deepStrictEqual(H.shiftReminders({}, [], now), []);
  assert.deepStrictEqual(H.shiftReminders({}, null, now), []);
  // Just before midnight UTC it's still the same day in Jamaica: the date
  // comes from Jamaica's clock, not the phone's or UTC's.
  r = H.shiftReminders({}, plan, Date.UTC(2026, 11, 17, 4, 59), 0);
  assert.deepStrictEqual(
    r,
    [],
    "7PM on the 16th in Jamaica: the 16th's 7AM has passed",
  );
  r = H.shiftReminders({}, plan, Date.UTC(2026, 11, 17, 5, 0), 0);
  assert.deepStrictEqual(
    r.map((x) => x.shift),
    ["pm3"],
    "midnight in Jamaica: the 17th",
  );
  // Every reminder lands on a minute the sender runs (UTC): 02:00, 11:00, 12:30, 19:00.
  const runs = new Set(["02:00", "11:00", "12:30", "19:00"]);
  const all = H.shiftReminders(
    {
      "2026-12-21": { ...day("am7"), pm3: false, sd: false, pm10: true },
      "2026-12-26": day("sd"),
    },
    plan,
    now,
    28,
  );
  for (const x of all) assert.ok(runs.has(x.at.slice(11, 16)), x.at);
  for (const x of all) assert.ok(x.title.length <= 80 && x.body.length <= 160);

  // The app's push key is the sender's.
  const sender = fs.readFileSync(
    require("path").join(__dirname, "neon/reminders/index.mjs"),
    "utf8",
  );
  assert.strictEqual(
    sender.match(/VAPID_PUBLIC_KEY =\s*"([^"]+)"/)[1],
    C.CLOUD_PUSH_KEY,
  );
  assert.strictEqual(Buffer.from(C.CLOUD_PUSH_KEY, "base64url").length, 65);
  assert.ok(/^https:\/\/[a-z0-9.-]+\.neon\.tech\/$/.test(C.CLOUD_PUSH_URL));

  // The service worker shows pushes and opens the app from a tap.
  const sw = fs.readFileSync(require("path").join(__dirname, "sw.js"), "utf8");
  assert.ok(
    /addEventListener\("push"/.test(sw) && /showNotification\(/.test(sw),
    "push handler",
  );
  assert.ok(
    /addEventListener\("notificationclick"/.test(sw),
    "notification tap",
  );

  console.log("shift reminder tests passed");
}

// Sign-out runs what has to happen while still signed in, first.
(async () => {
  const C = require("./cloud.jsx");
  const was = global.fetch;
  const order = [];
  global.fetch = async (url) => {
    order.push("fetch " + new URL(url).pathname.split("/").pop());
    return {
      ok: true,
      status: 200,
      text: async () => "{}",
      headers: { get: () => null },
    };
  };
  const off = C.cloudBeforeSignOut(async () => order.push("hook"));
  C.cloudBeforeSignOut(async () => {
    throw new Error("ignored");
  });
  await C.cloudSignOut();
  assert.deepStrictEqual(order, ["hook", "fetch sign-out"]);
  off();
  order.length = 0;
  await C.cloudSignOut();
  assert.deepStrictEqual(order, ["fetch sign-out"]);
  global.fetch = was;
  console.log("sign-out hook tests passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
