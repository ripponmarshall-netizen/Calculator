/* account.jsx — the optional sign-in (Save online): keeping this device and
   the online copy in step, the header button, the card in Settings → Backup,
   the sign-in sheet, and the "which copy to keep" choice. The Neon calls and
   the sync rules are in cloud.jsx. */
const { useState: useStateA, useEffect: useEffectA, useRef: useRefA } = React;

// Saves wait this long after the last change, so a burst of taps is one save.
const CLOUD_PUSH_DELAY = 2000;
// While one of these is showing, nothing saves until the person acts.
const CLOUD_HELD = ["conflict", "signed-out"];

/* Keeps the app's data and the online copy in step while someone is signed in.
   state: everything a Backup file holds (not the period on screen).
   apply(data): load a copy into the app, as Restore does.
   Changes save a couple of seconds after the last one, and again as the app
   goes to the background. Opening the app (or coming back to it, or getting a
   connection back) reads the online copy: a newer save from another device
   loads straight in when this one hasn't changed since, and the person
   chooses when both have. */
function useCloudSync(state, apply) {
  const [meta, setMetaS] = useStateA(loadCloudMeta);
  const metaRef = useRefA(meta);
  const setMeta = (m) => { metaRef.current = m; saveCloudMeta(m); setMetaS(m); };
  const patchMeta = (p) => setMeta({ ...metaRef.current, ...p });

  // off | checking | syncing | synced | pending | offline | error
  // | conflict | signed-out
  const [status, setStatusS] = useStateA(meta.user ? "checking" : "off");
  const statusRef = useRefA(status);
  const setStatus = (s) => { statusRef.current = s; setStatusS(s); };
  const [error, setError] = useStateA("");
  // { row: the online copy, local: this device's data, first: never in step before }
  const [conflict, setConflictS] = useStateA(null);
  const conflictRef = useRefA(null);
  const setConflict = (c) => { conflictRef.current = c; setConflictS(c); };
  const [askOpen, setAskOpen] = useStateA(false);

  const stateRef = useRefA(state);
  stateRef.current = state;
  const applyRef = useRefA(apply);
  applyRef.current = apply;
  const adoptRef = useRefA(null);
  const [appliedTick, setAppliedTick] = useStateA(0);
  const queue = useRefA(Promise.resolve());
  const timer = useRefA(0);
  const lastLook = useRefA(0);
  const device = useRefA(null);
  if (!device.current) device.current = cloudDeviceName();
  const now = () => new Date().toISOString();

  const localNow = () => {
    const s = stateRef.current;
    const json = stableJson(s);
    return { state: s, json, hash: hashText(json), blank: isBlankState(s) };
  };

  const fail = (e) => {
    const code = e && e.code;
    if (code === "offline") setStatus("offline");
    else if (code === "signed-out") setStatus("signed-out");
    else { setError((e && e.message) || "Something went wrong."); setStatus("error"); }
  };
  /* One thing at a time: a save never overlaps a read. rethrow: the caller
     (a button) hears about a failure too. */
  const run = (fn, rethrow) => {
    const p = queue.current.then(fn);
    queue.current = p.catch(fail);
    return rethrow ? p : queue.current;
  };

  /* Load a copy into the app. Resolves once it's on screen and noted as in
     step (the effect below), so nothing queued behind it saves the old data. */
  const loadRemote = (row) => new Promise((resolve) => {
    adoptRef.current = { rev: row.rev, at: row.updated_at || now(), resolve };
    applyRef.current(row.data);
    setAppliedTick((t) => t + 1);
  });

  const save = async (base, local, again) => {
    setStatus("syncing");
    const saved = base > 0
      ? await cloudUpdateRow(local.state, device.current, base)
      : await cloudInsertRow(local.state, device.current);
    if (!saved) {
      // Another device saved first: read it and decide again (once).
      if (again) throw new CloudError("busy", "Your online copy keeps changing. Try again in a moment.");
      return settle(await cloudGetRow(), local, true);
    }
    patchMeta({ rev: saved.rev, hash: local.hash, at: saved.updated_at || now() });
    if (stateRef.current === local.state) setStatus("synced");
    else { setStatus("pending"); schedule(); }
  };

  const settle = async (row, local, again) => {
    const m = metaRef.current;
    const plan = syncPlan(m, row, { hash: local.hash, blank: local.blank, same: () => !!row && stableJson(row.data) === local.json });
    if (plan === "none" || plan === "adopt") {
      patchMeta({ rev: row ? row.rev : 0, hash: local.hash, at: row ? now() : m.at });
      setError("");
      setStatus("synced");
    } else if (plan === "pull") {
      const before = m.rev;
      await loadRemote(row);
      showToast(before > 0 ? `Updated with changes from your ${row.device || "other device"}` : "Your saved data is loaded");
    } else if (plan === "ask") {
      setConflict({ row, local: local.state, first: !(m.rev > 0) });
      setAskOpen(true);
      setStatus("conflict");
    } else if (plan === "gone") {
      await cloudSignOut();
      setMeta({ ...blankCloudMeta(), email: m.email });
      setStatus("off");
      showToast("Your online copy was deleted on another device, so this one signed out. Your data here is kept.");
    } else {
      await save(row ? row.rev : 0, local, again);
    }
  };

  const look = (rethrow) => run(async () => {
    if (!metaRef.current.user || statusRef.current === "conflict") return;
    if (statusRef.current !== "synced") setStatus("checking");
    const row = await cloudGetRow();
    lastLook.current = Date.now();
    await settle(row, localNow());
  }, rethrow);

  const push = () => run(async () => {
    const m = metaRef.current;
    if (!m.user || CLOUD_HELD.includes(statusRef.current)) return;
    // Not compared with the online copy yet: read it first.
    if (m.rev == null) {
      const row = await cloudGetRow();
      lastLook.current = Date.now();
      await settle(row, localNow());
      return;
    }
    const local = localNow();
    if (local.hash === m.hash) { setStatus("synced"); return; }
    await save(m.rev, local);
  });

  const schedule = (ms = CLOUD_PUSH_DELAY) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = 0; push(); }, ms);
  };

  // Each change: note it, and save shortly. A copy just loaded is noted as
  // in step instead (its own render lands here).
  const first = useRefA(true);
  useEffectA(() => {
    const adopt = adoptRef.current;
    if (adopt) {
      adoptRef.current = null;
      patchMeta({ rev: adopt.rev, hash: localNow().hash, at: adopt.at });
      setError("");
      setStatus("synced");
      adopt.resolve();
      return;
    }
    if (first.current) { first.current = false; return; }
    if (!metaRef.current.user || CLOUD_HELD.includes(statusRef.current)) return;
    if (statusRef.current === "synced") setStatus("pending");
    schedule();
  }, [state, appliedTick]);

  useEffectA(() => {
    if (metaRef.current.user) look();
    const onVisible = () => {
      if (!metaRef.current.user) return;
      if (document.visibilityState === "hidden") {
        // Going to the background (a phone may close the app there): save now.
        if (timer.current) { clearTimeout(timer.current); timer.current = 0; push(); }
      } else if (Date.now() - lastLook.current > 20000) {
        look();
      }
    };
    const onOnline = () => { if (metaRef.current.user) look(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      clearTimeout(timer.current);
    };
  }, []);

  /* Sign in (kind "in") or create an account ("up"). Signing back in to the
     account last used here carries on from where it left off; another
     account starts afresh. Resolves once the online copy has been read. */
  const signIn = async (kind, email, password) => {
    const user = kind === "up" ? await cloudSignUp(email, password) : await cloudSignIn(email, password);
    const m = metaRef.current;
    setMeta({ ...(m.uid === user.id ? m : blankCloudMeta()), user, uid: user.id, email: user.email });
    setError("");
    setConflict(null);
    setStatus("checking");
    await look();
    return user;
  };

  const signOut = async () => {
    // Save anything waiting first, so the online copy is up to date.
    if (timer.current || statusRef.current === "pending") {
      clearTimeout(timer.current);
      timer.current = 0;
      await push();
    }
    await run(async () => {
      await cloudSignOut();
      // Keep the link (rev, hash), so signing back in carries on.
      patchMeta({ user: null });
      setConflict(null);
      setAskOpen(false);
      setError("");
      setStatus("off");
    }, true);
  };

  const syncNow = () => {
    if (statusRef.current !== "conflict") setStatus("checking");
    return look(true);
  };

  /* The two answers to a conflict. Neither closes the dialog: it closes
     itself first, so it can animate out. */
  const keepLocal = () => run(async () => {
    const c = conflictRef.current;
    if (!c) return;
    setConflict(null);
    await save(c.row.rev, localNow());
  }, true);
  const takeOnline = () => run(async () => {
    const c = conflictRef.current;
    if (!c) return;
    setConflict(null);
    await loadRemote(c.row);
    showToast("Your online copy is loaded");
  }, true);

  const deleteOnline = () => run(async () => {
    const m = metaRef.current;
    clearTimeout(timer.current);
    timer.current = 0;
    if (m.uid) await cloudDeleteRow(m.uid);
    // Shift reminders on every phone of this account go too.
    try { await cloudStopReminders(null); } catch {}
    await cloudSignOut();
    setMeta({ ...blankCloudMeta(), email: m.email });
    setConflict(null);
    setAskOpen(false);
    setError("");
    setStatus("off");
  }, true);

  return {
    meta, status, error, conflict, askOpen, setAskOpen, device: device.current,
    signIn, signOut, syncNow, keepLocal, takeOnline, deleteOnline,
    requestReset: cloudRequestReset, resetPassword: cloudResetPassword,
  };
}

