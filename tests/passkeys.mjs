// Passkeys end to end, with a software authenticator (an Ed25519 key made here): registration, the phone apps'
// passkey sign-in (/app-signin → POST /api/passkeys/app → POST /api/auth/code with PKCE) and a passkey counting as
// two-step sign-in under Administration → Security. Needs a running server reached at its own address (the passkey's
// origin is that address) and an administrator.
//   node tests/passkeys.mjs http://localhost:8080 admin <password>
// Run it before tests/e2e.py: that one sends wrong passwords on purpose and pauses sign-ins from this address. Nothing
// here may count as a wrong guess (e2e needs nearly all an address gets in 15 minutes).
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const [base, adminUser, adminPassword] = process.argv.slice(2);
if (!adminPassword) { console.error('usage: node tests/passkeys.mjs <url> <admin> <password>'); process.exit(2); }
const origin = new URL(base).origin;
const rpId = new URL(base).hostname;

let failed = 0, passed = 0;
function check(name, ok, info) {
  if (ok) { passed++; console.log(`  ok  ${name}`); } else { failed++; console.log(`  FAIL ${name}`, info === undefined ? '' : JSON.stringify(info)); }
}

/** A browser-like client: keeps cookies, or sends a bearer token. */
class Client {
  constructor(token) { this.cookies = new Map(); this.token = token; }
  async req(method, path, body) {
    const headers = { 'X-Cloudy-Request': '1' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); this.cookies.set(kv.slice(0, i), kv.slice(i + 1)); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return [res.status, data];
  }
}

// ---- minimal CBOR encoder (what an authenticator sends)
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b;
}
function cbor(v) {
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === 'string') { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('cbor: ' + typeof v);
}
const b64url = (b) => Buffer.from(b).toString('base64url');
const sha256 = (b) => createHash('sha256').update(b).digest();

/** One passkey on a software authenticator: Ed25519, user verification always done. */
class Authenticator {
  constructor() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    this.key = privateKey;
    this.x = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
    this.id = randomBytes(16);
    this.count = 0;
    this.userHandle = null;
  }
  authData(attested) {
    const flags = 0x01 | 0x04 | (attested ? 0x40 : 0); // UP, UV, AT
    const count = Buffer.alloc(4); count.writeUInt32BE(++this.count);
    const parts = [sha256(rpId), Buffer.from([flags]), count];
    if (attested) {
      const len = Buffer.alloc(2); len.writeUInt16BE(this.id.length);
      parts.push(Buffer.alloc(16), len, this.id, cbor(new Map([[1, 1], [3, -8], [-1, 6], [-2, this.x]])));
    }
    return Buffer.concat(parts);
  }
  create(options) {
    this.userHandle = options.user.id;
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin }));
    const attestation = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', this.authData(true)]]));
    return { clientDataJSON: b64url(clientData), attestationObject: b64url(attestation), transports: ['internal'] };
  }
  get(options) {
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin }));
    const authData = this.authData(false);
    const signature = sign(null, Buffer.concat([authData, sha256(clientData)]), this.key);
    return { id: b64url(this.id), clientDataJSON: b64url(clientData), authenticatorData: b64url(authData), signature: b64url(signature), userHandle: this.userHandle };
  }
}

/** What the phone app does: a PKCE pair, then the sign-in page's two requests, then the swap. */
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(sha256(verifier)) };
}
async function appCode(auth, challenge, device = 'Test phone') {
  const [, options] = await new Client().req('POST', '/api/passkeys/login/options');
  return new Client().req('POST', '/api/passkeys/app', { ...auth.get(options), codeChallenge: challenge, device });
}

const R = randomBytes(3).toString('hex');
const admin = new Client();
let [s] = await admin.req('POST', '/api/login', { user: adminUser, password: adminPassword });
if (s !== 200) { console.error('admin sign-in failed', s); process.exit(1); }
const pat = `pat${R}`, PAT_PW = 'pat-pass-12345';     // has a passkey
const quinn = `quinn${R}`, QUINN_PW = 'quinn-pass-123'; // has nothing yet
const chief = `chief${R}`, CHIEF_PW = 'chief-pass-123'; // an administrator who turns the rule on with a passkey
await admin.req('POST', '/api/admin/users', { id: pat, password: PAT_PW });
await admin.req('POST', '/api/admin/users', { id: quinn, password: QUINN_PW });
[s] = await admin.req('POST', '/api/admin/users', { id: chief, password: CHIEF_PW, isAdmin: true, adminPassword });
check('test accounts made', s >= 200 && s < 300, s);

async function addPasskey(client, password) {
  const auth = new Authenticator();
  const [s1, options] = await client.req('POST', '/api/me/passkeys/options', { password });
  const [s2, added] = await client.req('POST', '/api/me/passkeys', { ...auth.create(options), name: 'Software key' });
  return { auth, ok: s1 === 200 && s2 === 201, info: [s1, s2, added] };
}

console.log('== passkeys: the phone apps\' sign-in');
const patc = new Client();
await patc.req('POST', '/api/login', { user: pat, password: PAT_PW });
const { auth: patKey, ok: patAdded, info } = await addPasskey(patc, PAT_PW);
check('a passkey is added with the software authenticator', patAdded, info);
const [, opts] = await new Client().req('GET', '/api/auth/options');
check('the server says the apps may offer passkey sign-in', opts?.appPasskeys === true, opts);

