/* cloud.jsx — optional sign-in that keeps a copy of your data online.

   Plain JavaScript (no JSX), so calc.test.js can load the sync rules in Node.
   The screens that use it are in account.jsx.

   Neon Auth (Managed Better Auth) signs people in with an email and password.
   Neon's Data API (PostgREST) holds one row per person in public.app_state:
   the same JSON as a Backup file, a revision number the database counts up on
   every save, the device that saved it and when. Row-level security lets a
   signed-in person read and write only their own row; nobody else's.

   Sessions. Neon Auth keeps its session in its own cookie (HttpOnly, Secure,
   SameSite=None, Partitioned), so every auth call sends credentials. The app
   (github.io) and Neon Auth (neon.tech) are different sites, which makes it a
   third-party cookie: Chrome and the Android app keep it, and Safari keeps
   partitioned ones from iOS 26.2. A browser that drops it lets sign-in succeed
   but then has no session; cloudSignIn reports that as "blocked" so the app
   can say so instead of failing quietly. The Data API takes a short-lived JWT
   (15 minutes), read from get-session's set-auth-jwt header.

   The URLs below are public endpoints, not secrets: what protects the data is
   the sign-in, the row-level security and the CORS allowlist on both. */

const CLOUD_AUTH_URL = "https://ep-long-dust-be2qqxtg.neonauth.c-9.us-east-2.aws.neon.tech/neondb/auth";
const CLOUD_DATA_URL = "https://ep-long-dust-be2qqxtg.apirest.c-9.us-east-2.aws.neon.tech/neondb/rest/v1";
// Shift reminders (reminders.jsx): the sender's public key (VAPID, the half
// push services check its notifications against), and its address, which
// the app calls only for a test notification.
const CLOUD_PUSH_KEY = "BA_GJgTHf-qGlYH7DwwZR88jPOOJdtfHXYkd1JDeO4B07Z9UFih1TjZt_dS9XYOVOhGYYgip5Ey4FBfk106Mszc";
const CLOUD_PUSH_URL = "https://br-still-unit-beng8vy4-reminders.compute.c-9.us-east-2.aws.neon.tech/";
// This device's link to the online copy (see blankCloudMeta). Kept apart
// from nsc:v3 so a Backup file or a restore never carries it.
const CLOUD_KEY = "nsc:cloud";
const CLOUD_MIN_PASSWORD = 8;

class CloudError extends Error {
  constructor(code, message, status) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
}

const CLOUD_OFFLINE = "No connection. Try again when you're online.";
const CLOUD_BLOCKED = "You're signed in, but this browser blocked the sign-in, so the app can't stay signed in. On an iPhone, update to iOS 26.2 or later (Settings → General → Software Update) and try again. Your data is still on this phone, and Backup still works.";
const CLOUD_SIGNED_OUT = "Your sign-in has ended. Sign in again to keep saving online.";

/* Neon Auth's error codes, in the app's words. Anything else shows the
   server's own message. */
const CLOUD_AUTH_MESSAGES = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password don't match. Check them, or tap Forgot password.",
  USER_ALREADY_EXISTS: "There's already an account for that email. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "There's already an account for that email. Sign in instead.",
  PASSWORD_TOO_SHORT: `Use at least ${CLOUD_MIN_PASSWORD} characters.`,
  PASSWORD_TOO_LONG: "That password is too long.",
  INVALID_EMAIL: "That doesn't look like an email address.",
  INVALID_OTP: "That code isn't right. Check the email and try again.",
  OTP_EXPIRED: "That code has expired. Send a new one.",
  TOO_MANY_ATTEMPTS: "Too many tries. Send a new code.",
};

/* ----- this device's link -----
   user: who is signed in (null when signed out).
   uid / email: the last account used here, kept after signing out, so
     signing back in to the same account carries on where it left off (and
     the form can offer the email).
   rev: the online copy's revision this device's data was last in step with.
     null: not compared yet (first sign-in here, or another account).
     0: there was no online copy.
   hash: hashText(stableJson(state)) at that point; the data has changed
     on this device since whenever the current hash differs.
   at: when this device last saved or loaded the online copy. */
