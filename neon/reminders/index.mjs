/* reminders — the Night Shift Calculator's shift-reminder sender, a Neon
   Function on the production branch (see README, "Shift reminders").

   Phones that turned reminders on keep their next two weeks of reminders in
   public.shift_reminders (neon/shift_reminders.sql), each an hour before a
   shift starts. Shifts start at fixed times (7AM, 8:30AM, 3PM and 10PM in
   Jamaica, which keeps one time all year), so reminders fall at 6:00,
   7:30, 14:00 and 21:00 Jamaica time: 11:00, 12:30, 19:00 and 02:00 UTC.
   Two scheduled Function Triggers call this function at exactly those
   minutes ("0 2,11,19 * * *" and "30 12 * * *"), so the database wakes
   four times a day instead of every minute. Each run claims what's due and
   sends it as a Web Push notification.

   It also sends one test notification when the app asks (Settings →
   Backup → Shift reminders → Send a test): a POST from the app's own page
   with the person's Neon Auth token, for a phone of theirs, at most one a
   minute. The text is fixed here, so nobody can send anything else.

   No dependencies, so the whole function is this file: Web Push
   encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292) use node:crypto,
   and Postgres is reached over Neon's HTTP query endpoint (the one
   @neondatabase/serverless uses) with the injected DATABASE_URL.

   Environment: VAPID_PRIVATE_KEY, a secret (the base64url P-256 private
   key whose public half is VAPID_PUBLIC_KEY below and CLOUD_PUSH_KEY in
   cloud.jsx). Neon injects DATABASE_URL, and NEON_AUTH_JWKS_URL and
   NEON_AUTH_BASE_URL (Neon Auth's signing keys and address) for checking
   a sign-in token. */

import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";

export const VAPID_PUBLIC_KEY =
  "BA_GJgTHf-qGlYH7DwwZR88jPOOJdtfHXYkd1JDeO4B07Z9UFih1TjZt_dS9XYOVOhGYYgip5Ey4FBfk106Mszc";
// Who to contact about these pushes: Apple and the others need a mailto: or
// https: address. The app's own page.
const VAPID_SUBJECT =
  "https://ripponmarshall-netizen.github.io/night-shift-calculator/";
// A push service keeps an undelivered reminder this long (a phone that's
// off), then drops it: after that the shift has nearly started.
const TTL_SECONDS = 45 * 60;
// The pages that may ask for a test notification: the app, and a copy
// served on this computer while working on it.
const APP_ORIGINS = new Set([
  "https://ripponmarshall-netizen.github.io",
  "http://localhost:8080",
]);
const TEST_PAYLOAD = {
  title: "Shift reminders are on",
  body: "This is a test. You'll get a notification like this an hour before each shift.",
  tag: "test",
  url: "./",
};

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (s) => Buffer.from(s, "base64url");

/* The Authorization header for one push service (RFC 8292): a JWT signed
   with the VAPID private key (ES256), naming the service's origin. */
export function vapidAuth(
  endpoint,
  privateKey,
  now = Date.now(),
  publicKey = VAPID_PUBLIC_KEY,
) {
  const pub = unb64u(publicKey);
  const key = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      d: privateKey,
      x: b64u(pub.subarray(1, 33)),
      y: b64u(pub.subarray(33, 65)),
    },
    format: "jwk",
  });
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(
    JSON.stringify({
      aud: new URL(endpoint).origin,
      exp: Math.floor(now / 1000) + 3600,
      sub: VAPID_SUBJECT,
    }),
  );
  const sig = sign("sha256", Buffer.from(head + "." + claims), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

/* Encrypt a payload for one subscription (RFC 8291 with RFC 8188's
   aes128gcm): one record, no padding. salt and serverKey are only passed in
   by the test, to reproduce RFC 8291's worked example. */
export function encryptPayload(
  payload,
  p256dh,
  authSecret,
  salt = randomBytes(16),
  serverKey = null,
) {
  const server = createECDH("prime256v1");
  if (serverKey) server.setPrivateKey(unb64u(serverKey));
  else server.generateKeys();
  const uaPublic = unb64u(p256dh);
  const asPublic = server.getPublicKey();
  const shared = server.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    uaPublic,
    asPublic,
  ]);
  const ikm = Buffer.from(
    hkdfSync("sha256", shared, unb64u(authSecret), keyInfo, 32),
  );
  const cek = Buffer.from(
    hkdfSync(
      "sha256",
      ikm,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\0"),
      16,
    ),
  );
  const nonce = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
  );
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02 marks the last (only) record.
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const head = Buffer.alloc(21);
  Buffer.from(salt).copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, sealed]);
}

/* Send one notification. Resolves to the push service's status (201 is
   delivered to it) and, when it refused, its reason. */
export async function sendPush(sub, payload, privateKey, fetchFn = fetch) {
  const res = await fetchFn(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: vapidAuth(sub.endpoint, privateKey),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(TTL_SECONDS),
      Urgency: "high",
    },
    body: encryptPayload(JSON.stringify(payload), sub.p256dh, sub.auth),
    signal: AbortSignal.timeout(10000),
  });
  const reason = res.ok ? "" : (await res.text().catch(() => "")).slice(0, 200);
  return { status: res.status, reason };
}

