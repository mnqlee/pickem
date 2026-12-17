/* SWITCHING LEAGUES (v1.55.1). Lee's video, Nov 18 2026: after "Switch
   to this league" the strip showed the old league's player count with no
   Commish tag, the app landed on Picks, and the ticket arrived half built
   ("COUNTING PICKS") and then filled in. This watches the whole switch
   frame by frame, against a stand-in desk that really changes league
   (app-serve's `multi`) and answers at phone speed.

     node scripts/test/switch.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8088 (SWITCH_PORT to change). Part 2
   breaks index.html on purpose, in a temp copy, and the named checks must
   go red. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-switch-'));
const PORT = +(process.env.SWITCH_PORT || 8088);
const U = n => 'u_' + String(n).padStart(24, '0');
const ME = 'u_0';
const many = n => Array.from({ length: n }, (_, i) => ({ uid: i ? U(i) : ME, name: i ? 'Player ' + i : 'Lee', picked: 0, openLeft: 14, tb: false }));
const plan = (o = {}) => ({ multi: true, openFails: !!o.openFails, startISO: new Date(Date.now() - 40 * 864e5).toISOString(),
  delay: { getMembers: 700, getAllWeeks: 700, signInWithToken: 400, leagueProgress: 600, leagueMe: 500, ...(o.delay || {}) },
  league: { owner: true, commissioner: true, uid: ME, coms: [],
    pools: [{ id: 'p_test', name: 'Old Crew', code: 'OLD234', ownerUid: ME, members: [{ uid: ME, name: 'Lee' }], unknownSize: !!o.unknownSize },
            { id: 'P9', name: 'Joes Crew', code: 'JOE234', ownerUid: ME, members: [{ uid: ME, name: 'Lee' }, { uid: U(5), name: 'Bob' }] }],
    progress: { games: 14, open: 14, tbOpen: true, players: o.players || many(1) } } });

const browser = await chromium.launch();
async function open(base, p, start = 'P9') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(s => { if (!sessionStorage.getItem('__seed')) { sessionStorage.setItem('__seed', '1');
    localStorage.setItem('ps_pool', s); localStorage.setItem('ps_onboarded', '1'); } }, start);
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.request.post(base + '/__plan', { data: p });
  await page.goto(base + '/'); await page.waitForTimeout(3200);
  await page.click('.tab[data-tab="settings"]'); await page.waitForTimeout(2200);
  return { ctx, page, errs };
}
const look = page => page.evaluate(() => {
  const q = s => document.querySelector(s);
  const vis = e => !!e && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  const cover = [...document.querySelectorAll('#boot,.boot,#loading')].some(vis);
  const tk = q('#tkOpt'), st = q('#lgStrip');
  /* v1.86.5 the player count left the strip's text (Fable's B3); it is still in its spoken label, read here with the text */
  return { strip: st && vis(st) ? (st.innerText + ' | ' + (st.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim() : '', tab: (q('.tab[aria-selected="true"]') || {}).dataset?.tab || '',
    sub: (q('#settingsBox') || {}).dataset?.sub || '', cover,
    tk: tk && vis(tk) ? { h: Math.round(tk.querySelector('.gk') ? tk.querySelector('.gk').getBoundingClientRect().height : 0),
      /* v1.80.0 the commissioner pass: the week is in the lock line, and
         the old "N PLAYERS · M LOCKED IN" line is rebuilt from the counts. */
      wk: (((tk.querySelector('.gk-inv') || {}).innerText || '').match(/Week \d+/i) || [''])[0].toUpperCase(),
      sub: (() => { const g = tk.querySelector('.gk'); if (!g) return ''; if (g.classList.contains('gk-wait')) return 'COUNTING PICKS';
        const n = [...g.querySelectorAll('.gk-sbtn .gk-v .u')].map(x => parseInt(x.innerText, 10) || 0); return (n[0] + n[1] + n[2]) + ' PLAYERS · ' + n[0] + ' LOCKED IN'; })() } : null };
});
async function watch(page, ms = 4500) {
  const out = []; const t0 = Date.now(); let last = '';
  while (Date.now() - t0 < ms) {
    try { const f = await look(page); const s = JSON.stringify(f); if (s !== last) { out.push({ t: Date.now() - t0, ...f }); last = s; } } catch (e) {}
    await page.waitForTimeout(50);
  }
  return out;
}
/* v1.66.0 Switch sits behind the league's chevron: open that league, then tap it.
   v1.78.0 the row itself (in Your leagues) opens the tools. */