/* One line on where things stand, and how loudly to say it. */
function cloudStatusLine(cloud) {
  const at = cloud.meta.at ? cloudAgo(cloud.meta.at) : "";
  switch (cloud.status) {
    case "checking": return { text: "Checking your online copy…", tone: "busy" };
    case "syncing": return { text: "Saving online…", tone: "busy" };
    case "pending": return { text: "Saving changes soon…", tone: "busy" };
    case "synced": return { text: at ? `Saved online · ${at}` : "Saved online", tone: "ok" };
    case "offline": return { text: "Offline. Changes save online when you're connected.", tone: "faint" };
    case "conflict": return { text: "This phone and your online copy both changed. Choose which to keep.", tone: "warn" };
    case "signed-out": return { text: "Your sign-in has ended. Sign in again to keep saving online.", tone: "warn" };
    case "error": return { text: cloud.error || "Couldn't save online. Try Sync now.", tone: "warn" };
    default: return { text: "Not signed in", tone: "faint" };
  }
}

const CLOUD_TONE = { ok: "var(--ok)", busy: "var(--accent)", warn: "var(--warn)", faint: "var(--ink-faint)" };

/* A cloud (SF Symbols' cloud, drawn to match the other icons). */
function CloudGlyph({ size = 18 }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7.5 18.5h9.25a4.25 4.25 0 0 0 .45-8.48A5.75 5.75 0 0 0 6.13 9.6 4.5 4.5 0 0 0 7.5 18.5z" />
    </svg>
  );
}