/* One query over Neon's HTTP endpoint. Rows come back as arrays of text. */
async function sql(query, params = []) {
  const conn = process.env.DATABASE_URL;
  const host = new URL(conn).hostname.replace(/^[^.]+\./, "api.");
  const res = await fetch(`https://${host}/sql`, {
    method: "POST",
    headers: {
      "Neon-Connection-String": conn,
      "Neon-Raw-Text-Output": "true",
      "Neon-Array-Mode": "true",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, params }),
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok)
    throw new Error(`database ${res.status}: ${(json && json.message) || ""}`);
  return json.rows;
}

/* Claim every reminder that's due (up to 90 seconds early, or up to 20
   minutes late for a run that started late) and send it. Claiming first
   means a run that overlaps another can't send the same one twice; a send
   that fails on the push service's side is tried once more. A phone that
   has gone (404 or 410: uninstalled, or notifications revoked) loses its
   subscription and every reminder with it. */
export async function sendDue(
  db = sql,
  push = sendPush,
  privateKey = process.env.VAPID_PRIVATE_KEY,
) {
  if (!privateKey) throw new Error("VAPID_PRIVATE_KEY is not set");
  const due = await db(
    `UPDATE public.shift_reminders r SET sent_at = now()
     FROM public.push_subscriptions s
     WHERE s.endpoint = r.endpoint AND r.sent_at IS NULL
       AND r.fire_at <= now() + interval '90 seconds'
       AND r.fire_at > now() - interval '20 minutes'
     RETURNING r.endpoint, s.p256dh, s.auth, r.title, r.body, extract(epoch FROM r.fire_at)::bigint::text`,
  );
  const result = { due: due.length, sent: 0, gone: 0, failed: 0 };
  await Promise.all(
    due.map(async ([endpoint, p256dh, auth, title, body, at]) => {
      const sub = { endpoint, p256dh, auth };
      const payload = { title, body, tag: "shift-" + at, url: "./" };
      let r;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          r = await push(sub, payload, privateKey);
        } catch (e) {
          r = { status: 0, reason: String((e && e.message) || e) };
        }
        if (r.status !== 0 && r.status !== 429 && r.status < 500) break;
        await new Promise((ok) => setTimeout(ok, 1500));
      }
      if (r.status >= 200 && r.status < 300) {
        result.sent++;
        return;
      }
      console.log(
        `push to ${new URL(endpoint).host}: ${r.status} ${r.reason || ""}`.trim(),
      );
      if (r.status === 404 || r.status === 410) {
        result.gone++;
        await db("DELETE FROM public.push_subscriptions WHERE endpoint = $1", [
          endpoint,
        ]);
      } else result.failed++;
    }),
  );
  // Housekeeping: reminders long past, and phones not seen for 60 days with
  // nothing waiting.
  await db(
    "DELETE FROM public.shift_reminders WHERE fire_at < now() - interval '2 days'",
  );
  await db(
    `DELETE FROM public.push_subscriptions s
     WHERE s.updated_at < now() - interval '60 days'
       AND NOT EXISTS (SELECT 1 FROM public.shift_reminders r WHERE r.endpoint = s.endpoint AND r.sent_at IS NULL)`,
  );
  return result;
}

/* Neon Auth's public signing keys, kept for an hour. fresh: a token names
   a key not among them (keys get rotated), so fetch them again, at most
   once a minute. */
let authKeys = null;
let authKeysAt = 0;
async function neonAuthKeys(fresh = false, fetchFn = fetch) {
  const age = Date.now() - authKeysAt;
  if (authKeys && age < (fresh ? 60000 : 3600000)) return authKeys;
  const url = process.env.NEON_AUTH_JWKS_URL;
  if (!url) throw new Error("NEON_AUTH_JWKS_URL is not set");
  const res = await fetchFn(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`signing keys: ${res.status}`);
  authKeys = ((await res.json()) || {}).keys || [];
  authKeysAt = Date.now();
  return authKeys;
}

/* The user a Neon Auth token names, or null: it must be signed with one of
   Neon Auth's Ed25519 keys (EdDSA, the only kind accepted), issued by Neon
   Auth, and not expired. getKeys(fresh) gives Neon Auth's keys. */
