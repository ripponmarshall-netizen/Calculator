/* Screenshots for the welcome page (welcome.html) and the PWA manifest.

   Opens the real app in headless Chromium with made-up example data (a
   saved rotation, a few extra shifts and a leave day, three saved periods
   and a watch of four people), photographs each screen in the dark and
   light themes, and writes them as WebP to screens/dark and screens/light.

   Run from the repo root, with Playwright available:
     node scripts/screenshots.js

   The app is served straight from this folder (no server needed), React
   included (vendor/). Babel loads from unpkg as usual, when the app has to
   compile itself; where unpkg can't be reached, point NSC_LIBS at a folder
   holding babel.min.js (the same pinned version as index.html) and it's
   served from there.

   Re-run it after a visible change to a screen, then bump CACHE in sw.js. */
"use strict";

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "screens");
const LIBS = process.env.NSC_LIBS || "";
const TYPES = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "application/javascript",
  ".jsx": "text/babel",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
};
const PHONE = { width: 393, height: 852 };
const WIDE = { width: 1180, height: 820 };

/* The link-preview card (screens/og.jpg, 1200 × 630): what WhatsApp and
   the rest show when the welcome page or the app is shared. */
const OG_HTML = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@500;700&display=swap">
<style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; overflow: hidden; background: #000; color: #f5f5f7;
    font-family: -apple-system, "SF Pro Text", Geist, system-ui, sans-serif; position: relative; }
  .glow { position: absolute; inset: -20% 30% -40% -10%;
    background: radial-gradient(closest-side, rgba(255,159,10,0.22), transparent); }
  .txt { position: absolute; left: 72px; top: 92px; width: 640px; }
  .txt img { width: 88px; height: 88px; border-radius: 20px; display: block; }
  h1 { font-size: 62px; letter-spacing: -0.035em; line-height: 1.02; margin-top: 34px; font-weight: 700; }
  h1 span { color: #ff9f0a; }
  p { font-size: 25px; color: #aeaeb2; margin-top: 22px; line-height: 1.4; }
  small { display: block; font-size: 19px; color: #98989d; margin-top: 26px; }
  .phone { position: absolute; right: 70px; top: 46px; width: 330px; padding: 8px; border-radius: 44px;
    background: #0c0c0e; box-shadow: 0 0 0 1px rgba(255,255,255,0.12), 0 40px 80px -30px rgba(0,0,0,0.8); }
  .phone img { display: block; width: 100%; border-radius: 36px; }
</style></head><body>
  <div class="glow"></div>
  <div class="txt">
    <img src="/icon-192.svg" alt="">
    <h1>Night Shift Calculator. <span>Your pay, worked out.</span></h1>
    <p>SP1, SP2, meal and taxi, base pay, overtime and holiday pay from your shift calendar.</p>
    <small>Free · works offline · your data stays on your phone · unofficial, for JFB personnel</small>
  </div>
  <div class="phone"><img src="/screens/dark/home.webp" alt=""></div>
</body></html>`;

/* Serve the repo at http://app.local/, and the CDN scripts from NSC_LIBS
   when it's set. The service worker is left out: it would cache this run. */
async function serve(page) {
  await page.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "unpkg.com" && LIBS) {
      return route.fulfill({
        path: path.join(LIBS, path.basename(u.pathname)),
        contentType: "application/javascript",
      });
    }
    if (u.hostname !== "app.local") return route.continue();
    if (u.pathname === "/__og.html") {
      return route.fulfill({ body: OG_HTML, contentType: "text/html" });
    }
    const p = u.pathname === "/" ? "/index.html" : u.pathname;
    const file = path.join(ROOT, decodeURIComponent(p));
    if (p === "/sw.js" || !file.startsWith(ROOT) || !fs.existsSync(file)) {
      return route.fulfill({ status: 404, body: "" });
    }
    return route.fulfill({
      path: file,
      contentType: TYPES[path.extname(file)] || "application/octet-stream",
    });
  });
}

/* Example data, made with the app's own functions so it's always in the
   shape the app saves. Every name, number and amount is made up. */
function seedData(theme) {
  /* global periodFor, shiftPeriod, rotationEntries, rotationSlot, ymd, blankDay,
     periodDays, aggregate, periodLabel, periodKey, DEFAULT_RATES, DEFAULT_TAX,
     newMember, crewDayFrom */
  const today = periodFor(new Date());
  const anchor = ymd(today.start);
  const rotations = [{ from: "", anchor }];
  const basePay = { monthly: "185000", compulsory: "12000" };
  const entries = {};
  const periods = [-3, -2, -1, 0].map((d) => shiftPeriod(today, d));
  for (const p of periods)
    Object.assign(entries, rotationEntries(p, anchor, "S"));
  const set = (key, fn) => {
    const e = entries[key] || blankDay();
    entries[key] = fn({ ...e, dist: { ...e.dist } });
  };
  // Days of a period that the rotation puts on a given slot.
  const slotDays = (p, slot) =>
    periodDays(p)
      .map(ymd)
      .filter((k) => rotationSlot(k, anchor) === slot);
  // Extra shifts: a different number each period, so History has a trend.
  const extras = [1, 2, 1, 3];
  periods.forEach((p, i) => {
    const off = slotDays(p, "off");
    for (let j = 0; j < extras[i]; j++) {
      const key = off[1 + j * 2];
      if (key) set(key, (e) => ({ ...e, [j % 2 ? "pm10" : "pm3"]: true }));
    }
  });
  // This period: a Straight Day with overtime after it (on an off day the
  // extras above left free: it can't share a day with a 3PM), a 10PM after
  // a 3PM and a day of vacation leave.
  const cur = periods[3];
  const sdDay = slotDays(cur, "off")[4];
  if (sdDay) set(sdDay, (e) => ({ ...e, sd: true, sdOt: "2.5" }));
  const pm3Day = slotDays(cur, "pm3")[1];
  if (pm3Day) set(pm3Day, (e) => ({ ...e, pm10: true }));
  const leaveDay = slotDays(cur, "am7")[3];
  if (leaveDay) set(leaveDay, (e) => ({ ...e, duty: { am7: "vacation" } }));

  // Three earlier periods already saved, one checked against its pay slip.
  const rates = { ...DEFAULT_RATES, otUnit: "hours" };
  const counts = { pm3: "", pm10: "", am7: "" };
  const snapshots = periods.slice(0, 3).map((p, i) => {
    const t = aggregate(
      entries,
      p,
      "basic",
      "S",
      counts,
      basePay,
      rates,
      rotations,
    );
    const { dayHours, dayHolidayHours, ...kept } = t;
    void dayHours;
    void dayHolidayHours;
    const at = new Date(p.end.getTime() + 2 * 86400000).toISOString();
    const snap = {
      at,
      period: periodLabel(p),
      periodKey: periodKey(p),
      mode: "basic",
      basicDistance: "S",
      totals: { ...kept, rates: { ...t.rates } },
      counts,
      basePay,
      tax: { ...DEFAULT_TAX },
    };
    if (i === 2) {
      snap.reconcile = {
        sp1: String(t.sp1),
        sp2: String(t.sp2),
        meal: String(t.meal),
        taxi: String(t.taxi),
        at,
      };
    }
    return snap;
  });

  // A watch of four, on the same rotation, each with their own pay.
  const crewEntries = {};
  const watchFill = rotationEntries(cur, anchor, "S");
  for (const d of periodDays(cur)) {
    const day = crewDayFrom(watchFill[ymd(d)]);
    if (day) crewEntries[ymd(d)] = day;
  }
  const people = [
    ["A. Brown", "5512", "L/Cpl", "178000", "S"],
    ["C. Davis", "5530", "Cpl", "192500", "L"],
    ["K. Morgan", "5547", "Sgt", "214000", "S"],
    ["T. Campbell", "5561", "Fm", "165000", "S"],
  ];
  const members = people.map(([name, empNo, rank, monthly, dist], i) => {
    const m = { ...newMember(name, empNo), id: "m" + i, rank, dist };
    m.basePay = { monthly, compulsory: "12000" };
    return m;
  });
  const extraDay = slotDays(cur, "off")[2];
  if (extraDay) {
    members[1].days[extraDay] = { ...blankDay(), pm3: true };
  }
  const vlDay = slotDays(cur, "pm10")[2];
  if (vlDay && crewEntries[vlDay]) {
    members[2].days[vlDay] = {
      ...crewEntries[vlDay],
      duty: { pm10: "vacation" },
    };
  }

  const s = JSON.parse(localStorage.getItem("nsc:v3") || "{}");
  Object.assign(s, {
    theme,
    onboarded: true,
    entries,
    rotations,
    basePay,
    snapshots,
    crew: {
      entries: crewEntries,
      members,
      rotations,
      sortBy: "name",
      watch: "A Watch",
      station: "Port Antonio",
    },
    crewHistory: [],
  });
  localStorage.setItem("nsc:v3", JSON.stringify(s));
  // Home's calendar open, whatever the last run left.
  localStorage.setItem("nsc:ui", JSON.stringify({ calendarOpen: true }));
  return { sdDay };
}

/* Encode a PNG screenshot as WebP at `width` pixels wide, in the page. */
async function toWebp(page, png, width, file) {
  const data = await page.evaluate(
    async ({ b64, w }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + b64;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = w;
      c.height = Math.round((img.height * w) / img.width);
      const ctx = c.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/webp", 0.86).split(",")[1];
    },
    { b64: png.toString("base64"), w: width },
  );
  fs.writeFileSync(file, Buffer.from(data, "base64"));
}

/* The app with its loading screen gone and entrances finished. */
async function settle(page, ms = 2600) {
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("nsc-booting"),
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(ms);
}

/* Scroll so `selector` sits just under the sticky header. */
async function scrollTo(page, selector, nth = 0) {
  await page.evaluate(
    ({ sel, n }) => {
      const el = document.querySelectorAll(sel)[n];
      const header = document.querySelector(".nsc-header");
      const top = el.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, top - (header ? header.offsetHeight : 0) - 12);
    },
    { sel: selector, n: nth },
  );
  await page.waitForTimeout(900);
}

async function tap(page, locator) {
  await locator.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(250);
  await locator.click();
}

async function shootTheme(browser, theme) {
  const dir = path.join(OUT, theme);
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({
    viewport: PHONE,
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await serve(page);
  await page.goto("http://app.local/");
  await page.waitForFunction(
    () => typeof window.rotationEntries === "function",
  );
  const { sdDay } = await page.evaluate(seedData, theme);
  await page.reload();
  await settle(page);
  const shot = async (name) => {
    await toWebp(
      page,
      await page.screenshot(),
      600,
      path.join(dir, name + ".webp"),
    );
    console.log(`${theme}/${name}.webp`);
  };

  await shot("home");

  await scrollTo(page, "#calendar-section");
  await shot("calendar");

  if (sdDay) {
    const d = Number(sdDay.slice(8));
    const cell = page
      .locator(".nsc-day", { hasText: new RegExp("^" + d + "\\b") })
      .first();
    await tap(page, cell);
    await page.waitForTimeout(1100);
    await shot("day");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(600);
  }

  await scrollTo(page, "section:has(.nsc-bd-row)");
  await shot("breakdown");

  await tap(page, page.getByRole("button", { name: "Setup", exact: true }));
  await page.waitForTimeout(800);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.waitForTimeout(800);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(700);
  await shot("setup");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.waitForTimeout(800);

  await page.getByRole("tab", { name: /History/ }).click();
  await settle(page, 2200);
  await shot("history");

  await tap(page, page.getByRole("button", { name: /^Open / }).first());
  await page.waitForTimeout(1100);
  await tap(page, page.getByRole("button", { name: /pay slip/ }).first());
  await page.waitForTimeout(1000);
  await shot("payslip");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);

  await page.getByRole("tab", { name: /Watch/ }).click();
  await settle(page, 1800);
  await scrollTo(page, "main section", 1);
  await shot("watch");

  await ctx.close();

  // iPad landscape: Home in two columns.
  const wide = await browser.newContext({
    viewport: WIDE,
    deviceScaleFactor: 1.5,
    colorScheme: theme,
  });
  const wp = await wide.newPage();
  await serve(wp);
  await wp.goto("http://app.local/");
  await wp.waitForFunction(() => typeof window.rotationEntries === "function");
  await wp.evaluate(seedData, theme);
  await wp.reload();
  await settle(wp);
  await toWebp(wp, await wp.screenshot(), 1400, path.join(dir, "wide.webp"));
  console.log(`${theme}/wide.webp`);
  await wide.close();
}

/* The link-preview card, drawn from the dark Home screenshot. */
async function shootOg(browser) {
  const ctx = await browser.newContext({
    viewport: { width: 1200, height: 630 },
  });
  const page = await ctx.newPage();
  await serve(page);
  await page.goto("http://app.local/__og.html");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({
    path: path.join(OUT, "og.jpg"),
    type: "jpeg",
    quality: 84,
  });
  console.log("og.jpg");
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const theme of ["dark", "light"]) await shootTheme(browser, theme);
    await shootOg(browser);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