/* Header button while signed in: the cloud, with a dot for anything that
   isn't plainly saved. Opens the sheet (or the choice, during a conflict). */
function CloudButton({ cloud, onOpen }) {
  if (!cloud.meta.user) return null;
  const { text, tone } = cloudStatusLine(cloud);
  return (
    <button onClick={onOpen} title={text} aria-label={`Save online: ${text}`} style={{ ...iconBtn(), position: "relative" }}>
      <CloudGlyph />
      {tone !== "ok" && (
        <span aria-hidden className={tone === "busy" ? "nsc-cloud-busy" : undefined} style={{
          position: "absolute", top: 9, right: 9, width: 8, height: 8, borderRadius: 999,
          background: CLOUD_TONE[tone], boxShadow: "0 0 0 2px var(--bg-1)",
        }} />
      )}
    </button>
  );
}

/* Settings → Backup: the way in, and where things stand. */
function CloudCard({ cloud, onOpen }) {
  const user = cloud.meta.user;
  const { text, tone } = cloudStatusLine(cloud);
  return (
    <button onClick={onOpen} style={{
      display: "flex", alignItems: "center", gap: 12, width: "100%", textAlign: "left", padding: "12px 14px", marginBottom: 14,
      background: "color-mix(in oklab, var(--accent) 8%, var(--bg-2))", border: "1px solid color-mix(in oklab, var(--accent) 30%, var(--line))", borderRadius: 12,
      color: "var(--ink)", cursor: "pointer", fontFamily: "inherit",
    }}>
      <span style={{ color: "var(--accent)", display: "inline-flex", flexShrink: 0 }}><CloudGlyph size={22} /></span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{user ? "Saved online" : "Save online"}</span>
        <span style={{ display: "block", fontSize: 12.5, color: "var(--ink-faint)", marginTop: 2, overflowWrap: "anywhere" }}>
          {user ? <>{user.email} · <span style={{ color: tone === "warn" ? CLOUD_TONE.warn : undefined }}>{text}</span></>
            : "Optional. Sign in to keep a copy of your data online and on your other phones."}
        </span>
      </span>
      <ChevronIcon />
    </button>
  );
}

