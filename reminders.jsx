/* reminders.jsx — Shift reminders: a notification an hour before each shift,
   even with the app closed. The card is in Settings → Backup.

   It needs Save online (the reminders wait in the online copy's database
   until the sender, a Neon Function, pushes them; see neon/reminders) and a
   browser with Web Push: Chrome and Firefox, and Safari on an iPhone from
   iOS 16.4, only once the app is on the Home Screen.

   The phone works out its own reminders (shiftReminders in helpers.jsx) for
   the next four weeks and saves them whenever the shifts or the rotation
   change, and when the app opens; nothing else about the shifts goes
   online for this. Turning reminders off, or signing out, takes them off
   the database and ends this phone's subscription. */
const { useState: useStateRm, useEffect: useEffectRm, useRef: useRefRm, useMemo: useMemoRm } = React;

const REMINDERS_KEY = "nsc:reminders";
// A burst of changes saves once, this long after the last.
const REMINDERS_DELAY = 3000;
// Saved again this often even with no change, so the list keeps reaching
// four weeks ahead.
const REMINDERS_REFRESH = 20 * 3600000;
const REMINDERS_DENIED = "Notifications are off for this app. Turn them on in your phone's Settings → Notifications, then try again.";
const REMINDERS_FAILED = "Couldn't set up notifications on this phone. Turn reminders off and on again.";

/* { on, sig, at }: whether this phone has reminders on, and a hash of the
   last list saved online (with this phone's address) and when. */
function loadReminderPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(REMINDERS_KEY) || "null");
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return { on: v.on === true, sig: typeof v.sig === "string" ? v.sig : null, at: Number.isFinite(v.at) ? v.at : 0 };
    }
  } catch {}
  return { on: false, sig: null, at: 0 };
}

/* "ok": this browser takes push notifications. "install": an iPhone or
   iPad browser, which gives them only to a Home Screen app. "none". */
function pushSupport() {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "none";
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "ok";
  const standalone = navigator.standalone === true || !!(window.matchMedia && window.matchMedia("(display-mode: standalone)").matches);
  return IOS_TOUCH && !standalone ? "install" : "none";
}

function pushKeyBytes(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function sameBytes(a, b) {
  const x = new Uint8Array(a), y = new Uint8Array(b);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/* This phone's push subscription, or null. create: make one when there's
   none (notification permission must be granted already). One made for
   another key (an earlier sender) is ended and replaced. */
async function pushSubscription(create) {
  let timer = 0;
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, no) => {
      timer = setTimeout(() => no(new CloudError("no-worker", "The app's offline helper isn't running yet. Close the app, open it again and try again.")), 10000);
    }),
  ]).finally(() => clearTimeout(timer));
  const key = pushKeyBytes(CLOUD_PUSH_KEY);
  let sub = await reg.pushManager.getSubscription();
  const had = sub && sub.options && sub.options.applicationServerKey;
  if (had && !sameBytes(had, key)) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  if (!sub && create) {
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch (e) {
      throw new CloudError("subscribe", e && e.name === "NotAllowedError" ? REMINDERS_DENIED : REMINDERS_FAILED);
    }
  }
  return sub;
}

function subKeys(sub) {
  const j = sub.toJSON();
  return { endpoint: j.endpoint, p256dh: j.keys && j.keys.p256dh, auth: j.keys && j.keys.auth };
}
const remindersSig = (endpoint, list) => hashText(endpoint + "\n" + stableJson(list.map((r) => [r.at, r.title, r.body])));
const remindersMessage = (e) => (e instanceof CloudError ? e.message : REMINDERS_FAILED);

/* Shift reminders for this phone. entries and rotations: the app's.
   cloud: useCloudSync's. */