let p = pkce();
let [s1, r1] = await appCode(patKey, p.challenge);
check('the sign-in page gets a one-time code for the app', s1 === 200 && typeof r1?.code === 'string' && r1.code.length >= 40, [s1, r1]);
let [s2, e2] = await new Client().req('POST', '/api/auth/code', { code: r1.code, verifier: pkce().verifier });
check('another verifier (an app that caught the code) gets nothing', s2 === 400, [s2, e2]);
[s2] = await new Client().req('POST', '/api/auth/code', { code: r1.code, verifier: p.verifier });
check('...and the code is gone after that try', s2 === 400, s2);

p = pkce();
[s1, r1] = await appCode(patKey, p.challenge, 'Pat’s iPhone');
let [s3, tok] = await new Client().req('POST', '/api/auth/code', { code: r1.code, verifier: p.verifier });
check('the right verifier gets a device token and the account', s3 === 201 && tok?.token && tok.user?.id === pat && tok.user.rootId, [s3, tok]);
const [s4, me] = await new Client(tok?.token).req('GET', '/api/me');
check('the token works like one from a password sign-in', s4 === 200 && me.id === pat, [s4, me?.id]);
const [, devices] = await patc.req('GET', '/api/me/app-passwords');
check('the device is listed under its name', Array.isArray(devices) && devices.some((d) => d.name === 'App: Pat’s iPhone'), devices);
[s3] = await new Client().req('POST', '/api/auth/code', { code: r1.code, verifier: p.verifier });
check('a code works once', s3 === 400, s3);
[s1] = await appCode(patKey, 'not-a-challenge');
check('a sign-in without a proper PKCE challenge is refused', s1 === 400, s1);
const [, events] = await admin.req('GET', `/api/admin/events?kind=signin&user=${pat}&days=1`);
check('the sign-in is recorded as a passkey sign-in of that device', events?.events?.some((e) => e.kind === 'signin' && /Pat’s iPhone · passkey/.test(e.detail)), events?.events?.map((e) => e.detail));

console.log('== passkeys: two-step sign-in required');
const chiefc = new Client();
await chiefc.req('POST', '/api/login', { user: chief, password: CHIEF_PW });
const { auth: chiefKey, ok: chiefAdded } = await addPasskey(chiefc, CHIEF_PW);
let rule;
try {
  [s, rule] = await chiefc.req('PUT', '/api/admin/security', { requireTwoStep: 'everyone', adminPassword: CHIEF_PW });
  check('an administrator with only a passkey may require two-step sign-in', chiefAdded && s === 200 && rule?.requireTwoStep === 'everyone', [chiefAdded, s, rule]);
  const [, sec] = await chiefc.req('GET', '/api/admin/security');
  check('passkeys count in "people who use it"', sec?.counts?.withTwoStep >= 2, sec?.counts);

  let [sl, el] = await new Client().req('POST', '/api/login', { user: pat, password: PAT_PW });
  check('with only a passkey, the password alone is refused on the web', sl === 403 && el?.passkeyRequired === true, [sl, el]);
  [sl, el] = await new Client().req('POST', '/api/auth/token', { user: pat, password: PAT_PW, deviceName: 'Old app' });
  check('...and in the apps, with a message they can show', sl === 403 && /passkey/.test(el?.error ?? ''), [sl, el]);
  p = pkce();
  [s1, r1] = await appCode(patKey, p.challenge);
  [s3, tok] = await new Client().req('POST', '/api/auth/code', { code: r1?.code, verifier: p.verifier });
  check('the app signs in with the passkey', s3 === 201 && tok?.token, [s1, s3]);
  const webPat = new Client();
  const [, o] = await webPat.req('POST', '/api/passkeys/login/options');
  [sl] = await webPat.req('POST', '/api/passkeys/login', patKey.get(o));
  const [, mePat] = await webPat.req('GET', '/api/me');
  check('a passkey sign-in on the web has the files at once', sl === 200 && mePat?.twoStepRequired === false
    && (await webPat.req('GET', `/api/nodes/${mePat.rootId}`))[0] === 200, [sl, mePat?.twoStepRequired]);

  const quinnc = new Client();
  [sl] = await quinnc.req('POST', '/api/login', { user: quinn, password: QUINN_PW });
  let [, meQ] = await quinnc.req('GET', '/api/me');
  check('someone with neither is asked to set one up', sl === 200 && meQ?.twoStepRequired === true, [sl, meQ?.twoStepRequired]);
  const { ok: quinnAdded, info: qi } = await addPasskey(quinnc, QUINN_PW);
  check('...may add a passkey from that page', quinnAdded, qi);
  [, meQ] = await quinnc.req('GET', '/api/me');
  check('...and then has the files', meQ?.twoStepRequired === false && (await quinnc.req('GET', `/api/nodes/${meQ.rootId}`))[0] === 200, meQ?.twoStepRequired);
} finally {
  [s, rule] = await chiefc.req('PUT', '/api/admin/security', { requireTwoStep: 'off', adminPassword: CHIEF_PW });
  check('the rule off again', s === 200 && rule?.requireTwoStep === 'off', [s, rule]);
}
const [sOff] = await new Client().req('POST', '/api/login', { user: pat, password: PAT_PW });
check('with the rule off, the password works again', sOff === 200, sOff);
void chiefKey;

for (const u of [pat, quinn, chief]) await admin.req('POST', `/api/admin/users/${u}/delete`, { adminPassword });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
