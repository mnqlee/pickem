/* A NAME IS ALWAYS TEXT, NEVER CODE (security review, v1.50.0).

   A player's name and a league's name are other people's typing, and
   every other member's phone draws them. The database rules cap a name's
   length but allow any characters, so the page must never treat one as
   markup. If it did, one player could run their own script inside every
   other player's signed-in app.

   The real index.html and firebase-init.js against the fake Firestore
   (reads-true.mjs), with hostile names planted where names come from:
   two players, the league itself, and the "joined" list. Then every tab
   is opened. Nothing planted may run, and no planted element may exist.

     node scripts/test/names.xss.test.mjs      (NOMUT=1 skips part 2; about 2 minutes, 1 more per break) */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measure } from './reads-true.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-xss-'));
const now = Date.now();
const BAD = n => `<img src=x onerror=window.__x${n}=1>`;          // 31 characters: inside the rules' 40
const EXTRA = {
  'pools/P1': { name: BAD(9), season: '2026', ownerUid: 'u_0', joinCode: 'ABC123',
    joins: [{ uid: 'u_3', name: BAD(7), at: { __ts: now - 60e3 } }] },
  'pools/P1/members/u_3': { name: BAD(3), photo: null, joinedAt: { __ts: now - 60 * 864e5 }, rivals: ['u_0'] },
  'pools/P1/members/u_4': { name: '"><svg onload=window.__x4=1>', photo: null, joinedAt: { __ts: now - 60 * 864e5 } },
  'pools/P1/members/u_5': { name: "');window.__x5=1;//", photo: 'javascript:window.__x6=1', joinedAt: { __ts: now - 60 * 864e5 } },
};

async function suite(files) {
  const out = {}, notes = {};
  const ok = (name, cond, note = '') => { out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 400); };
  const r = await measure({ rosterDoc: 'none', /* v1.60.0: these planted members are written straight to members/, which the desk's one-document roster copy would also carry; with no copy the app reads members/ as before */ extra: EXTRA, screens: true, wait: 6000, files, local: { ps_autopop: 'on' },
    after: async page => {
      for (const t of ['picks', 'grid', 'standings', 'settings']) {
        await page.evaluate(v => { const b = document.querySelector(`.tab[data-tab="${v}"]`); if (b) b.click(); }, t);
        await page.waitForTimeout(700);
        if (t === 'standings') { await page.evaluate(() => { const b = document.querySelector('[data-stand="season"]'); if (b) b.click(); }); await page.waitForTimeout(500);
          /* A player's own sheet, opened from their row, where their name is the heading. */
          await page.evaluate(() => { const row = [...document.querySelectorAll('#v-standings .row')].find(e => /img src|svg onload|window\.__x5/.test(e.textContent)); if (row) row.click(); }); await page.waitForTimeout(600); }
      }
      await page.waitForTimeout(600);
      return page.evaluate(() => ({
        ran: Object.keys(window).filter(k => /^__x\d$/.test(k)),
        planted: document.querySelectorAll('img[src="x"], svg[onload], [onerror], a[href^="javascript:"], img[src^="javascript:"]').length,
        shownAsText: /<img src=x onerror=window\.__x3=1>/.test(document.body.innerText),
        toast: (document.getElementById('toast') || {}).textContent || '' }));
    } });
  ok('names: nothing a player or a league typed into a name is ever run', r.after.ran.length === 0, r.after.ran.join(','));
  ok('names: no planted picture, drawing or link ends up in the page', r.after.planted === 0, String(r.after.planted));
  ok('names: the name is still shown, as the plain characters it is', r.after.shownAsText === true || /<img src=x/.test(r.screens.standings + r.screens.grid), (r.screens.standings || '').slice(0, 200));
  ok('names: the app opened and drew its screens without errors', r.errors.length === 0 && r.cards > 0 && r.grid > 0, r.errors.join(' | '));
  return { out, notes };
}

/* [id, what is broken, find in index.html, replace, the checks that must go red] */
const MUTATIONS = [
  ['X1', 'names are put into the page as they come', "const NAME=k=>esc(NAMES[k]||k||'Player');", "const NAME=k=>(NAMES[k]||k||'Player');",
    ['names: nothing a player or a league typed into a name is ever run', 'names: no planted picture, drawing or link ends up in the page']],
  ['X2', 'the escaping function lets angle brackets through', "const esc=s=>String(s==null?'':s).replace(/[&<>\"']/g,c=>", "const esc=s=>String(s==null?'':s).replace(/[&\"']/g,c=>",
    ['names: nothing a player or a league typed into a name is ever run']],
];

let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  console.log('1. Hostile names in the roster, the league record and the joined list');
  const base = await suite({});
  for (const [name, good] of Object.entries(base.out)) say(good, name, base.notes[name] || '');
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      const hits = src.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, src.replace(find, replace));
      const res = (await suite({ 'index.html': f })).out;
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
