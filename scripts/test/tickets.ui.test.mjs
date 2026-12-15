/* v1.80.0 THE TICKETS (Lee's mockups, Dec 7 2026): the "You're in" game
   ticket at the end of the first screens, Enter league tearing the stub
   off to show the seat, the ticket on "You're in" from the League tab, the
   commissioner's invite ticket on walkthrough 1, the commissioner pass
   before the season and after it, seats that stay with each person, and
   kickoff in the phone's own clock. The real index.html at phone size,
   against the stand-in desk in app-serve.mjs.

     node scripts/test/tickets.ui.test.mjs     (NOMUT=1 skips part 2, ONLY=K1,K2 runs those breaks)

   Starts its own app-serve on port 8181. Part 2 breaks index.html on
   purpose, in a temp copy, and the named checks must go red. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-tickets-'));
const PORT = +(process.env.TIX_PORT || 8181);
const DAY = 864e5;
const J = JSON.stringify;
const U = n => 'u_' + String(n).padStart(24, '0');
const MID = { startISO: new Date(Date.now() - 9 * 7 * DAY + 2 * DAY).toISOString(), weeks: 12, playerCount: 12 };
const PUBP = { p_pub1: { name: 'Flea Flicker', ownerUid: '', public: true, races: true } };
const fresh = (o = {}) => ({ ...MID, noPool: true, follow: true, mine: { leagues: [] }, pools: { ...PUBP, p_new1: { name: 'Joes Crew', ownerUid: 'u_0' } }, ...o });
const crew = n => Array.from({ length: n }, (_, i) => ({ uid: i ? U(i) : 'u_0', name: ['Lee', 'Dana', 'Chris', 'Mike', 'Jen'][i] || 'P' + i, picked: 0, openLeft: 16, tb: false }));
const runs = (o = {}) => ({ playerCount: 5, pool: { ownerUid: 'u_0', name: 'Joes Crew', joinCode: 'JOE234' }, league: { commissioner: true, uid: 'u_0', coms: [],
  pools: [{ id: 'p_test', name: 'Joes Crew', code: 'JOE234', ownerUid: 'u_0', members: crew(5).map(p => ({ uid: p.uid, name: p.name })) }],
  progress: { games: 16, open: 16, tbOpen: true, players: crew(5) } }, ...o });

/* The seat and clock checks call the page's own functions; the page is a module, so a hook. */
const withHook = src => src.replace('function seatMs(v){', "window.__t={seatsFrom:(a,b)=>seatsFrom(a,b),gkKick:w=>gkKick(w),tkWeek:()=>tkWeek(),tz:z=>{ state.tz=z; }};\nfunction seatMs(v){");
const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(n => { try { if (n) localStorage.setItem('ps_name', n); localStorage.setItem('ps_sub', 'league'); } catch (e) {} }, o.name || '');
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(url + '/__plan', { data: plan });
  await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { navigator.clipboard.writeText = t => { window.__clip = t; return Promise.resolve(); }; });
  await page.waitForTimeout(o.wait || 1800);
  const T = sel => page.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
  const vis = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }, sel);
  const log = pre => page.evaluate(p => window.__ps.log.filter(x => x.startsWith(p)), pre);
  /* Tap through the wizard until a screen says `stop`, or it closes. */
  const until = async stop => { for (let i = 0; i < 10 && await vis('#ob'); i++) {
    if (stop && stop.test(await T('#obBody') || '')) return true;
    const sk = await page.$('#obSkip'); const go = await page.$('#obGo:not([hidden])');
    if (sk && await sk.isVisible()) await sk.click(); else if (go && await go.isVisible()) await go.click(); else break;
    await page.waitForTimeout(700); } return false; };
  return { ctx, page, errs, T, vis, log, until };
}

