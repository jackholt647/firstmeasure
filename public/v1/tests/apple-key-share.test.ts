import test from "node:test";
import assert from "node:assert/strict";
import { APPLE_KEY_SHARE_ORIGIN, appleKeyShareIdentity, forgetSharedAppleKey, mayReadAppleKeyShare, sharedAppleKey, signAppleKeyShare } from "../firstmeasure/apple_key_share.js";

const dev = appleKeyShareIdentity("a-development-session-secret-of-40-chars")!, other = appleKeyShareIdentity("some-other-server-session-secret-40-char")!;
const host = new URL(APPLE_KEY_SHARE_ORIGIN).host, allowed = [dev.publicKey];

test("a server's identity is stable and needs a real session secret", () => {
  assert.equal(appleKeyShareIdentity("a-development-session-secret-of-40-chars")!.publicKey, dev.publicKey);
  assert.notEqual(other.publicKey, dev.publicKey);
  assert.equal(appleKeyShareIdentity("short"), null); assert.equal(appleKeyShareIdentity(""), null);
});

test("only a listed server's fresh signature for this host is accepted", () => {
  const good = signAppleKeyShare(dev, host);
  assert.equal(mayReadAppleKeyShare(good, host, allowed), true);
  assert.equal(mayReadAppleKeyShare(good, host, []), false, "nobody is listed");
  assert.equal(mayReadAppleKeyShare(signAppleKeyShare(other, host), host, allowed), false, "another server");
  assert.equal(mayReadAppleKeyShare({ ...signAppleKeyShare(other, host), "x-share-key": dev.publicKey }, host, allowed), false, "a listed name with someone else's signature");
  assert.equal(mayReadAppleKeyShare(good, "elsewhere.example", allowed), false, "made for another host");
  assert.equal(mayReadAppleKeyShare(signAppleKeyShare(dev, host, Date.now() - 61_000), host, allowed), false, "old");
  assert.equal(mayReadAppleKeyShare(signAppleKeyShare(dev, host, Date.now() + 61_000), host, allowed), false, "from the future");
  assert.equal(mayReadAppleKeyShare({ ...good, "x-share-time": String(Number(good["x-share-time"]) + 1) }, host, allowed), false, "changed time");
  for (const broken of [{}, { ...good, "x-share-signature": "" }, { ...good, "x-share-signature": "!!" }]) assert.equal(mayReadAppleKeyShare(broken, host, allowed), false);
});

test("the asking server signs, keeps the key for an hour, and survives refusals", async () => {
  let calls = 0; const answer = { key: "apple-key_12345678", updated_at_utc: "2026-12-01T00:00:00Z", tile_version: 10401 };
  const production = (async (url: string, init: RequestInit) => { calls++; assert.equal(url, `${APPLE_KEY_SHARE_ORIGIN}/v1/firstmeasure/apple-key/share`); assert.ok(mayReadAppleKeyShare(init.headers as never, host, allowed)); return Response.json({ ok: true, ...answer }); }) as unknown as typeof fetch;
  const t = Date.now(), ask = (now: number, f = production) => sharedAppleKey({ identity: dev, allowed, fetch: f, now });
  forgetSharedAppleKey();
  assert.deepEqual(await Promise.all([ask(t), ask(t)]), [answer, answer]); assert.deepEqual(await ask(t + 59 * 60_000), answer); assert.equal(calls, 1);
  await ask(t + 61 * 60_000); assert.equal(calls, 2);
  forgetSharedAppleKey(); let refused = 0; const no = (async () => { refused++; return new Response("{}", { status: 401 }); }) as unknown as typeof fetch;
  assert.equal(await ask(t, no), null); assert.equal(await ask(t + 60_000, no), null); assert.equal(refused, 1, "a refusal is not asked again at once");
  forgetSharedAppleKey(); assert.equal(await ask(t, (async () => { throw new Error("offline"); }) as unknown as typeof fetch), null);
  forgetSharedAppleKey(); assert.equal(await ask(t, (async () => Response.json({ key: "<html>", tile_version: 1 })) as unknown as typeof fetch), null);
  forgetSharedAppleKey(); assert.equal(await sharedAppleKey({ identity: other, allowed, fetch: (async () => { throw new Error("must not ask"); }) as unknown as typeof fetch }), null);
  forgetSharedAppleKey();
});
