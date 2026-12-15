/* v1.71.0 REPORT A PROBLEM OR A NAME, ON THE PHONE (Fable's list n19, slice 2).

   Profile, Help: "Report a problem or a name" opens a sheet. Something is
   not working needs a note; a player's name picks from this league's other
   players; a league's name names this league. It sends the kind, the
   league, the player, the note, the app version and the phone type. The
   desk's half (who may report, the names it looks up itself, five an hour,
   the email) is graded in league.test.mjs, "report:".

     node scripts/test/report.ui.test.mjs      (NOMUT=1 skips part 2, ONLY=R1,R2 runs chosen breaks)

   Starts its own app-serve on port 8087. */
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
const ENV = { 'index.html': 'APP_FILE', 'legal.js': 'LEGAL_FILE', 'privacy.html': 'PRIVACY_FILE' };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-report-'));
const PORT = 8087, BASE = 'http://127.0.0.1:' + PORT;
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
  const go = async s => { await s.page.click('.tab[data-tab="settings"]'); await s.page.waitForTimeout(300);
    await s.page.click('#subSeg [data-sub="profile"]'); await s.page.waitForTimeout(300);
    await s.page.click('#pfOpt [data-ps="report"]'); await s.page.waitForTimeout(350); };
  const sent = s => s.page.evaluate(() => window.__reports || []);
  const on = s => s.page.evaluate(() => document.getElementById('psReport').classList.contains('on'));
  const PLAN = { ...MID, members: ['Lee', 'Zoe', '<b>Bo</b>', 'Ana', 'Coach K'] };

  await guard(async () => {
    const s = await open(PLAN);
    await go(s);
    ok('1 the Help row opens the Report sheet, on "Something is not working"', await on(s) && (await s.T('#psReport [data-rk].on')) === 'Something is not working' && (await s.T('#rpNoteL')) === 'What happened?');
    ok('1 no player list until a player is the subject', await s.page.evaluate(() => getComputedStyle(document.getElementById('rpWhoBox')).display === 'none'));
    await s.page.click('#rpSend'); await s.page.waitForTimeout(250);
    ok('2 an empty problem is not sent, and it says why', /Say what is not working first\./.test(await s.T('#rpMsg')) && (await sent(s)).length === 0, await s.T('#rpMsg'));
    await s.page.fill('#rpNote', 'The Grid froze on week 7'); await s.page.click('#rpSend'); await s.page.waitForTimeout(600);
    const r = (await sent(s))[0] || {};
    const ver = await s.page.getAttribute('meta[name="app-version"]', 'content');
    ok('3 a problem goes with its note, this league, the app version and the phone type', r.kind === 'bug' && r.note === 'The Grid froze on week 7' && r.pool === 'p_test' && r.target === '' && r.version === ver
      && /^(iPhone|iPad|Android|Mac|Windows|Other), (Edge|Chrome|Firefox|Safari|Browser), (Home Screen|browser)$/.test(r.device), JSON.stringify(r));
    ok('3 then the sheet closes and says thank you', !(await on(s)) && /Report sent\. Thank you\./.test(await s.T('#toast')), await s.T('#toast'));
    await s.page.click('#pfOpt [data-ps="report"]'); await s.page.waitForTimeout(350);
    ok('4 opening it again starts fresh', (await s.T('#psReport [data-rk].on')) === 'Something is not working' && (await s.page.inputValue('#rpNote')) === '');
    await s.page.click('#psReport [data-rk="player"]'); await s.page.waitForTimeout(150);
    const opts = await s.page.$$eval('#rpWho option', o => o.map(x => x.textContent));
    ok("5 a player's name: everyone else in the league, by name, never you", JSON.stringify(opts) === JSON.stringify(['<b>Bo</b>', 'Ana', 'Coach K', 'Zoe']), JSON.stringify(opts));
    ok('5 names in the list are text, never markup', await s.page.evaluate(() => !document.querySelector('#rpWho b')));
    ok('5 the note is optional for a name', (await s.T('#rpNoteL')) === 'Anything to add? (optional)');
    await s.page.selectOption('#rpWho', { label: 'Coach K' }); await s.page.click('#rpSend'); await s.page.waitForTimeout(600);
    const r2 = (await sent(s))[1] || {};
    ok('5 it sends that player, with no note needed', r2.kind === 'player' && /^u_\d+$/.test(r2.target) && r2.note === '', JSON.stringify(r2));
    await s.page.click('#pfOpt [data-ps="report"]'); await s.page.waitForTimeout(350);
    await s.page.click('#psReport [data-rk="league"]'); await s.page.waitForTimeout(150);
    ok("6 a league's name shows this league", (await s.T('#rpLg')) === 'Old Crew', await s.T('#rpLg'));
    await s.page.click('#rpSend'); await s.page.waitForTimeout(600);
    const r3 = (await sent(s))[2] || {};
    ok('6 and sends it with no player', r3.kind === 'league' && r3.target === '' && r3.pool === 'p_test', JSON.stringify(r3));
    ok('6 no page errors', s.errs.length === 0, s.errs.join(' | '));
  });
  await guard(async () => {
    const s = await open({ ...PLAN, failReport: 'too_many' });
    await go(s);
    await s.page.fill('#rpNote', 'again'); await s.page.click('#rpSend'); await s.page.waitForTimeout(600);
    ok('7 a refused report says so, keeps the sheet open, and the button is ready again', await on(s) && /Try again in an hour/.test(await s.T('#rpMsg')) && await s.page.isEnabled('#rpSend') && (await s.T('#rpSend')) === 'Send report', await s.T('#rpMsg'));
    ok('7 and the note is still there to send later', (await s.page.inputValue('#rpNote')) === 'again');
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
  ['R1', 'the row opens nothing', " else if(k==='report'){ rpReset(); psOpen('psReport'); }", "", ['1 the Help row opens the Report sheet, on "Something is not working"'], 'index.html'],
  ['R2', 'an empty problem is sent', "  if(RP.kind==='bug'&&!note){ say('Say what is not working first.'); return; }", "", ['2 an empty problem is not sent, and it says why'], 'index.html'],
  ['R3', 'you are in your own list', ".filter(p=>p&&p!==ME&&/^u_/.test(p))", ".filter(p=>p&&/^u_/.test(p))", ["5 a player's name: everyone else in the league, by name, never you"], 'index.html'],
  ['R4', 'names go in as markup', "`<option value=\"${esc(u)}\">${esc(n)}</option>`", "`<option value=\"${esc(u)}\">${n}</option>`", ['5 names in the list are text, never markup'], 'index.html'],
  ['R5', 'a refusal closes the sheet', "  }catch(err){ say(err&&err.message||'That did not send. Please try again.'); }", "  }catch(err){ psClose(); }", ['7 a refused report says so, keeps the sheet open, and the button is ready again'], 'index.html'],
  ['R6', 'no app version', "pool:PS.poolId||'',target,note,version:ver,", "pool:PS.poolId||'',target,note,version:'',", ['3 a problem goes with its note, this league, the app version and the phone type'], 'index.html'],
  ['R7', 'the sheet keeps the last report', " else if(k==='report'){ rpReset(); psOpen('psReport'); }", " else if(k==='report'){ psOpen('psReport'); }", ['4 opening it again starts fresh'], 'index.html'],
  ['R8', 'the busy button never comes back', "  finally{ RP.busy=false; b.disabled=false; b.textContent='Send report'; }", "  finally{ }", ['7 a refused report says so, keeps the sheet open, and the button is ready again'], 'index.html'],
];

let pass = 0, fail = 0;
const say = (g, n, x = '') => { if (g) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? '  <- ' + x : '')); } };
try {
  console.log('1. Report, as built');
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
