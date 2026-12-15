/* A stand-in for the CODES Durable Object namespace that is as strict as
   the real thing: one object per name, its own storage, and requests to
   the same object run ONE AT A TIME (a promise queue), exactly as a
   Durable Object processes them. A kinder fake (parallel, shared state)
   would let a race pass here that the real object would also have to
   survive, so it would prove nothing.

   It runs the real rules: handleBox() from worker/codes.js, copied to
   /tmp/codes.js beside /tmp/auth.mjs (see README). */
import { handleBox } from '/tmp/codes.js';

export function makeCodes() {
  const objects = new Map();          // name -> { store: Map, queue: Promise }
  const ns = {
    down: false,                      // true: every call fails, like an outage
    refuseIssue: false,               // true: 'issue' answers {ok:false} with HTTP 200
    calls: 0,
    objects,
    idFromName(name) { return 'id:' + name; },
    get(id) {
      if (!objects.has(id)) objects.set(id, { store: new Map(), queue: Promise.resolve() });
      const o = objects.get(id);
      const storage = {
        async get(k) { const v = o.store.get(k); return v === undefined ? undefined : JSON.parse(v); },
        async put(k, v) { o.store.set(k, JSON.stringify(v)); },
        async delete(k) { o.store.delete(k); },
      };
      return {
        fetch(url, init) {
          ns.calls++;
          if (ns.down) return Promise.reject(new Error('durable object unavailable'));
          const op = new URL(url).pathname.slice(1);
          const body = JSON.parse((init && init.body) || '{}');
          const run = o.queue.then(async () => {
            await new Promise(r => setTimeout(r, 0));   // a real hop: lets other requests queue up
            const out = (ns.refuseIssue && op === 'issue') ? { ok: false, bad: true }
                                                           : await handleBox(storage, op, body);
            return { ok: true, status: 200, json: async () => out };
          });
          o.queue = run.catch(() => {});
          return run;
        },
      };
    },
  };
  return ns;
}