function CloudInput({ label, hint, ...props }) {
  return (
    <label style={{ display: "block", marginBottom: 12 }}>
      <div className="label" style={{ marginBottom: 6 }}>{label}</div>
      <input {...props} spellCheck={false}
        style={{ width: "100%", background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 10, padding: "11px 12px", color: "var(--ink)", fontSize: 16, fontFamily: "inherit" }} />
      {hint && <div style={{ fontSize: 12, color: "var(--ink-faint)", marginTop: 5 }}>{hint}</div>}
    </label>
  );
}

function CloudNote({ tone = "faint", children }) {
  const c = CLOUD_TONE[tone] || CLOUD_TONE.faint;
  return (
    <div role={tone === "warn" ? "alert" : undefined} style={{
      marginBottom: 12, padding: "10px 12px", borderRadius: 10, fontSize: 13, lineHeight: 1.5,
      color: tone === "faint" ? "var(--ink-dim)" : "var(--ink)",
      background: `color-mix(in oklab, ${c} 10%, transparent)`, border: `1px solid color-mix(in oklab, ${c} 35%, transparent)`,
    }}>{children}</div>
  );
}

/* The sheet: create an account, sign in, reset a password, or (signed in)
   see where things stand, sync, sign out or delete the online copy. */
function CloudModal({ cloud, onClose }) {
  const dismiss = useModalDismiss(onClose);
  const signedIn = !!cloud.meta.user && cloud.status !== "signed-out";
  const [view, setView] = useStateA(signedIn ? "account" : cloud.meta.uid || cloud.status === "signed-out" ? "in" : "up");
  const [email, setEmail] = useStateA(cloud.meta.email || "");
  const [password, setPassword] = useStateA("");
  const [code, setCode] = useStateA("");
  const [codeSent, setCodeSent] = useStateA(false);
  const [busy, setBusy] = useStateA(false);
  const [note, setNote] = useStateA(null); // { text, tone }
  const switchTo = (v) => { setView(v); setNote(null); setPassword(""); setCode(""); setCodeSent(false); };

  const attempt = async (fn) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try { await fn(); } catch (e) { setNote({ text: (e && e.message) || "Something went wrong. Try again.", tone: "warn" }); }
    setBusy(false);
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const need = (ok, text) => { if (!ok) throw new CloudError("form", text); };

  const submit = (e) => {
    e.preventDefault();
    attempt(async () => {
      need(emailOk, "Type your email address.");
      if (view === "reset") {
        if (!codeSent) {
          await cloud.requestReset(email);
          setCodeSent(true);
          setNote({ text: `If there's an account for ${email.trim()}, a 6-digit code is on its way. It can take a minute; check your spam folder too.`, tone: "ok" });
          return;
        }
        need(/^\d{6}$/.test(code.trim()), "Type the 6-digit code from the email.");
        need(password.length >= CLOUD_MIN_PASSWORD, `Use at least ${CLOUD_MIN_PASSWORD} characters.`);
        await cloud.resetPassword(email, code, password);
        await cloud.signIn("in", email, password);
      } else {
        need(view === "in" ? password.length > 0 : password.length >= CLOUD_MIN_PASSWORD,
          view === "in" ? "Type your password." : `Use at least ${CLOUD_MIN_PASSWORD} characters.`);
        await cloud.signIn(view, email, password);
      }
      switchTo("account");
    });
  };

  const signOut = async () => {
    const ok = await askConfirm({
      title: "Sign out?",
      body: "Your data stays on this phone. Sign in again any time to carry on saving online.",
      confirmLabel: "Sign out",
    });
    if (ok) attempt(async () => { await cloud.signOut(); dismiss.close(); showToast("Signed out. Your data is still on this phone."); });
  };
  const remove = async () => {
    const ok = await askConfirm({
      title: "Delete your online copy?",
      body: "This deletes the copy of your data saved online and signs you out. What's on this phone stays. Other phones signed in to this account sign out the next time they open.",
      confirmLabel: "Delete online copy", danger: true,
    });
    if (ok) attempt(async () => { await cloud.deleteOnline(); dismiss.close(); showToast("Online copy deleted. Your data is still on this phone."); });
  };

  const status = cloudStatusLine(cloud);
  const title = view === "account" ? "Saved online" : view === "up" ? "Save your data online" : view === "in" ? "Sign in" : "Reset your password";
  const wide = { ...primaryBtn(), width: "100%", padding: "12px 16px", fontSize: 15, opacity: busy ? 0.6 : 1 };
  const link = { ...linkBtn(13), padding: "8px 4px" };

  return (
    <ModalFrame dismiss={dismiss} top maxWidth={440} label={title}>
      <ModalHead title={title} onClose={dismiss.close} />

      {view === "account" && (
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }}>{cloud.meta.user?.email}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, fontSize: 13, color: "var(--ink-dim)" }}>
            <span aria-hidden className={status.tone === "busy" ? "nsc-cloud-busy" : undefined} style={{ width: 8, height: 8, borderRadius: 999, background: CLOUD_TONE[status.tone], flexShrink: 0 }} />
            <span>{status.text}</span>
          </div>
          {cloud.status === "conflict" && (
            <button onClick={() => { cloud.setAskOpen(true); }} style={{ ...wide, marginTop: 14 }}>Choose which copy to keep</button>
          )}
          {note && <div style={{ marginTop: 12 }}><CloudNote tone={note.tone}>{note.text}</CloudNote></div>}
          <p style={{ fontSize: 13, lineHeight: 1.55, color: "var(--ink-dim)", margin: "14px 0 0" }}>
            Everything in the app (shifts, pay, rates, History and your watch) saves online a moment after you change it.
            Sign in with this email on another phone to have it there too.
          </p>
          <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
            <button onClick={() => attempt(cloud.syncNow)} disabled={busy || cloud.status === "conflict"} style={{ ...ghostBtn(), flex: 1, opacity: cloud.status === "conflict" ? 0.5 : 1 }}>Sync now</button>
            <button onClick={signOut} disabled={busy} style={{ ...ghostBtn(), flex: 1 }}>Sign out</button>
          </div>
          <div style={{ borderTop: "1px solid var(--line-soft)", marginTop: 18, paddingTop: 10, textAlign: "center" }}>
            <button onClick={remove} disabled={busy} style={{ ...link, color: "var(--holiday)" }}>Delete online copy</button>
          </div>
        </div>
      )}

      {view !== "account" && (
        <form onSubmit={submit} noValidate>
          {view === "up" && (
            <p style={{ fontSize: 13.5, lineHeight: 1.55, color: "var(--ink-dim)", margin: "0 0 14px" }}>
              Optional. With an account, everything in the app saves online as you go, so it's safe if you lose or change your phone,
              and the same on every phone you sign in on.
            </p>
          )}
          {cloud.status === "signed-out" && view === "in" && <CloudNote tone="warn">Your sign-in has ended. Sign in again to keep saving online. Nothing on this phone is lost.</CloudNote>}
          {note && <CloudNote tone={note.tone}>{note.text}</CloudNote>}

          <CloudInput label="Email" type="email" inputMode="email" autoComplete="email" autoCapitalize="none"
            value={email} onChange={(e) => setEmail(e.target.value)} disabled={view === "reset" && codeSent} maxLength={254} />
          {view === "reset" && codeSent && (
            <CloudInput label="Code from the email" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))} />
          )}
          {(view !== "reset" || codeSent) && (
            <CloudInput label={view === "reset" ? "New password" : "Password"} type="password"
              autoComplete={view === "in" ? "current-password" : "new-password"} maxLength={128}
              hint={view === "in" ? null : `At least ${CLOUD_MIN_PASSWORD} characters.`}
              value={password} onChange={(e) => setPassword(e.target.value)} />
          )}

          <button type="submit" disabled={busy} style={{ ...wide, marginTop: 4 }}>
            {busy ? "One moment…"
              : view === "up" ? "Create account"
              : view === "in" ? "Sign in"
              : codeSent ? "Set new password" : "Email me a code"}
          </button>

          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            {view === "up" && <button type="button" onClick={() => switchTo("in")} style={link}>I have an account</button>}
            {view !== "up" && <button type="button" onClick={() => switchTo("up")} style={link}>Create an account</button>}
            {view === "in" && <button type="button" onClick={() => switchTo("reset")} style={link}>Forgot password?</button>}
            {view === "reset" && <button type="button" onClick={() => switchTo("in")} style={link}>Back to sign in</button>}
          </div>

          <p style={{ fontSize: 12, lineHeight: 1.5, color: "var(--ink-faint)", margin: "16px 0 0" }}>
            Your copy holds what the app holds: your shifts, pay, rates, History and the names and employee numbers on your watch.
            In the app, only your account can open it. It's stored with Neon (a database service) in the United States, in a database
            run by the app's maker, L/Cpl. R. Marshall. Sign out or delete the online copy here at any time; the app works the same without an account.
          </p>
        </form>
      )}
    </ModalFrame>
  );
}