const tapSwitch = async (page, name) => {
  await page.evaluate(n => { const r = [...document.querySelectorAll('#myOpt .yl-row[data-act="more"]')].find(x => x.innerText.includes(n));
    if (r && r.getAttribute('aria-expanded') === 'false') r.click(); }, name);
  await page.waitForTimeout(120);
  await page.evaluate(n => { const r = [...document.querySelectorAll('#myOpt .yl-row[data-act="more"]')].find(x => x.innerText.includes(n));
    const acts = r && r.nextElementSibling && r.nextElementSibling.classList.contains('mg-acts') ? r.nextElementSibling : null;
    const b = (acts && acts.querySelector('[data-act="open"]')) || document.querySelector('#myOpt [data-act="open"]'); b.click(); }, name);
};
const brief = fr => fr.map(f => `${f.t}ms ${f.cover ? 'COVER ' : ''}${f.tab}/${f.sub} [${f.strip}] ${f.tk ? f.tk.wk + ' ' + f.tk.sub + ' h' + f.tk.h : '-'}`).join(' ; ').slice(0, 900);

async function suite(base) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 400); };
  const block = async fn => { try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };

  await block(async () => { // 1. a first switch, and a switch back
    const a = await open(base, plan());
    await tapSwitch(a.page, 'Old Crew');
    const one = await watch(a.page);
    const fin = one[one.length - 1];
    const named = one.filter(f => /OLD CREW/i.test(f.strip));
    ok('1 the strip never shows the other league\'s player count', named.length && named.every(f => /\b1 PLAYER(?!S)/i.test(f.strip) || !/PLAYER/i.test(f.strip)) && !one.some(f => /JOES CREW/i.test(f.strip) && f.t > 900), brief(one));
    ok('1 the Commish tag is there from the first frame the new name is', named.length && named.every(f => /COMMISH/i.test(f.strip)), brief(one));
    ok('1 it lands back on the League tab, League section', fin && fin.tab === 'settings' && fin.sub === 'league', brief(one));
    const shown = one.filter(f => !f.cover && f.tab === 'settings' && f.t > 900);
    ok('1 once the app is on screen the ticket is whole: never half built, never resized', shown.length && fin.tk && shown.every(f => f.tk && f.tk.h === fin.tk.h && !/COUNTING/.test(f.tk.sub)), brief(one));
    ok('1 the ticket never shows a different week first', shown.length && shown.every(f => f.tk && f.tk.wk === fin.tk.wk), brief(one));
    const kept = await a.page.evaluate(() => { const r = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return 'bad'; } };
      return { cur: (r('ps_snap') || {}).pool || null, old: (r('ps_snap_P9') || {}).pool || null, oldN: ((r('ps_snap_P9') || {}).players || []).length, curN: ((r('ps_snap') || {}).players || []).length }; });
    ok('1 each league\'s last screen is kept under its own name', kept.cur === 'p_test' && kept.old === 'P9' && kept.oldN === 2 && kept.curN === 1, JSON.stringify(kept));

    await a.page.waitForTimeout(800);
    await tapSwitch(a.page, 'Joes Crew');
    const two = await watch(a.page, 3500);
    const back = two.findIndex(f => /JOES CREW/i.test(f.strip) && f.t > 300);
    const after = back >= 0 ? two.slice(back) : [];
    const end = two[two.length - 1];
    ok('2 switching to a league opened before is instant: no loading cover', after.length && !after.some(f => f.cover), brief(two));
    ok('2 and the first frame is already complete', after.length && /2 PLAYERS/i.test(after[0].strip) && /COMMISH/i.test(after[0].strip)
      && after[0].tab === 'settings' && after[0].tk && after[0].tk.h === end.tk.h && after[0].tk.wk === end.tk.wk, brief(two));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 3. a slow desk: the waiting ticket keeps its size
    const a = await open(base, plan({ delay: { leagueProgress: 4000 } }));
    await a.page.evaluate(() => { for (const k of Object.keys(localStorage)) if (/^ps_tk_/.test(k)) localStorage.removeItem(k); });
    await a.page.reload(); await a.page.waitForTimeout(150);
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(2300);
    const w = await look(a.page);
    await a.page.waitForTimeout(4500);
    const d = await look(a.page);
    ok('3 while counting, the ticket is already its full size', w.tk && /COUNTING/.test(w.tk.sub) && d.tk && !/COUNTING/.test(d.tk.sub) && w.tk.h === d.tk.h, JSON.stringify([w.tk, d.tk]));
  });

  await block(async () => { // 6. reopening the app on League: the last counts at once
    const a = await open(base, plan());
    await a.page.request.post(base + '/__plan', { data: plan({ delay: { leagueProgress: 5000 } }) });
    await a.page.reload(); await a.page.waitForTimeout(120);
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(300);
    const f = await look(a.page);
    ok('6 reopening on League shows the last counts at once, not "counting"', f.tk && !/COUNTING/.test(f.tk.sub) && /LOCKED IN/.test(f.tk.sub), JSON.stringify(f));
  });

  await block(async () => { // 7. somebody else's kept copy on this phone
    const a = await open(base, plan());
    await a.page.evaluate(() => { const d = JSON.parse(localStorage.getItem('ps_snap')); d.pool = 'p_test'; d.uid = 'u_9';
      d.players = ['u_9', 'u_8', 'u_7', 'u_6', 'u_5']; localStorage.setItem('ps_snap_p_test', JSON.stringify(d));
      localStorage.setItem('ps_tk_p_test', JSON.stringify({ uid: 'u_9', wk: 7, at: Date.now(), d: { week: 7, games: 14, open: 14, players: [9, 8, 7, 6, 5].map(i => ({ uid: 'u_' + i, name: 'Somebody Else ' + i, picked: 0, openLeft: 14 })) } })); });
    await a.page.request.post(base + '/__plan', { data: plan({ delay: { leagueProgress: 3000 } }) });
    await tapSwitch(a.page, 'Old Crew');
    const fr = await watch(a.page, 3000);
    const snapUid = await a.page.evaluate(() => (JSON.parse(localStorage.getItem('ps_snap') || '{}') || {}).uid || null);
    ok('7 another person\'s kept screen of a league is never shown', !fr.some(f => /5 PLAYERS/i.test(f.strip)) && snapUid !== 'u_9', brief(fr) + ' snap uid ' + snapUid);
  });

  await block(async () => { // 7b. somebody else's kept counts for the league open now
    const a = await open(base, plan());
    await a.page.evaluate(() => localStorage.setItem('ps_tk_P9', JSON.stringify({ uid: 'u_9', wk: 7, at: Date.now(),
      d: { week: 7, games: 14, open: 14, players: [9, 8, 7, 6, 5].map(i => ({ uid: 'u_' + i, name: 'Somebody Else ' + i, picked: 0, openLeft: 14 })) } })));
    await a.page.request.post(base + '/__plan', { data: plan({ delay: { leagueProgress: 5000 } }) });
    await a.page.reload(); await a.page.waitForTimeout(120);
    await a.page.click('.tab[data-tab="settings"]');
    const fr = await watch(a.page, 2500);
    ok('7 nor another person\'s kept counts', fr.length && !fr.some(f => f.tk && /5 PLAYERS/.test(f.tk.sub)), brief(fr));
  });

  await block(async () => { // 8. a league whose size the desk did not send
    const a = await open(base, plan({ unknownSize: true }));
    await tapSwitch(a.page, 'Old Crew');
    const fr = await watch(a.page, 3500);
    ok('8 an unknown size is not shown as 0 players', !fr.some(f => /0 PLAYERS/i.test(f.strip)) && /1 PLAYER/i.test(fr[fr.length - 1].strip), brief(fr));
  });

  await block(async () => { // 9. kept counts that cannot be refreshed
    const a = await open(base, plan());
    const p2 = plan(); p2.league.fail = { leagueProgress: 'try_again' };
    await a.page.request.post(base + '/__plan', { data: p2 });
    await a.page.reload(); await a.page.waitForTimeout(150);
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(3500);
    ok('9 kept counts that could not be refreshed say they are from earlier', await a.page.evaluate(() => { const n = document.getElementById('tkOld');
      return !!n && n.getBoundingClientRect().height > 0 && /from earlier/.test(n.innerText) && /LOCKED IN/.test(document.querySelector('#tkOpt .gk-stats').innerText) && !document.querySelector('#tkOpt .gk-wait'); }));
  });

  await block(async () => { // 10. the phone will not take the switch
    const a = await open(base, plan({ openFails: true }));
    await tapSwitch(a.page, 'Old Crew'); await a.page.waitForTimeout(2500);
    const s = await a.page.evaluate(() => ({ strip: document.getElementById('lgStrip').innerText.replace(/\s+/g, ' '),
      btn: [...document.querySelectorAll('#myOpt [data-act="open"]')].map(b => b.disabled + ':' + b.textContent.trim()), toast: document.body.innerText.includes('Could not switch leagues') }));
    ok('10 a switch the phone refuses leaves the league as it was and the button ready again', /JOES CREW/i.test(s.strip) && s.btn.length && s.btn.every(b => b === 'false:Switch to this league') && s.toast, JSON.stringify(s));
    ok('10 and nothing breaks', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 4. See names
    const a = await open(base, plan());
    await a.page.click('#tkOpt [data-tk="out"]'); await a.page.waitForTimeout(400);
    const s = await a.page.evaluate(() => { const b = document.getElementById('tkTitle'), f = document.getElementById('tkFind');
      const t1 = b.querySelector('.t1'), t2 = b.querySelector('.t2'), sh = document.getElementById('tkSheet'), d = document.getElementById('tkDone');
      const ink = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
      const r1 = ink(t1), r2 = ink(t2), rs = sh.getBoundingClientRect(), rd = d.getBoundingClientRect();
      const mid = x => x.left + x.width / 2, c = rs.left + rs.width / 2;
      const hit = document.elementFromPoint(mid(rd), rd.top + rd.height / 2);
      return { text: b.innerText.replace(/\s+/g, ' ').trim(), stacked: r2.top >= r1.bottom - 1, centred: Math.abs(mid(r1) - c) < 3 && Math.abs(mid(r2) - c) < 3,
        w1: getComputedStyle(t1).fontWeight, w2: getComputedStyle(t2).fontWeight, cut: b.scrollWidth > b.clientWidth + 1,
        apart: (() => { const p = { left: rd.left + 8, right: rd.right - 8, top: rd.top + 5, bottom: rd.bottom - 5 };
          const meets = r => p.left < r.right && r.left < p.right && p.top < r.bottom && r.top < p.bottom;
          return p.right <= rs.right && !meets(r1) && !meets(r2); })(), tappable: !!hit && (hit === d || d.contains(hit)),
        pill: getComputedStyle(d, '::before').content, search: f.getBoundingClientRect().height > 0 }; });
    ok('4 the sheet title: "Haven\'t started" bold, "Week 7" below in normal weight, both centered, nothing cut', s.text === "Haven't started Week 7" && s.stacked && s.centred
      && +s.w1 >= 800 && +s.w2 <= 500 && !s.cut, JSON.stringify(s));
    ok('4 Done is a pill in the corner, clear of the title, and the pill itself takes the tap', /Done/.test(s.pill) && s.apart && s.tappable, JSON.stringify(s));
    ok('4 no search box for a small league', !s.search, JSON.stringify(s));
    const b = await open(base, plan({ players: many(14) }));
    await b.page.click('#tkOpt [data-tk="out"]'); await b.page.waitForTimeout(400);
    ok('4 a search box once there are enough names to need one', await b.page.evaluate(() => document.getElementById('tkFind').getBoundingClientRect().height > 0));
  });

  await block(async () => { // 5. signing out
    const a = await open(base, plan());
    await tapSwitch(a.page, 'Old Crew'); await a.page.waitForTimeout(3500);
    const before = await a.page.evaluate(() => Object.keys(localStorage).filter(k => /^ps_(snap|tk|pinfo)_/.test(k)).length);
    a.page.on('dialog', d => d.accept());
    await a.page.click('#subSeg [data-sub="profile"]'); await a.page.waitForTimeout(200);
    await a.page.click('#logout'); await a.page.waitForTimeout(1800);
    const left = await a.page.evaluate(() => Object.keys(localStorage).filter(k => /^ps_(snap|tk|pinfo)_/.test(k)));
    ok('5 signing out removes every league\'s kept copy', before > 0 && left.length === 0, before + ' kept before, left: ' + left.join(','));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['W1', 'the last screen is saved after the league changed', "  if(DEMO||!appBooted||SWITCHING)return;", "  if(DEMO||!appBooted)return;", ["1 the strip never shows the other league's player count"]],
  ['W2', 'the count before the roster comes from whatever is loaded', "  const cnt=real?n:(Number.isFinite(info.n)?info.n:null);", "  const cnt=n;", ["1 the strip never shows the other league's player count"]],
  ['W3', 'the Commish tag waits for the league record', "  const runs=(POOL_DOC&&POOL_DOC.id===id)?runsHereNow():(tkRunsHere()||info.runs===true);", "  const runs=runsHereNow();", ['1 the Commish tag is there from the first frame the new name is']],
  ['W4', 'the switch lands on Picks', "  try{ sessionStorage.setItem('ps_go','settings'); localStorage.setItem(SUB_KEY,'league'); }catch(e){}", "", ['1 it lands back on the League tab, League section']],
  ['W5', 'the ticket asks before the schedule is in', "  /* Not before the schedule is in: until then \"this week\" is a guess. */\n  if(!Object.keys(WEEKS).length)return;", "", ['1 the ticket never shows a different week first']],
  ['W6', 'no kept counts', "    tkCacheSet(pool,wk,TKT.d);", "", ['6 reopening on League shows the last counts at once, not "counting"']],
  ['W7', 'the old league\'s copy is not kept', "if(cur&&from&&JSON.parse(cur).pool===from)localStorage.setItem('ps_snap_'+from,cur);", "", ['2 switching to a league opened before is instant: no loading cover']],
  ['W8', 'the waiting ticket is short', ":`<div class=\"gk-stats\" aria-hidden=\"true\">", ":`<div class=\"gk-stats\" aria-hidden=\"true\" style=\"display:none\">", ['3 while counting, the ticket is already its full size']],
  ['W9', 'the title back on one line', ".tk-sh b .t1{display:block;font-weight:900}\n.tk-sh b .t2{display:block;", ".tk-sh b .t1{font-weight:900}\n.tk-sh b .t2{", ['4 the sheet title: "Haven\'t started" bold, "Week 7" below in normal weight, both centered, nothing cut']],
  ['W17', 'the title covers the Done pill', ".sheet-x,.pill-done{position:absolute;z-index:3;", ".sheet-x,.pill-done{position:absolute;", ['4 Done is a pill in the corner, clear of the title, and the pill itself takes the tap']],
  ['W10', 'search for every league', "  TKT.sheet.sh.classList.toggle('few',(d.players||[]).length<12);", "", ['4 no search box for a small league']],
  ['W12', 'any kept copy of the league is used', "use=!!(k&&k.pool===id&&me&&k.uid===me);", "use=!!(k&&k.pool===id);", ["7 another person's kept screen of a league is never shown"]],
  ['W13', 'kept counts from anyone', "  return v&&u&&v.uid===u&&v.wk===wk", "  return v&&v.wk===wk", ["7 nor another person's kept counts"]],
  ['W14', 'an unknown size kept as zero', "  if(l){ pinfoKeep(id,l.players==null?{runs:true}:{n:+l.players,runs:true});", "  if(l){ pinfoKeep(id,{n:+l.players||0,runs:true});", ['8 an unknown size is not shown as 0 players']],
  ['W15', 'old counts look current', "    else if(!TKT.at)TKT.old=true;      // ...but kept from earlier, and it says so", "", ['9 kept counts that could not be refreshed say they are from earlier']],
  ['W16', 'a refused switch is left hanging', "  try{ opened=PS.leagueOpen(id)===true; }catch(e){ opened=false; }\n  if(!opened){", "  opened=PS.leagueOpen(id)===true;\n  if(!opened){", ['10 a switch the phone refuses leaves the league as it was and the button ready again']],
  ['W11', 'sign out leaves the copies', "  keptClear(); psForget();\n  location.reload();", "  location.reload();", ["5 signing out removes every league's kept copy"]],
];

function serve(file, port) {
  const p = spawn('node', [path.join(HERE, 'app-serve.mjs')], { env: { ...process.env, APP_FILE: file, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { p.stdout.on('data', d => { if (/ready/.test(String(d))) res(p); }); p.on('exit', c => rej(new Error('server exited ' + c))); });
}
let pass = 0, fail = 0;
const say = (good, name, note = '') => { if (good) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (note ? '  <- ' + note : '')); } };
try {
  const f0 = path.join(TMP, 'index.html'); fs.writeFileSync(f0, SRC);
  let srv = await serve(f0, PORT);
  console.log('1. Switching leagues as it is');
  const base = await suite('http://127.0.0.1:' + PORT); srv.kill();
  for (const [n, g] of Object.entries(base.out)) say(g, n, base.notes[n] || '');
  if (base.notes.__stopped) say(false, 'every block ran to the end', base.notes.__stopped);
  if (!process.env.NOMUT) {
    console.log('\n2. Broken on purpose: the named checks must go red');
    const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
    for (const [id, what, find, replace, expect] of MUTATIONS) {
      if (only && !only.includes(id)) continue;
      const hits = SRC.split(find).length - 1;
      if (hits !== 1) { say(false, `${id} ${what}`, `find matched ${hits} times, needs exactly 1`); continue; }
      const f = path.join(TMP, id + '.html'); fs.writeFileSync(f, SRC.replace(find, () => replace));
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
