/* Tests for the reminder sender (run by check.sh): node neon/reminders/test.mjs */
import assert from "node:assert";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  sign,
  verify,
} from "node:crypto";
import handler, {
  encryptPayload,
  handle,
  sendDue,
  vapidAuth,
  verifyToken,
  VAPID_PUBLIC_KEY,
} from "./index.mjs";

const unb64u = (s) => Buffer.from(s, "base64url");

// RFC 8291, Appendix A: the worked example, byte for byte.
{
  const out = encryptPayload(
    "When I grow up, I want to be a watermelon",
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    "BTBZMqHH6r4Tts7J_aSIgg",
    unb64u("DGv6ra1nlYgDCS1FRnbzlw"),
    "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  );
  assert.strictEqual(
    out.toString("base64url"),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    "RFC 8291 example",
  );
}

// A fresh payload decrypts on the receiving side (the browser's half of RFC 8291).
{
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  const msg = JSON.stringify({
    title: "3PM shift in 1 hour",
    body: "Starts at 3:00PM",
  });
  const out = encryptPayload(
    msg,
    ua.getPublicKey().toString("base64url"),
    auth.toString("base64url"),
  );
  const salt = out.subarray(0, 16);
  assert.strictEqual(out.readUInt32BE(16), 4096);
  const asPublic = out.subarray(21, 21 + out[20]);
  const shared = ua.computeSecret(asPublic);
  const ikm = Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      auth,
      Buffer.concat([
        Buffer.from("WebPush: info\0"),
        ua.getPublicKey(),
        asPublic,
      ]),
      32,
    ),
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
  const sealed = out.subarray(21 + out[20]);
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([
    d.update(sealed.subarray(0, sealed.length - 16)),
    d.final(),
  ]);
  assert.strictEqual(plain[plain.length - 1], 2, "last-record delimiter");
  assert.strictEqual(plain.subarray(0, -1).toString(), msg);
}

// VAPID: a JWT for the push service's origin, signed so the public key verifies it.
{
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const pub = keys.getPublicKey().toString("base64url");
  const header = vapidAuth(
    "https://web.push.apple.com/QGuQyavXutnMH/abc",
    keys.getPrivateKey().toString("base64url"),
    Date.UTC(2026, 11, 16),
    pub,
  );
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert(m, header);
  assert.strictEqual(m[4], pub);
  assert.deepStrictEqual(JSON.parse(unb64u(m[1])), {
    typ: "JWT",
    alg: "ES256",
  });
  const claims = JSON.parse(unb64u(m[2]));
  assert.strictEqual(claims.aud, "https://web.push.apple.com");
  assert.strictEqual(claims.exp, Date.UTC(2026, 11, 16) / 1000 + 3600);
  assert(/^https:\/\//.test(claims.sub));
  const raw = unb64u(pub);
  const key = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33).toString("base64url"),
    },
    format: "jwk",
  });
  assert(
    verify(
      "sha256",
      Buffer.from(m[1] + "." + m[2]),
      { key, dsaEncoding: "ieee-p1363" },
      unb64u(m[3]),
    ),
    "JWT signature",
  );
  assert.strictEqual(
    unb64u(VAPID_PUBLIC_KEY).length,
    65,
    "the app's VAPID public key is an uncompressed P-256 point",
  );
}

