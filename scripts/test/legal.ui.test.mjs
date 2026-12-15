/* v1.70.0 PRIVACY AND TERMS, AND THE ACCOUNT GROUP (Fable's list n19, slice 1).

   Profile gets an Account group: Privacy and terms, then Sign out. The
   sheet and the stand-in page linked from the sign-in screen
   (privacy.html) both draw their words from legal.js, so they can never
   disagree. The contact address is a stand-in until the new domain.

     node scripts/test/legal.ui.test.mjs      (NOMUT=1 skips part 2, ONLY=L1,L2 runs chosen breaks)

   Starts its own app-serve on port 8081. Part 2 breaks index.html,
   legal.js or privacy.html on purpose, in temp copies. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = { 'index.html': fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'),
  'legal.js': fs.readFileSync(path.join(ROOT, 'legal.js'), 'utf8'),
  'privacy.html': fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8') };
const CONTACT_NOW = (SRC['legal.js'].match(/export const CONTACT = '([^']+)'/) || [])[1] || '(none)';
const ENV = { 'index.html': 'APP_FILE', 'legal.js': 'LEGAL_FILE', 'privacy.html': 'PRIVACY_FILE' };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-legal-'));
const PORT = 8081, BASE = 'http://127.0.0.1:' + PORT;
const MID = { startISO: new Date(Date.now() - 40 * 864e5).toISOString(), pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' } };

const browser = await chromium.launch();
async function open(plan, url = '/') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(BASE) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(BASE + '/__plan', { data: plan });
  await page.goto(BASE + url); await page.waitForTimeout(1300);
  const T = s => page.evaluate(x => { const e = document.querySelector(x); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, s);
  const heads = s => page.$$eval(s + ' h4', h => h.map(x => x.textContent));
  return { ctx, page, errs, T, heads };
}

async function suite() {
  const out = {}, notes = {};
  const ok = (n, c, x = '') => { out[n] = !!c; if (!c) notes[n] = String(x).slice(0, 240); };
  const guard = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e.message).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  const P_HEADS = ['What we keep', 'Who sees it', 'Our promise', 'How long we keep it', 'Questions'];   // v1.74.0
  const T_HEADS = ['Free to play', 'Play fair', 'Scores', 'Not the NFL', 'Changes'];   // v1.74.0 Pots gone (Lee)

  await guard(async () => {
    const s = await open(MID);
    await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(300);
    await s.page.click('#subSeg [data-sub="profile"]'); await s.page.waitForTimeout(300);
    const groups = await s.page.$$eval('#pfOpt .sl-lab', l => l.map(x => x.textContent));
    ok('1 Profile has an Account group after Help', JSON.stringify(groups) === JSON.stringify(['Preferences', 'Help', 'Account']), JSON.stringify(groups));
    const acct = await s.page.evaluate(() => { const l = [...document.querySelectorAll('#pfOpt .sl-lab')].find(x => x.textContent === 'Account');
      return l ? [...l.nextElementSibling.querySelectorAll('.sl-row:not(.hide)')].map(r => r.innerText.trim()) : []; });
    ok('1 Account holds Privacy and terms, Leave, Delete, then Sign out last', JSON.stringify(acct) === JSON.stringify(['Privacy and terms', 'Leave Old Crew', 'Delete my account', 'Sign out']), JSON.stringify(acct));
    await s.page.click('#pfOpt [data-ps="legal"]'); await s.page.waitForTimeout(700);
    ok('2 the row opens the Privacy and terms sheet', await s.page.evaluate(() => document.getElementById('psLegal').classList.contains('on')));
    const ph = await s.heads('#psLegalP');
    ok('2 Privacy shows first: what we keep, who sees it, our promise, how long, questions', JSON.stringify(ph) === JSON.stringify(P_HEADS), JSON.stringify(ph));
    /* v1.86.0: the test copy keeps the stand-in; the live copy names its real address. */
    ok('2 it names the contact address', (await s.T('#psLegalP') || '').includes('Write to ' + CONTACT_NOW + '.'), await s.T('#psLegalP'));
    ok('2 Terms is hidden until asked for', await s.page.evaluate(() => getComputedStyle(document.getElementById('psLegalT2')).display === 'none'));
    await s.page.click('#psLegal [data-legal="t"]'); await s.page.waitForTimeout(200);
    const th = await s.heads('#psLegalT2');
    const sw = await s.page.evaluate(() => ({ p: getComputedStyle(document.getElementById('psLegalP')).display, t: getComputedStyle(document.getElementById('psLegalT2')).display,
      sel: [...document.querySelectorAll('#psLegal [data-legal]')].map(b => b.getAttribute('aria-selected')).join() }));
    ok('3 Terms swaps in: free to play, play fair, scores, not the NFL, changes', JSON.stringify(th) === JSON.stringify(T_HEADS) && sw.t !== 'none' && sw.p === 'none' && sw.sel === 'false,true', JSON.stringify([th, sw]));
    ok('3 it says no money goes through the app, and says nothing about pots', /No money is paid or won through the app\./.test(await s.T('#psLegalT2')) && !/pot/i.test(await s.T('#psLegalT2')));
    ok('3 v1.74.0 each part is its own box: white title, grey words right under it', await s.page.evaluate(() => { const b = document.querySelectorAll('#psLegalT2 .lg-sec'), h = b[0] && b[0].querySelector('h4'), p = b[0] && b[0].querySelector('p');
      if (b.length !== 5 || !h || !p) return false; const hs = getComputedStyle(h), ps = getComputedStyle(p), bs = getComputedStyle(b[0]);
      return hs.color === 'rgb(255, 255, 255)' && ps.color === 'rgb(161, 161, 166)' && parseFloat(hs.fontSize) === 16 && parseFloat(ps.fontSize) === 14 && parseFloat(bs.borderTopLeftRadius) >= 14 && Math.abs(p.getBoundingClientRect().top - h.getBoundingClientRect().bottom) <= 4; }));
    await s.page.click('#psLegal .ps-done'); await s.page.waitForTimeout(300);
    ok('4 Done closes it', await s.page.evaluate(() => !document.getElementById('psLegal').classList.contains('on')));
    const TX = (pg, x) => pg.evaluate(q => { const e = document.querySelector(q); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; }, x);
    const sheetP = await TX(s.page, '#psLegalP'), sheetT = await TX(s.page, '#psLegalT2');
    /* the stand-alone page says exactly the same */
    const q = await open(MID, '/privacy.html');
    ok('5 privacy.html shows the same Privacy words as the sheet', !!sheetP && sheetP.length > 200 && (await TX(q.page, '#pBody')) === sheetP, (await TX(q.page, '#pBody')) + ' || ' + sheetP);
    ok('5 and the same Terms words', !!sheetT && sheetT.length > 200 && (await TX(q.page, '#tBody')) === sheetT, (await TX(q.page, '#tBody')));
    ok('5 and a way back to the app', !!(await q.page.$('a[href="./"]')));
    ok('5 no page errors', s.errs.length === 0 && q.errs.length === 0, s.errs.concat(q.errs).join(' | '));
  });
  await guard(async () => {
    const s = await open({ ...MID, signedOut: 1 });
    const a = await s.page.evaluate(() => { const l = document.querySelector('#ob .ob-legal'); return l ? { href: l.getAttribute('href'), t: l.target, txt: l.textContent, vis: l.getBoundingClientRect().height > 0 } : null; });
    ok('6 the sign-in screen links to Privacy and terms, opening apart from the app', !!a && a.href === 'privacy.html' && a.t === '_blank' && a.txt === 'Privacy and terms' && a.vis, JSON.stringify(a));
    const fit = await s.page.evaluate(() => { const g = document.getElementById('obGo').getBoundingClientRect(); return g.bottom <= innerHeight; });
    ok('6 the send button is still on screen without scrolling', fit);
  });
  await guard(async () => {
    /* words written in to the list are shown as text */
    const s = await open(MID);
    const r = await s.page.evaluate(async () => { const L = await import('./legal.js?v=1.70.0'); return L.render([['<b>x</b>', '<img src=x onerror="window.__x=1">']]); });
    ok('7 the lists are drawn as text, never as markup', !/<b>|<img/.test(r) && /&lt;b&gt;/.test(r), r);
  });
  await guard(async () => {
    /* legal.js cannot be fetched: the sheet says so and points at the page */
    const s = await open(MID);
    await s.page.route('**/legal.js*', r => r.abort());
    await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(300);
    await s.page.click('#subSeg [data-sub="profile"]'); await s.page.waitForTimeout(300);
    await s.page.click('#pfOpt [data-ps="legal"]'); await s.page.waitForTimeout(800);
    ok('8 if the words cannot load, it says so and links to the page', /Could not load this just now/.test(await s.T('#psLegalP')) && !!(await s.page.$('#psLegalP a[href="privacy.html"]')), await s.T('#psLegalP'));
  });
  return { out, notes };
}