/* Both this device and the online copy changed (or, on a first sign-in, both
   already hold data): the person picks the one to keep, and the other is
   replaced. Closing it decides later; saving waits until then. */
function CloudConflictModal({ cloud, onExport }) {
  const dismiss = useModalDismiss(() => cloud.setAskOpen(false));
  // Frozen at open, so the dialog can animate out after the choice clears it.
  const [c] = useStateA(cloud.conflict);
  const [pick, setPick] = useStateA(null);
  const [busy, setBusy] = useStateA(false);
  if (!c) return null;
  const go = async () => {
    if (!pick || busy) return;
    setBusy(true);
    dismiss.close();
    try { await (pick === "here" ? cloud.keepLocal() : cloud.takeOnline()); }
    catch (e) { showToast((e && e.message) || "Couldn't do that. Try again."); }
  };
  const where = c.row.device ? `on your ${c.row.device}` : "on another device";
  return (
    <ModalFrame dismiss={dismiss} zIndex={80} maxWidth={440} role="alertdialog" label="Which copy should the app keep?">
      <div style={{ fontSize: 17, fontWeight: 600 }}>{c.first ? "You have data here and online" : "Changed here and online"}</div>
      <div style={{ fontSize: 13.5, color: "var(--ink-dim)", lineHeight: 1.5, marginTop: 6 }}>
        {c.first
          ? "This phone and your online copy hold different data. Choose the one to keep: the other is replaced."
          : "This phone and your online copy were both changed since they last matched. Choose the one to keep: the other is replaced."}
      </div>
      <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
        <ChoiceCard active={pick === "here"} onClick={() => setPick("here")} title="This phone"
          detail={<>{cloudSummary(c.local)}<br />Replaces the online copy.</>} />
        <ChoiceCard active={pick === "online"} onClick={() => setPick("online")} title="Online copy"
          detail={<>Saved {cloudAgo(c.row.updated_at)} {where} · {cloudSummary(c.row.data)}<br />Replaces what's on this phone.</>} />
      </div>
      <button onClick={onExport} style={{ ...linkBtn(13), display: "block", margin: "12px auto 0", padding: "6px 4px" }}>Save a backup of this phone first</button>
      <div style={{ display: "flex", gap: 8, marginTop: 14, justifyContent: "flex-end" }}>
        <button onClick={dismiss.close} style={ghostBtn()}>Decide later</button>
        <button onClick={go} disabled={!pick || busy} style={{ ...primaryBtn(), opacity: pick ? 1 : 0.45 }}>
          {pick === "online" ? "Use online copy" : pick === "here" ? "Keep this phone's" : "Choose one"}
        </button>
      </div>
    </ModalFrame>
  );
}

Object.assign(window, { useCloudSync, cloudStatusLine, CloudButton, CloudCard, CloudModal, CloudConflictModal, CloudGlyph });