// sendDue: sent, gone (subscription deleted), and a push service hiccup tried again.
{
  const queries = [];
  const db = async (q, p) => {
    queries.push([q.replace(/\s+/g, " ").trim(), p]);
    if (/^UPDATE public.shift_reminders/.test(q.trim())) {
      return [
        [
          "https://web.push.apple.com/ok",
          "k",
          "a",
          "3PM shift in 1 hour",
          "Starts at 3:00PM",
          "1800000000",
        ],
        [
          "https://fcm.googleapis.com/fcm/send/gone",
          "k",
          "a",
          "7AM shift in 1 hour",
          "Starts at 7:00AM",
          "1800000001",
        ],
        [
          "https://updates.push.services.mozilla.com/wpush/v2/flaky",
          "k",
          "a",
          "10PM shift in 1 hour",
          "",
          "1800000002",
        ],
      ];
    }
    return [];
  };
  const calls = {};
  const push = async (sub, payload) => {
    calls[sub.endpoint] = (calls[sub.endpoint] || 0) + 1;
    if (sub.endpoint.endsWith("/ok")) {
      assert.deepStrictEqual(payload, {
        title: "3PM shift in 1 hour",
        body: "Starts at 3:00PM",
        tag: "shift-1800000000",
        url: "./",
      });
      return { status: 201 };
    }
    if (sub.endpoint.endsWith("/gone")) return { status: 410 };
    return calls[sub.endpoint] === 1 ? { status: 503 } : { status: 201 };
  };
  const result = await sendDue(db, push, "key");
  assert.deepStrictEqual(result, { due: 3, sent: 2, gone: 1, failed: 0 });
  assert.strictEqual(
    calls["https://updates.push.services.mozilla.com/wpush/v2/flaky"],
    2,
    "retried once",
  );
  assert.strictEqual(
    calls["https://fcm.googleapis.com/fcm/send/gone"],
    1,
    "a gone phone isn't retried",
  );
  assert(
    queries.some(
      ([q, p]) =>
        q === "DELETE FROM public.push_subscriptions WHERE endpoint = $1" &&
        p[0].endsWith("/gone"),
    ),
  );
  await assert.rejects(() => sendDue(db, push, ""), /VAPID_PRIVATE_KEY/);
}