function blankCloudMeta() {
  return { user: null, uid: null, email: "", rev: null, hash: null, at: null };
}
function loadCloudMeta() {
  try {
    const m = JSON.parse(localStorage.getItem(CLOUD_KEY) || "null");
    if (m && typeof m === "object" && !Array.isArray(m)) {
      const user = m.user && typeof m.user.id === "string" ? { id: m.user.id, email: String(m.user.email || ""), name: String(m.user.name || "") } : null;
      return {
        user,
        uid: typeof m.uid === "string" ? m.uid : user ? user.id : null,
        email: typeof m.email === "string" ? m.email : user ? user.email : "",
        rev: Number.isInteger(m.rev) && m.rev >= 0 ? m.rev : null,
        hash: typeof m.hash === "string" ? m.hash : null,
        at: typeof m.at === "string" ? m.at : null,
      };
    }
  } catch {}
  return blankCloudMeta();
}
function saveCloudMeta(m) {
  try { localStorage.setItem(CLOUD_KEY, JSON.stringify(m)); } catch {}
}

/* ----- comparing data -----
   JSON with every object's keys sorted, so the same data always gives the
   same text: Postgres (jsonb) hands keys back in its own order. */
function stableJson(v) {
  if (v === undefined || typeof v === "function") return "null";
  if (Array.isArray(v)) return "[" + v.map(stableJson).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).sort()
      .filter((k) => v[k] !== undefined && typeof v[k] !== "function")
      .map((k) => JSON.stringify(k) + ":" + stableJson(v[k]))
      .join(",") + "}";
  }
  const s = JSON.stringify(v);
  return s === undefined ? "null" : s;
}
/* Two 32-bit FNV-1a passes (different seeds), as 16 hex digits: only ever
   compared with an earlier hash of this device's own data. */
function hashText(s) {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2246822519);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/* Nothing on this device worth keeping: a first sign-in here simply loads
   the online copy. Rates and theme alone don't count; they're in the online
   copy too. */
function isBlankState(s) {
  if (!s || typeof s !== "object") return true;
  const some = (o) => !!o && typeof o === "object" && Object.keys(o).length > 0;
  const any = (a) => Array.isArray(a) && a.length > 0;
  return !s.onboarded && !some(s.entries) && !any(s.snapshots) && !any(s.templates)
    && !any(s.crewHistory) && !any(s.crew && s.crew.members) && !some(s.crew && s.crew.entries);
}

/* One line saying what a copy holds, so the person can tell two apart. */
function cloudSummary(s) {
  if (!s || typeof s !== "object") return "Nothing saved";
  const n = (v) => (Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0);
  const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const parts = [];
  const days = n(s.entries);
  if (days) parts.push(plural(days, "day of shifts", "days of shifts"));
  const saved = n(s.snapshots);
  if (saved) parts.push(plural(saved, "saved period", "saved periods"));
  const people = n(s.crew && s.crew.members);
  if (people) parts.push(plural(people, "person on the watch", "people on the watch"));
  return parts.length ? parts.join(" · ") : "No shifts or saved periods";
}

/* What to do once the online copy has been read.
   meta: this device's link (rev, hash). row: the online copy, or null.
   local: { hash, blank, same } for this device's data now; same() says
   whether it matches the online copy exactly (only asked when needed).
   "push"  save this device's data online
   "none"  already in step
   "pull"  load the online copy onto this device
   "adopt" both hold the same data: just note the online revision
   "ask"   both changed: the person chooses which to keep
   "gone"  the online copy was deleted (from another device) */
function syncPlan(meta, row, local) {
  const linked = meta.rev != null && meta.rev > 0;
  const changedHere = local.hash !== meta.hash;
  if (!row) {
    if (linked) return "gone";
    return local.blank ? "none" : "push";
  }
  if (linked && meta.rev === row.rev) return changedHere ? "push" : "none";
  if (!linked) {
    // First look at the online copy from this device (or this account).
    if (local.blank) return "pull";
    if (local.same()) return "adopt";
    return "ask";
  }
  // Another device saved since: take it, unless this one changed too.
  return changedHere ? "ask" : "pull";
}

/* A name for this device, saved with each online save so the other device
   can say where a change came from. */
function cloudDeviceName() {
  const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows computer";
  return "browser";
}