async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. a code join ends on "You're in", then Enter league
    const a = await open(url, fresh(), { name: 'Lee B.' });
    await a.page.fill('#obCodeIn', 'abc234'); await a.page.click('#obCodeGo'); await a.page.waitForTimeout(700);
    const got = await a.until(/one more tap/i);
    ok('1 after a code join the first screens end on "One more tap: Your ticket to Joes Crew"', got && /^ONE MORE TAP Your ticket to Joes Crew/i.test(await a.T('#obBody')), await a.T('#obBody'));
    ok('1 it is the last screen, after the intro', await a.page.evaluate(() => [...document.querySelectorAll('.ob-dot')].pop().classList.contains('on')));
    const tk = await a.T('.ob-tix .gk');
    ok('1 the ticket: ADMIT ONE, the league, who invited them, players, week, seat', /ADMIT ONE · 2026/.test(tk) && /JOES CREW/i.test(tk) && /Invited by Lee/.test(tk) && /PLAYERS 4 WEEK \d+ SEAT 4/.test(tk), tk);
    ok('1 the stub is their seat, out of the seats there are', /^YOUR SEAT 4 OF 40$/.test(await a.T('.ob-tix .gk-stub')), await a.T('.ob-tix .gk-stub'));
    ok('1 the kickoff line is the week\'s first game', /^[A-Z]{3} [A-Z]{3} \d{1,2} · \d{1,2}:\d\d [AP]M$/.test(await a.T('.ob-tix .gk-date') || ''), await a.T('.ob-tix .gk-date'));
    ok('1 the button says Enter league', /^enter league$/i.test(await a.T('#obGo')), await a.T('#obGo'));
    await a.page.click('#obGo'); await a.page.waitForTimeout(900);
    ok('1 Enter league tears the stub off and stays on the screen', await a.page.evaluate(() => { const g = document.querySelector('.ob-tix .gk'); return !!g && g.classList.contains('torn') && !!g.querySelector('.gk-stub').style.clipPath; }));
    ok('1 then: "Your seat is saved. Welcome to Joes Crew, Lee B." (no double dot)', /^YOUR SEAT IS SAVED Welcome to Joes Crew, Lee B\./i.test(await a.T('#obBody')) && !/B\.\./.test(await a.T('#obBody')), await a.T('#obBody'));
    ok('1 and the button is Make my picks', /^make my picks$/i.test(await a.T('#obGo')), await a.T('#obGo'));
    await a.page.click('#obGo'); await a.page.waitForTimeout(1500);
    ok('1 Make my picks opens the app on Picks', !(await a.vis('#ob')) && await a.page.evaluate(() => document.body.dataset.tab === 'picks'));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. no ticket when there is nothing new
    const a = await open(url, fresh({ lastJoin: { already: true } }));
    await a.page.fill('#obCodeIn', 'abc234'); await a.page.click('#obCodeGo'); await a.page.waitForTimeout(700);
    ok('2 a code for a league they were already in: no ticket screen', !(await a.until(/one more tap/i)));
    await a.ctx.close();
    const b = await open(url, fresh());
    await b.page.click('#ooPub'); await b.page.waitForTimeout(500);
    ok('2 a public pool keeps its own "You\'re in", no ticket screen', !(await b.until(/one more tap/i)));
    await b.ctx.close();
    const c = await open(url, fresh({ lastJoin: { seat: null, by: '' } }), { name: 'Ann' });
    await c.page.fill('#obCodeIn', 'abc234'); await c.page.click('#obCodeGo'); await c.page.waitForTimeout(700);
    await c.until(/one more tap/i);
    const t = await c.T('.ob-tix .gk') || '';
    ok('2 an older desk with no seat or inviter: the phone works the seat out, no "Invited by"', /SEAT \d+/.test(t) && !/Invited by/.test(t) && /^YOUR SEAT \d+ OF 40$/.test(await c.T('.ob-tix .gk-stub')), t);
  });

  await block(async () => { // 3. "You're in" from the League tab
    const plan = { ...MID, pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' }, mine: { leagues: [{ id: 'p_test', name: 'Old Crew', players: 5 }],
      codes: { SUN234: { poolId: 'p_new', name: 'Westside', players: 9, seat: 9, by: 'Coach Kenneth Ramirez', seats: 40 }, OLD999: { poolId: 'p_x', name: 'Again', already: true, seat: 3 } } } };
    const a = await open(url, plan);
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(600);
    await a.page.click('#myOpt [data-pl="joinopen"]'); await a.page.waitForTimeout(250);
    await a.page.fill('#jnCode', 'SUN234'); await a.page.click('#jnGo'); await a.page.waitForTimeout(700);
    const t = await a.T('#jnSheet .gk');
    ok('3 the sheet carries the game ticket with the new seat', /WESTSIDE/i.test(t || '') && /SEAT 9/.test(t || '') && /YOUR SEAT 9 OF 40/.test(await a.T('#jnSheet .gk-stub') || ''), t);
    ok('3 a long inviter name is shortened to first name and last initial', /Invited by Coach R\./.test(t || ''), t);
    ok('3 Stay here and Switch are still there', await a.vis('#jnStay') && await a.vis('#jnSwitch'));
    await a.page.click('#jnStay'); await a.page.waitForTimeout(300);
    await a.page.click('#myOpt [data-pl="joinopen"]'); await a.page.waitForTimeout(250);
    await a.page.fill('#jnCode', 'OLD999'); await a.page.click('#jnGo'); await a.page.waitForTimeout(700);
    ok('3 already in: no ticket', !(await a.page.$('#jnSheet .gk')) || !(await a.vis('#jnSheet .gk')), await a.T('#jnSheet'));
  });

  await block(async () => { // 4. the commissioner's invite ticket on walkthrough 1
    const a = await open(url, fresh({ league: { commissioner: true, uid: 'u_0', pools: [] } }), { name: 'Lee', wait: 2400 });
    await a.page.click('#obCwGo'); await a.page.waitForTimeout(250);
    await a.page.fill('#obLgName', 'Joes Crew'); await a.page.press('#obLgName', 'Enter'); await a.page.waitForTimeout(1200);
    ok('4 walkthrough 1 shows the game ticket with the join code and Copy invite link', /JOES CREW/i.test(await a.T('.ob-cw .gk') || '') && /^JOIN CODE NEW231$/.test(await a.T('.ob-cw .gk [data-gkc="code"]') || '') && /^COPY INVITE LINK$/i.test(await a.T('.ob-cw .gk [data-gkc="link"]') || ''), await a.T('.ob-cw .gk'));
    await a.page.click('.ob-cw .gk [data-gkc="link"]'); await a.page.waitForTimeout(300);
    ok('4 Copy invite link copies one message: who, the league, the code and the link', /^Lee invited you to Joes Crew on Weekly NFL Pick'em\. Join code NEW231\. http\S+\?join=NEW231$/.test(await a.page.evaluate(() => window.__clip) || '') && /^LINK COPIED$/i.test(await a.T('.ob-cw .gk [data-gkc="link"]')), await a.page.evaluate(() => window.__clip));
    await a.page.click('.ob-cw .gk [data-gkc="code"]'); await a.page.waitForTimeout(300);
    ok('4 the code copies just the code, and only one stays marked copied', (await a.page.evaluate(() => window.__clip)) === 'NEW231' && /^CODE COPIED NEW231$/.test(await a.T('.ob-cw .gk [data-gkc="code"]')) && /^COPY INVITE LINK$/i.test(await a.T('.ob-cw .gk [data-gkc="link"]')), await a.T('.ob-cw .gk-stub'));
    ok('4 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 5. the commissioner pass before the season, and after it
    const a = await open(url, { ...runs(), weeks: 18 });
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(900);
    ok('5 before Week 1: the pass counts down to Week 1', /^Week 1 · first lock in (\d+d \d+h|\d+h \d+m|\d+m)$/.test(await a.T('#tkOpt .gk-inv') || ''), await a.T('#tkOpt .gk-inv'));
    await a.ctx.close();
    const b = await open(url, { ...runs(), startISO: new Date(Date.now() - 20 * 7 * DAY).toISOString(), weeks: 18 });
    await b.page.click('.tab[data-tab="settings"]'); await b.page.waitForTimeout(900);
    const t = await b.T('#tkOpt .gk') || '';
    ok('5 the season over: "2026 season · complete", players, weeks and the champion', /2026 season · complete/.test(t) && /PLAYERS 5 WEEKS 18 CHAMPION \S/.test(t) && !/CHAMPION –/.test(t), t);
    ok('5 and when the next one opens', /NEXT SEASON OPENS IN SEPTEMBER/.test(t), t);
    ok('5 no counts and no clock after the season', !(await b.page.$('#tkOpt [data-tk]')) && !(await b.page.$('#tkCd')));
  });

  await block(async () => { // 6. seats, and the clock
    const a = await open(url, { ...MID, pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' } });
    const s = await a.page.evaluate(() => {
      const ms = [{ uid: 'a', joinedAt: { seconds: 300 } }, { uid: 'b', joinedAt: { seconds: 100 } }, { uid: 'c', joinedAt: { seconds: 200 } }, { uid: 'd', joinedAt: { seconds: 50 } }];
      const f = window.__t.seatsFrom; return [f(ms, {}), f(ms, { a: 1, c: 7, x: 2 }), f(ms.filter(m => m.uid !== 'd'), { a: 1, b: 2, c: 3, d: 4 })];
    });
    ok('6 seats by the order people joined', J(s[0]) === J({ d: 1, b: 2, c: 3, a: 4 }), J(s[0]));
    ok('6 seats on the league record win; the rest fill the lowest free seats', J(s[1]) === J({ a: 1, c: 7, d: 2, b: 3 }), J(s[1]));
    ok('6 someone leaving moves nobody', J(s[2]) === J({ a: 1, b: 2, c: 3 }), J(s[2]));
    const k = await a.page.evaluate(() => { const t = window.__t, w = t.tkWeek(); t.tz('America/New_York'); const ny = t.gkKick(w); t.tz('America/Los_Angeles'); const la = t.gkKick(w); return [ny, la]; });
    const h = x => { const m = /(\d{1,2}):(\d\d) ([AP])M$/.exec(x || ''); return m ? ((+m[1] % 12) + (m[3] === 'P' ? 12 : 0)) * 60 + +m[2] : NaN; };
    ok('6 kickoff is in the phone\'s own clock: three hours earlier on the West Coast', ((h(k[0]) - h(k[1]) + 1440) % 1440) === 180, J(k));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['K1', 'no ticket after a code join', "      try{ OB_TIX=obTixFrom(PS.lastJoin); }catch(_){ OB_TIX=null; }", "", ['1 after a code join the first screens end on "One more tap: Your ticket to Joes Crew"']],
  ['K2', 'a ticket for a league they were already in', "  if(!j||!j.poolId||j.already)return null;", "  if(!j||!j.poolId)return null;", ['2 a code for a league they were already in: no ticket screen']],
  ['K3', 'Enter league goes straight on', "      if(!OB_TIX||OB_TIX.torn)return true;", "      return true;", ['1 Enter league tears the stub off and stays on the screen', '1 and the button is Make my picks']],
  ['K4', 'the seat is not on the stub', "gkT('gk-seat',esc(o.seat||'–'))", "gkT('gk-seat','')", ['1 the stub is their seat, out of the seats there are']],
  ['K5', 'inviter names are not shortened', "function gkShort(n){ n=String(n||'').trim(); if(n.length<=16)return n;", "function gkShort(n){ n=String(n||'').trim(); return n;", ['3 a long inviter name is shortened to first name and last initial']],
  ['K6', 'the League-tab join has no ticket', "    ${!r.already&&r.seat?gkA(", "    ${0?gkA(", ['3 the sheet carries the game ticket with the new seat']],
  ['K7', 'the invite copies only the code', "  const ok=await plCopyText(link?gkInvite(z.dataset.by,z.dataset.lg,code):code);", "  const ok=await plCopyText(code);", ['4 Copy invite link copies one message: who, the league, the code and the link']],
  ['K8', 'both stay marked copied', "  if(g)g.querySelectorAll('[data-gkc].done').forEach(x=>{ x.classList.remove('done'); gkLab(x,x.dataset.l); });", "", ['4 the code copies just the code, and only one stays marked copied']],
  ['K9', 'the season never ends', "  const ks=Object.keys(WEEKS); if(ks.length<18)return false;\n  return ks.every(", "  const ks=Object.keys(WEEKS); return false;\n  return ks.every(", ['5 the season over: "2026 season · complete", players, weeks and the champion']],
  ['K10', 'seats from the list order, not the join order', "  const rest=members.filter(m=>!out[m.uid]).sort((a,b)=>(seatMs(a.joinedAt)-seatMs(b.joinedAt))||String(a.uid).localeCompare(String(b.uid)));", "  const rest=members.filter(m=>!out[m.uid]);", ['6 seats by the order people joined']],
  ['K11', 'seats on the league record ignored', "const s=Number.isInteger(m0[m.uid])&&m0[m.uid]>0?m0[m.uid]:0;", "const s=0;", ['6 seats on the league record win; the rest fill the lowest free seats']],
  ['K12', 'kickoff always in Eastern time', "  try{ const d=new Date(g.kick), tz=TZ();", "  try{ const d=new Date(g.kick), tz='America/New_York';", ['6 kickoff is in the phone\'s own clock: three hours earlier on the West Coast']],
  ['K14', 'no seat when the desk does not say', "seat:t.seat||mySeat(),", "seat:t.seat,", ['2 an older desk with no seat or inviter: the phone works the seat out, no "Invited by"']],
  ['K13', 'the name keeps its dot', "      const first=String(obName||'').trim().replace(/\\.$/,'');\n      const k=$('#tixK')", "      const first=String(obName||'').trim();\n      const k=$('#tixK')", ['1 then: "Your seat is saved. Welcome to Joes Crew, Lee B." (no double dot)']],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, withHook(SRC));
  let srv = await serve(f0, PORT);
  console.log('1. The tickets, as they are');
  const res0 = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(res0.out)) say(g, n, res0.notes[n] || '');
  if (res0.notes.__stopped) say(false, 'every block ran to the end', res0.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (process.env.ONLY && !process.env.ONLY.split(',').includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const unknown = expect.filter(x => !(x in res0.out));
      if (unknown.length) { say(false, `${id} ${what}`, 'names a check that does not exist: ' + unknown.join(' | ')); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, withHook(SRC.replace(find, replace)));
      srv = await serve(f, PORT);
      const res = (await suite('http://127.0.0.1:' + PORT)).out; srv.kill();
      const missed = expect.filter(x => res[x] !== false);
      say(!missed.length, `${id} ${what}: caught by ${expect.length} named check${expect.length > 1 ? 's' : ''}`, 'NOT caught by: ' + missed.join(' | '));
    }
  }
} catch (e) { fail++; console.log('\nSTOPPED: ' + String(e && e.stack || e)); }
finally { await browser.close(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