function useShiftReminders(entries, rotations, cloud) {
  const support = useMemoRm(pushSupport, []);
  const [prefs, setPrefsS] = useStateRm(loadReminderPrefs);
  const prefsRef = useRefRm(prefs);
  const setPrefs = (p) => {
    const next = { ...prefsRef.current, ...p };
    prefsRef.current = next;
    try { localStorage.setItem(REMINDERS_KEY, JSON.stringify(next)); } catch {}
    setPrefsS(next);
  };
  const [busy, setBusyS] = useStateRm(false);
  const busyRef = useRefRm(false);
  const setBusy = (b) => { busyRef.current = b; setBusyS(b); };
  const [testing, setTesting] = useStateRm(false);
  const [error, setError] = useStateRm("");
  const signedIn = !!cloud.meta.user && cloud.status !== "signed-out";

  // Coming back to the app works the list out again: the day may have
  // changed, and with it which reminders are still to come.
  const [wake, setWake] = useStateRm(0);
  useEffectRm(() => {
    const onVis = () => { if (document.visibilityState === "visible") setWake((w) => w + 1); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  const list = useMemoRm(() => shiftReminders(entries, rotations), [entries, rotations, wake]);
  const listRef = useRefRm(list);
  listRef.current = list;

  const save = async (sub) => {
    const keys = subKeys(sub);
    const items = listRef.current;
    await cloudSyncReminders(keys, items);
    setPrefs({ on: true, sig: remindersSig(keys.endpoint, items), at: Date.now() });
  };

  // Keep the online list in step: a moment after a change, on opening the
  // app, and once a day or so. Offline or signed out, it waits for the next
  // time.
  useEffectRm(() => {
    if (!prefs.on || !signedIn || support !== "ok") return;
    let cancelled = false;
    const t = setTimeout(async () => {
      if (cancelled || busyRef.current) return;
      try {
        const sub = await pushSubscription(Notification.permission === "granted");
        if (cancelled || busyRef.current) return;
        if (!sub) {
          // Notifications were turned off for the app in the phone's settings.
          setPrefs({ on: false, sig: null, at: 0 });
          setError(REMINDERS_DENIED);
          return;
        }
        const p = prefsRef.current;
        if (remindersSig(subKeys(sub).endpoint, listRef.current) === p.sig && Date.now() - p.at < REMINDERS_REFRESH) return;
        await save(sub);
        setError("");
      } catch (e) {
        if (e && (e.code === "offline" || e.code === "signed-out")) return;
        setError(remindersMessage(e));
      }
    }, REMINDERS_DELAY);
    return () => { cancelled = true; clearTimeout(t); };
  }, [prefs.on, signedIn, support, list]);

  // Off: off the database first (while still signed in), then end the
  // subscription, so a push already on its way has nowhere to land.
  const stop = async () => {
    let sub = null;
    try { sub = await pushSubscription(false); } catch {}
    try { if (sub) await cloudStopReminders(subKeys(sub).endpoint); } catch {}
    try { if (sub) await sub.unsubscribe(); } catch {}
    setPrefs({ on: false, sig: null, at: 0 });
  };
  useEffectRm(() => cloudBeforeSignOut(async () => { if (prefsRef.current.on) await stop(); }), []);

  const enable = async () => {
    if (busyRef.current || support !== "ok" || !signedIn) return;
    setError("");
    // On an iPhone the permission question must come straight from the
    // tap, so it's asked before anything else is waited on.
    let perm = Notification.permission;
    if (perm === "default") {
      try { perm = await Notification.requestPermission(); } catch { perm = Notification.permission; }
    }
    if (perm !== "granted") {
      setError(perm === "denied" ? REMINDERS_DENIED : "Notifications weren't allowed, so reminders are still off.");
      return;
    }
    setBusy(true);
    try {
      await save(await pushSubscription(true));
      tick(12);
      showToast(listRef.current.length ? "Shift reminders are on" : "Shift reminders are on. Add your rotation or shifts to get them.");
    } catch (e) {
      setError(remindersMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (busyRef.current) return;
    setBusy(true);
    setError("");
    try {
      await stop();
      tick(8);
      showToast("Shift reminders are off");
    } finally {
      setBusy(false);
    }
  };

  // A test notification from the sender, the whole way round.
  const test = async () => {
    if (testing || busyRef.current) return;
    setTesting(true);
    setError("");
    try {
      const sub = await pushSubscription(Notification.permission === "granted");
      if (!sub) throw new CloudError("denied", REMINDERS_DENIED);
      try {
        await cloudTestReminder(subKeys(sub).endpoint);
      } catch (e) {
        if (e.code !== "not-found") throw e;
        // Not saved online yet: save, then ask again.
        await save(sub);
        await cloudTestReminder(subKeys(sub).endpoint);
      }
      showToast("Test sent. It should arrive in a few seconds.");
    } catch (e) {
      setError(remindersMessage(e));
    } finally {
      setTesting(false);
    }
  };

  return { support, on: prefs.on, busy, testing, error, list, signedIn, enable, disable, test };
}

/* A bell (SF Symbols' bell, drawn to match the other icons). */
function BellGlyph({ size = 22 }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z" />
      <path d="M10 20.5a2 2 0 0 0 4 0" />
    </svg>
  );
}

/* An iOS-style on/off switch. */
function ReminderSwitch({ on, busy, disabled, onChange, label }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} aria-busy={busy || undefined} disabled={disabled} onClick={onChange} style={{
      position: "relative", width: 51, height: 31, flexShrink: 0, padding: 0, border: "none", borderRadius: 999,
      background: on ? "var(--ok)" : "color-mix(in oklab, var(--ink) 18%, transparent)",
      opacity: disabled ? 0.45 : busy ? 0.7 : 1, cursor: disabled ? "default" : "pointer",
      transition: "background 0.25s, opacity 0.2s",
    }}>
      <span aria-hidden style={{
        position: "absolute", top: 2, left: 2, width: 27, height: 27, borderRadius: 999, background: "#fff",
        boxShadow: "0 2px 5px rgb(0 0 0 / 0.22)", transform: on ? "translateX(20px)" : "none",
        transition: "transform 0.3s var(--ease-snappy, ease)",
      }} />
    </button>
  );
}

/* "3PM shift, Mon 21 Dec · reminder at 2PM" */
function nextReminderText(r) {
  const name = r.shift === "sd" ? "Straight Day" : `${SHIFT_LABEL[r.shift]} shift`;
  const day = r.day === ymd(new Date()) ? "today" : r.day === ymd(addDays(new Date(), 1)) ? "tomorrow"
    : fmtDate(fromYmd(r.day), { weekday: "short", day: "numeric", month: "short" }, "en-GB");
  return `${name}, ${day} · reminder at ${clockLabel(SHIFT_START[r.shift] - REMIND_BEFORE_MIN)}`;
}

/* Settings → Backup, under Save online. */
function RemindersCard({ reminders: r, onCloud }) {
  const ready = r.support === "ok" && r.signedIn;
  let detail;
  if (r.support === "install") detail = "On iPhone, add the app to your Home Screen first (Share → Add to Home Screen), then turn this on from there.";
  else if (r.support === "none") detail = "This browser can't show notifications.";
  else if (!r.signedIn) detail = r.on ? "Sign in again to keep your reminders up to date." : "A notification an hour before each shift. Sign in to Save online first.";
  else if (r.on) detail = r.list.length ? `Next: ${nextReminderText(r.list[0])}` : "On. No shifts in the next four weeks.";
  else detail = "A notification an hour before each shift, from your rotation and the shifts you log.";
  return (
    <div style={{
      padding: "12px 14px", marginBottom: 14, borderRadius: 12,
      background: "var(--bg-2)", border: "1px solid var(--line)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ color: r.on ? "var(--ok)" : "var(--ink-dim)", display: "inline-flex", flexShrink: 0, transition: "color 0.25s" }}><BellGlyph /></span>
        <span style={{ minWidth: 0, flex: 1 }}>
          <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>Shift reminders</span>
          <span style={{ display: "block", fontSize: 12.5, color: "var(--ink-faint)", marginTop: 2 }}>{detail}</span>
        </span>
        <ReminderSwitch label="Shift reminders" on={r.on} busy={r.busy}
          disabled={!ready && !r.on} onChange={() => (r.on ? r.disable() : r.enable())} />
      </div>
      {((r.on && ready) || (!r.signedIn && r.support === "ok")) && (
        <div style={{ marginTop: 10, paddingLeft: 34, display: "flex", gap: 16, flexWrap: "wrap" }}>
          {r.on && ready && (
            <button onClick={r.test} disabled={r.testing} style={{ ...linkBtn(13), opacity: r.testing ? 0.6 : 1 }}>
              {r.testing ? "Sending a test…" : "Send a test notification"}
            </button>
          )}
          {!r.signedIn && onCloud && <button onClick={onCloud} style={linkBtn(13)}>Sign in</button>}
        </div>
      )}
      {r.error && <div role="alert" style={{ marginTop: 10, paddingLeft: 34, fontSize: 12.5, lineHeight: 1.5, color: "var(--warn)" }}>{r.error}</div>}
    </div>
  );
}

Object.assign(window, { useShiftReminders, RemindersCard, BellGlyph });