// A Neon Auth token: EdDSA with one of its keys, from its issuer, unexpired.
const BASE = "https://ep-x.neonauth.example.tech/neondb/auth";
const NOW = Date.UTC(2026, 11, 16, 15);
const signer = generateKeyPairSync("ed25519");
const jwk = {
  ...signer.publicKey.export({ format: "jwk" }),
  kid: "k1",
  alg: "EdDSA",
};
const token = (
  claims,
  head = { alg: "EdDSA", kid: "k1" },
  key = signer.privateKey,
) => {
  const h = Buffer.from(JSON.stringify(head)).toString("base64url");
  const c = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${h}.${c}.${sign(null, Buffer.from(h + "." + c), key).toString("base64url")}`;
};
const good = {
  sub: "user-1",
  iss: "https://ep-x.neonauth.example.tech",
  exp: NOW / 1000 + 600,
};
{
  const fetched = [];
  const keys = async (fresh) => (fetched.push(fresh), [jwk]);
  const check = (t, k = keys) => verifyToken(t, k, NOW, BASE);
  assert.strictEqual(await check(token(good)), "user-1");
  assert.strictEqual(
    await check(token({ ...good, iss: BASE })),
    "user-1",
    "the full base URL as issuer",
  );
  assert.strictEqual(
    await check(token({ ...good, iss: "https://evil.example" })),
    null,
    "another issuer",
  );
  assert.strictEqual(
    await check(token({ ...good, exp: NOW / 1000 - 1 })),
    null,
    "expired",
  );
  assert.strictEqual(
    await check(token({ ...good, exp: undefined })),
    null,
    "no expiry",
  );
  assert.strictEqual(
    await check(
      token(
        good,
        { alg: "EdDSA", kid: "k1" },
        generateKeyPairSync("ed25519").privateKey,
      ),
    ),
    null,
    "another key",
  );
  assert.strictEqual(
    await check(token(good, { alg: "none", kid: "k1" })),
    null,
    "alg none",
  );
  assert.strictEqual(
    await check(token(good).replace(/\.[^.]+$/, ".")),
    null,
    "no signature",
  );
  assert.strictEqual(await check("nonsense"), null);
  assert.strictEqual(await check(token({ ...good, sub: "" })), null, "no user");
  // A key rotated in since the last fetch: fetched again, once.
  fetched.length = 0;
  let calls = 0;
  const rotated = async (fresh) => (
    calls++,
    fresh ? [jwk] : [{ ...jwk, kid: "old" }]
  );
  assert.strictEqual(await check(token(good), rotated), "user-1");
  assert.strictEqual(calls, 2);
  assert.strictEqual(
    await verifyToken(token(good), keys, NOW, ""),
    null,
    "no Neon Auth address",
  );
}

// The app's test: its page only, a signed-in caller's own phone, one a minute.
{
  const APP = "https://ripponmarshall-netizen.github.io";
  const ENDPOINT = "https://web.push.apple.com/phone";
  let row = [["p256dh", "auth", "true"]];
  const queries = [];
  const db = async (q, p) => (
    queries.push([q.replace(/\s+/g, " ").trim(), p]),
    /^UPDATE/.test(q.trim()) ? row : []
  );
  let pushed = [];
  let status = 201;
  const deps = {
    db,
    push: async (sub, payload) => (pushed.push([sub, payload]), { status }),
    verifyToken: async (t) => (t === "good" ? "user-1" : null),
    privateKey: "key",
  };
  const ask = (init = {}) =>
    handle(
      new Request("https://fn.example/", {
        method: "POST",
        headers: {
          origin: APP,
          authorization: "Bearer good",
          "content-type": "application/json",
          ...(init.headers || {}),
        },
        body:
          init.method === "OPTIONS" || init.method === "GET"
            ? undefined
            : JSON.stringify(init.body || { endpoint: ENDPOINT }),
        method: init.method || "POST",
      }),
      deps,
    );

  let res = await ask({ method: "OPTIONS" });
  assert.strictEqual(res.status, 204);
  assert.strictEqual(res.headers.get("access-control-allow-origin"), APP);
  assert.match(
    res.headers.get("access-control-allow-headers"),
    /authorization/,
  );

  res = await ask();
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), { ok: true });
  assert.strictEqual(res.headers.get("access-control-allow-origin"), APP);
  assert.deepStrictEqual(pushed[0][0], {
    endpoint: ENDPOINT,
    p256dh: "p256dh",
    auth: "auth",
  });
  assert.strictEqual(pushed[0][1].tag, "test");
  assert.deepStrictEqual(
    queries[0][1],
    [ENDPOINT, "user-1"],
    "only the caller's own phone",
  );

  row = [["p256dh", "auth", "false"]];
  assert.strictEqual((await ask()).status, 429, "one a minute");
  row = [];
  assert.strictEqual((await ask()).status, 404, "not on record");

  row = [["p256dh", "auth", "true"]];
  status = 410;
  queries.length = 0;
  res = await ask();
  assert.strictEqual(res.status, 410);
  assert(
    queries.some(
      ([q, p]) =>
        q === "DELETE FROM public.push_subscriptions WHERE endpoint = $1" &&
        p[0] === ENDPOINT,
    ),
    "a gone phone is forgotten",
  );
  status = 500;
  assert.strictEqual((await ask()).status, 502);

  pushed = [];
  assert.strictEqual(
    (await ask({ headers: { authorization: "Bearer bad" } })).status,
    401,
  );
  assert.strictEqual(
    (await ask({ headers: { authorization: "" } })).status,
    401,
  );
  assert.strictEqual((await ask({ body: { endpoint: 5 } })).status, 400);
  assert.strictEqual((await ask({ method: "GET" })).status, 404);
  assert.strictEqual(
    (await ask({ headers: { origin: "https://evil.example" } })).status,
    404,
    "another site",
  );
  assert.strictEqual(
    (await ask({ headers: { origin: "" } })).status,
    404,
    "no page at all",
  );
  assert.strictEqual(pushed.length, 0);
}

// The triggers' call runs the sender; with neither caller's mark, nothing runs.
{
  const db = async () => [];
  const res = await handle(
    new Request("https://fn.example/", {
      method: "POST",
      headers: { "x-neon-trigger-invocation-id": "1" },
      body: JSON.stringify({ data: { scheduled_at: "2026-12-16T19:00:00Z" } }),
    }),
    { db, push: async () => ({ status: 201 }), privateKey: "key" },
  );
  assert.deepStrictEqual(await res.json(), {
    due: 0,
    sent: 0,
    gone: 0,
    failed: 0,
  });
  const plain = await handler.fetch(
    new Request("https://x.example/", { method: "POST", body: "{}" }),
  );
  assert.strictEqual(plain.status, 404);
  const get = await handler.fetch(
    new Request("https://x.example/", {
      headers: { "x-neon-trigger-invocation-id": "1" },
    }),
  );
  assert.strictEqual(get.status, 404);
}

console.log("reminder sender tests passed");