/* "just now", "5 min ago", "3 h ago", else the date. */
function cloudAgo(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(t);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" })
    + ", " + d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/* ----- Neon Auth ----- */
let cloudJwt = null; // { token, exp } for the Data API, kept in memory only

async function cloudReadJson(res) {
  const text = await res.text();
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

async function cloudAuth(path, opts = {}) {
  const method = opts.method || "POST";
  let res;
  try {
    res = await fetch(CLOUD_AUTH_URL + path, {
      method,
      credentials: "include",
      headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(opts.body || {}),
    });
  } catch {
    throw new CloudError("offline", CLOUD_OFFLINE);
  }
  const json = await cloudReadJson(res);
  if (!res.ok) {
    const code = (json && json.code) || (res.status === 429 ? "RATE_LIMITED" : "HTTP_" + res.status);
    const msg = CLOUD_AUTH_MESSAGES[code]
      || (res.status === 429 ? "Too many tries. Wait a minute and try again." : (json && json.message) || `Sign-in service error (${res.status}). Try again.`);
    throw new CloudError(code, msg, res.status);
  }
  return { json, res };
}

function cloudJwtExp(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const exp = JSON.parse(atob(part + "===".slice((part.length + 3) % 4))).exp;
    return Number.isFinite(exp) ? exp * 1000 : 0;
  } catch { return 0; }
}

function cloudUser(u) {
  return { id: String(u.id), email: String(u.email || ""), name: String(u.name || "") };
}

/* The signed-in person, or null; refreshes the Data API token on the way. */
async function cloudSession() {
  const { json, res } = await cloudAuth("/get-session", { method: "GET" });
  if (!json || !json.user || !json.user.id) { cloudJwt = null; return null; }
  const token = res.headers.get("set-auth-jwt");
  if (token) cloudJwt = { token, exp: cloudJwtExp(token) };
  return cloudUser(json.user);
}

async function cloudAfterSignIn() {
  cloudJwt = null;
  const user = await cloudSession();
  // The sign-in worked but the browser didn't keep its cookie.
  if (!user) throw new CloudError("blocked", CLOUD_BLOCKED);
  return user;
}

async function cloudSignIn(email, password) {
  await cloudAuth("/sign-in/email", { body: { email: email.trim(), password, rememberMe: true } });
  return cloudAfterSignIn();
}

async function cloudSignUp(email, password) {
  const e = email.trim();
  // Neon Auth asks for a name; the app doesn't need one.
  const name = e.split("@")[0].slice(0, 60) || "Night Shift user";
  await cloudAuth("/sign-up/email", { body: { name, email: e, password, rememberMe: true } });
  return cloudAfterSignIn();
}

/* Things to finish while still signed in, before any sign-out (turning
   shift reminders off). fn() is awaited; its errors are ignored. Returns a
   function that removes it. */
const cloudSignOutHooks = new Set();
function cloudBeforeSignOut(fn) {
  cloudSignOutHooks.add(fn);
  return () => cloudSignOutHooks.delete(fn);
}

async function cloudSignOut() {
  for (const fn of [...cloudSignOutHooks]) {
    try { await fn(); } catch {}
  }
  cloudJwt = null;
  try { await cloudAuth("/sign-out"); } catch {}
}

/* Forgot password: a 6-digit code by email, then a new password. */
async function cloudRequestReset(email) {
  await cloudAuth("/email-otp/request-password-reset", { body: { email: email.trim() } });
}
async function cloudResetPassword(email, otp, password) {
  await cloudAuth("/email-otp/reset-password", { body: { email: email.trim(), otp: otp.trim(), password } });
}

/* ----- Data API ----- */
async function cloudToken() {
  if (cloudJwt && cloudJwt.exp - 60000 > Date.now()) return cloudJwt.token;
  const user = await cloudSession();
  if (!user) throw new CloudError("signed-out", CLOUD_SIGNED_OUT);
  if (!cloudJwt) throw new CloudError("http", "The sign-in service didn't send a token. Try again.");
  return cloudJwt.token;
}

async function cloudData(path, opts = {}, retried) {
  const token = await cloudToken();
  const headers = { Authorization: "Bearer " + token };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.prefer) headers.Prefer = opts.prefer;
  let res;
  try {
    res = await fetch(CLOUD_DATA_URL + path, {
      method: opts.method || "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch {
    throw new CloudError("offline", CLOUD_OFFLINE);
  }
  // A token that expired in flight: fetch a fresh one once.
  if (res.status === 401 && !retried) { cloudJwt = null; return cloudData(path, opts, true); }
  const json = await cloudReadJson(res);
  if (!res.ok) {
    const code = res.status === 409 ? "conflict" : res.status === 401 ? "signed-out" : "http";
    const msg = code === "signed-out" ? CLOUD_SIGNED_OUT : `Couldn't reach your online copy (${(json && json.message) || res.status}).`;
    throw new CloudError(code, msg, res.status);
  }
  return json;
}

// Writes ask for these back, not the data itself: no need to download what
// was just uploaded.
const CLOUD_META_COLS = "rev,device,updated_at";

async function cloudGetRow() {
  const rows = await cloudData("/app_state?select=data," + CLOUD_META_COLS);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
/* The first save. null: there's already an online copy (another device). */
async function cloudInsertRow(data, device) {
  try {
    const rows = await cloudData("/app_state?select=" + CLOUD_META_COLS, { method: "POST", body: { data, device }, prefer: "return=representation" });
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch (e) {
    if (e.code === "conflict") return null;
    throw e;
  }
}
/* Save over revision rev. null: another device saved since (the database
   numbers each save, so a stale rev matches no row). */
async function cloudUpdateRow(data, device, rev) {
  const rows = await cloudData(`/app_state?rev=eq.${Number(rev)}&select=${CLOUD_META_COLS}`, { method: "PATCH", body: { data, device }, prefer: "return=representation" });
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
async function cloudDeleteRow(uid) {
  await cloudData("/app_state?user_id=eq." + encodeURIComponent(uid), { method: "DELETE" });
}

/* ----- shift reminders -----
   sub: { endpoint, p256dh, auth }, this phone's push subscription.
   reminders: [{ at, title, body }]. Replaces this phone's reminders still to
   come; resolves to how many are waiting. */
async function cloudSyncReminders(sub, reminders) {
  const n = await cloudData("/rpc/sync_shift_reminders", {
    method: "POST",
    body: { p_endpoint: sub.endpoint, p_p256dh: sub.p256dh, p_auth: sub.auth, p_reminders: reminders.map((r) => ({ at: r.at, title: r.title, body: r.body })) },
  });
  return Number(n) || 0;
}
/* Turn reminders off for one phone (its endpoint), or null: every phone of
   this account. */
async function cloudStopReminders(endpoint) {
  await cloudData("/rpc/stop_shift_reminders", { method: "POST", body: { p_endpoint: endpoint || null } });
}
const CLOUD_TEST_MESSAGES = {
  "not-found": "This phone's reminders aren't saved online yet. Try again in a moment.",
  "too-soon": "A test went out less than a minute ago. Wait a minute and try again.",
  gone: "This phone's notification link has ended. Turn reminders off and on again.",
  push: "The phone's notification service didn't take the test. Try again later.",
};
/* Ask the sender for a test notification to this phone. */
async function cloudTestReminder(endpoint, retried) {
  const token = await cloudToken();
  let res;
  try {
    res = await fetch(CLOUD_PUSH_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
  } catch {
    throw new CloudError("offline", CLOUD_OFFLINE);
  }
  if (res.status === 401 && !retried) { cloudJwt = null; return cloudTestReminder(endpoint, true); }
  const json = await cloudReadJson(res);
  if (!res.ok) {
    const code = res.status === 401 ? "signed-out" : (json && json.error) || "http";
    throw new CloudError(code, code === "signed-out" ? CLOUD_SIGNED_OUT : CLOUD_TEST_MESSAGES[code] || `Couldn't send a test (${res.status}). Try again.`, res.status);
  }
  return json;
}

const _cloudExports = {
  CLOUD_AUTH_URL, CLOUD_DATA_URL, CLOUD_PUSH_KEY, CLOUD_PUSH_URL, CLOUD_KEY, CLOUD_MIN_PASSWORD, CloudError,
  blankCloudMeta, loadCloudMeta, saveCloudMeta,
  stableJson, hashText, isBlankState, cloudSummary, syncPlan, cloudDeviceName, cloudAgo, cloudJwtExp,
  cloudSession, cloudSignIn, cloudSignUp, cloudSignOut, cloudBeforeSignOut, cloudRequestReset, cloudResetPassword,
  cloudGetRow, cloudInsertRow, cloudUpdateRow, cloudDeleteRow,
  cloudSyncReminders, cloudStopReminders, cloudTestReminder,
};
if (typeof window !== "undefined") Object.assign(window, _cloudExports);
if (typeof module !== "undefined" && module.exports) module.exports = _cloudExports;
