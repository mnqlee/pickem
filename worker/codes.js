/* ============================================================
   One sign-in code per address, kept where it cannot be raced.
   (v1.52.0, test copy first. Lee's design, Nov 2026.)

   WHY THIS EXISTS. Until now the code was not stored at all: it was
   worked out from the address and the clock, so /api/verify-code could
   check it without reading anything back. That avoided KV's slow,
   eventually consistent reads, but it meant:
     1. a right code worked even if nobody had asked for one, so a known
        address could be guessed at with no email ever reaching its owner;
     2. three codes were alive at once (the current window and two past);
     3. a code worked more than once.

   THE RULES NOW. A code exists only after someone asks for it, and:
     · it is 6 random digits (crypto.getRandomValues, no modulo bias);
     · only a keyed hash of it is stored, never the digits;
     · it dies 10 minutes after it was asked for;
     · it dies on its first right use;
     · it dies after 5 wrong tries;
     · asking again replaces it: one live code per address.

   WHY A DURABLE OBJECT. One object per address, and an object handles
   its requests one at a time with storage that is strongly consistent.
   So "check, count, use up" is a single step: two right guesses fired at
   the same instant cannot both win, and fifty wrong ones count to fifty.
   KV could do neither (see auth.js on the old flakiness), which is the
   whole reason the old design avoided storing codes.

   The rules live in handleBox(), a plain function over a storage object,
   so the tests run exactly this code against a strict stand-in.
   ============================================================ */

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_WRONG = 5;

/** Constant-time compare of two equal-length hex strings. */
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* op 'issue' {h, now}  -> {ok:true}
   op 'check' {h, now, count} -> {ok:true} | {ok:false, dead:true}
                               | {ok:false, left:N} | {ok:false, uncounted:true}
   `now` comes from the Worker so the tests can drive the clock. */
export async function handleBox(storage, op, body) {
  const now = Number(body && body.now) || Date.now();
  if (op === 'issue') {
    if (typeof body.h !== 'string' || body.h.length < 32) return { ok: false, bad: true };
    await storage.put('code', { h: body.h, exp: now + CODE_TTL_MS, wrong: 0 });
    return { ok: true };
  }
  if (op === 'check') {
    const rec = await storage.get('code');
    if (!rec) return { ok: false, dead: true };
    if (now > rec.exp || rec.wrong >= CODE_MAX_WRONG) {
      await storage.delete('code');
      return { ok: false, dead: true };
    }
    if (same(rec.h, String(body.h || ''))) {
      // Used up BEFORE answering yes, so a second request can never find it.
      await storage.delete('code');
      return { ok: true };
    }
    // The Worker says count:false when the guesser's IP or address is over
    // its rate limit. A wrong guess then costs the code nothing, so a
    // throttled stranger cannot use up the owner's tries. A right code
    // still wins: the limits throttle guessing, never the owner.
    if (body.count === false) return { ok: false, uncounted: true };
    const wrong = rec.wrong + 1;
    if (wrong >= CODE_MAX_WRONG) await storage.delete('code');
    else await storage.put('code', { ...rec, wrong });
    return { ok: false, left: Math.max(0, CODE_MAX_WRONG - wrong) };
  }
  return { ok: false, bad: true };
}

/* The Durable Object itself. wrangler.toml binds it as CODES. */
export class CodeBox {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(req) {
    const url = new URL(req.url);
    let body = null;
    try { body = await req.json(); } catch { body = null; }
    const out = await handleBox(this.ctx.storage, url.pathname.slice(1), body || {});
    return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
  }
}

/** Six digits from the platform's secure random source, without bias:
    values at or above the largest multiple of 1,000,000 are redrawn. */
export function randomCode() {
  const LIMIT = 4294000000;             // 4294 * 1e6, the largest multiple under 2^32
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < LIMIT) return String(buf[0] % 1000000).padStart(6, '0');
  }
}