function serve(env = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, PORT: String(PORT), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { if (String(d).includes('ready')) resolve(p); });
    p.on('exit', c => reject(new Error('app-serve stopped, code ' + c)));
  });
}
const stop = p => new Promise(r => { p.removeAllListeners('exit'); p.on('exit', r); p.kill(); });

const MUTATIONS = [
  ['L1', 'the row opens nothing', " else if(k==='legal'){ psOpen('psLegal'); legalFill(); }", "", ['2 the row opens the Privacy and terms sheet'], 'index.html'],
  ['L2', 'Terms never swaps in', "  $('#psLegalP').classList.toggle('hide',!pr); $('#psLegalT2').classList.toggle('hide',pr);", "", ['3 Terms swaps in: free to play, play fair, scores, not the NFL, changes'], 'index.html'],
  ['L3', 'Sign out left in Help', "      <div class=\"sl-lab\">Account</div>", "      <div class=\"sl-lab\">More</div>", ['1 Profile has an Account group after Help'], 'index.html'],
  ['L4', 'no link on the sign-in screen', "<a class=\"ob-legal\" href=\"privacy.html\" target=\"_blank\" rel=\"noopener\">Privacy and terms</a>", "", ['6 the sign-in screen links to Privacy and terms, opening apart from the app'], 'index.html'],
  ['L5', 'the lists are not escaped', "<h4>${esc(h)}</h4><p>${esc(p)}</p>", "<h4>${h}</h4><p>${p}</p>", ['7 the lists are drawn as text, never as markup'], 'legal.js'],
  ['L6', 'the page drops the terms', "document.getElementById('tBody').innerHTML = render(TERMS);", "", ['5 and the same Terms words'], 'privacy.html'],
  ['L7', 'the page keeps its own copy of the words', "document.getElementById('pBody').innerHTML = render(PRIVACY);", "document.getElementById('pBody').innerHTML = '<h4>What we keep</h4><p>Your name and email.</p>';", ['5 privacy.html shows the same Privacy words as the sheet'], 'privacy.html'],
  ['L9', 'a failed load says nothing', ".catch(()=>{ LEGAL_P=null; p.innerHTML='<p>Could not load this just now.", ".catch(()=>{ LEGAL_P=null; p.innerHTML='<p>", ['8 if the words cannot load, it says so and links to the page'], 'index.html'],
  ['L10', 'the boxes are gone', "`<div class=\"lg-sec\"><h4>", "`<div><h4>", ['3 v1.74.0 each part is its own box: white title, grey words right under it'], 'legal.js'],
  ['L11', 'the title floats far above its words', ".lg-doc p{margin:3px 0 0;", ".lg-doc p{margin:14px 0 0;", ['3 v1.74.0 each part is its own box: white title, grey words right under it'], 'index.html'],
  ['L8', 'the contact address is lost', "  ['Questions', 'Write to ' + CONTACT + '.'],", "  ['Questions', 'Write to us.'],", ['2 it names the contact address'], 'legal.js'],
];

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('1. Privacy and terms, as built');
  let srv = await serve();
  const base = await suite();
  for (const [n, v] of Object.entries(base.out)) say(v, n, base.notes[n]);
  if (base.notes.__stopped) say(false, 'a block stopped early', base.notes.__stopped);
  await stop(srv);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, rep, checks, file] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      if (SRC[file].split(find).length !== 2) { say(false, `${id} ${what}: find string must match exactly once`); continue; }
      const f = path.join(TMP, file); fs.writeFileSync(f, SRC[file].replace(find, rep));
      srv = await serve({ [ENV[file]]: f }); const r = await suite(); await stop(srv);
      const missed = checks.filter(c => r.out[c] !== false);
      say(!missed.length, `${id} ${what}: caught`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} finally { await browser.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