export async function verifyToken(
  token,
  getKeys = neonAuthKeys,
  now = Date.now(),
  base = process.env.NEON_AUTH_BASE_URL,
) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || !base) return null;
  let head, claims;
  try {
    head = JSON.parse(unb64u(parts[0]));
    claims = JSON.parse(unb64u(parts[1]));
  } catch {
    return null;
  }
  if (!head || head.alg !== "EdDSA" || !claims || typeof claims !== "object")
    return null;
  const signed = Buffer.from(parts[0] + "." + parts[1]);
  const sig = unb64u(parts[2]);
  const matches = (keys) =>
    (Array.isArray(keys) ? keys : []).filter(
      (k) =>
        k &&
        k.kty === "OKP" &&
        k.crv === "Ed25519" &&
        typeof k.x === "string" &&
        (!head.kid || k.kid === head.kid),
    );
  let keys = matches(await getKeys(false));
  if (!keys.length) keys = matches(await getKeys(true));
  const good = keys.some((k) => {
    try {
      return verify(
        null,
        signed,
        createPublicKey({
          key: { kty: "OKP", crv: "Ed25519", x: k.x },
          format: "jwk",
        }),
        sig,
      );
    } catch {
      return false;
    }
  });
  if (!good) return null;
  const t = now / 1000;
  if (typeof claims.exp !== "number" || claims.exp <= t) return null;
  if (typeof claims.nbf === "number" && claims.nbf > t + 60) return null;
  const issuer = new URL(base);
  if (claims.iss !== issuer.origin && claims.iss !== base.replace(/\/+$/, ""))
    return null;
  return typeof claims.sub === "string" && claims.sub ? claims.sub : null;
}

/* A test notification for one of the caller's phones. Replies with
   { ok: true }, or { error } and a status: 401 signed-out, 404 not-found
   (the phone isn't on record: save its reminders first), 429 too-soon,
   410 gone (the phone's subscription has ended), 502 push (the push
   service refused it). */
async function sendTest(request, deps, cors) {
  const reply = (status, body) =>
    Response.json(body, { status, headers: cors });
  const auth = request.headers.get("authorization") || "";
  const uid = /^bearer /i.test(auth)
    ? await deps.verifyToken(auth.slice(7))
    : null;
  if (!uid) {
    // What the token claimed, unchecked (public values), to tell a lapsed
    // sign-in from a change at Neon Auth.
    let said = "";
    try {
      const c = JSON.parse(unb64u(auth.slice(7).split(".")[1] || ""));
      said = ` (iss ${c.iss}, exp ${c.exp})`;
    } catch {}
    console.log(`test: sign-in token not accepted${said}`);
    return reply(401, { error: "signed-out" });
  }
  const body = await request.json().catch(() => null);
  const endpoint =
    body && typeof body.endpoint === "string" ? body.endpoint : "";
  if (!endpoint || endpoint.length > 1024)
    return reply(400, { error: "bad-request" });
  // Marks the test as sent unless one went in the last minute; now() is
  // the same all through one statement, so ok says which.
  const rows = await deps.db(
    `UPDATE public.push_subscriptions
     SET test_sent_at = CASE WHEN test_sent_at IS NULL OR test_sent_at < now() - interval '1 minute' THEN now() ELSE test_sent_at END
     WHERE endpoint = $1 AND user_id = $2
     RETURNING p256dh, auth, (test_sent_at = now())::text`,
    [endpoint, uid],
  );
  if (!rows.length) return reply(404, { error: "not-found" });
  const [p256dh, key, ok] = rows[0];
  if (ok !== "true") return reply(429, { error: "too-soon" });
  let r;
  try {
    r = await deps.push(
      { endpoint, p256dh, auth: key },
      TEST_PAYLOAD,
      deps.privateKey,
    );
  } catch (e) {
    r = { status: 0, reason: String((e && e.message) || e) };
  }
  if (r.status >= 200 && r.status < 300) return reply(200, { ok: true });
  console.log(
    `test push to ${new URL(endpoint).host}: ${r.status} ${r.reason || ""}`.trim(),
  );
  if (r.status === 404 || r.status === 410) {
    await deps.db("DELETE FROM public.push_subscriptions WHERE endpoint = $1", [
      endpoint,
    ]);
    return reply(410, { error: "gone" });
  }
  return reply(502, { error: "push", status: r.status });
}

/* Two callers. The scheduled triggers: Neon strips X-Neon-* headers that a
   caller sets, so this one attests the call came from a trigger. And the
   app's own page, for a test. Anything else gets a 404. */
export async function handle(request, deps = {}) {
  deps = {
    db: sql,
    push: sendPush,
    verifyToken,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    ...deps,
  };
  if (
    request.method === "POST" &&
    request.headers.get("x-neon-trigger-invocation-id")
  ) {
    const body = await request.json().catch(() => ({}));
    const at = (body && body.data && body.data.scheduled_at) || "?";
    try {
      const result = await sendDue(deps.db, deps.push, deps.privateKey);
      console.log(`reminders ${at}: ${JSON.stringify(result)}`);
      return Response.json(result);
    } catch (e) {
      console.log(`reminders ${at} failed: ${(e && e.message) || e}`);
      return Response.json({ error: "failed" }, { status: 500 });
    }
  }
  const origin = request.headers.get("origin") || "";
  if (!APP_ORIGINS.has(origin))
    return new Response("Not found", { status: 404 });
  const cors = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST")
    return new Response("Not found", { status: 404, headers: cors });
  try {
    return await sendTest(request, deps, cors);
  } catch (e) {
    console.log(`test failed: ${(e && e.message) || e}`);
    return Response.json({ error: "failed" }, { status: 500, headers: cors });
  }
}

export default { fetch: (request) => handle(request) };
