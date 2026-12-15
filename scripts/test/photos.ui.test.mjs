/* v1.82.0 PICTURES AND THE PLAYER PASS (Lee, Dec 8 2026): a photo from
   the camera roll, made small on the phone, or one of eight avatars; one
   per account. The player pass in the ticket style. Nothing that is not a
   small image or a known avatar is ever drawn. The real index.html at
   phone size, against the stand-in desk in app-serve.mjs.

     node scripts/test/photos.ui.test.mjs     (NOMUT=1 skips part 2)

   Starts its own app-serve on port 8183. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pickem-photos-'));
const PORT = +(process.env.PH_PORT || 8183);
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

const withHook = s => s;
const browser = await chromium.launch();
async function open(url, plan, o = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.w || 390, height: 844 } });
  await ctx.addInitScript(([n, m, ph]) => { try { if (n) localStorage.setItem('ps_name', n); if (m) localStorage.setItem('ps_email', m); if (ph) localStorage.setItem('ps_photo', ph); localStorage.setItem('ps_sub', 'league'); } catch (e) {} }, [o.name || '', o.email || '', o.photo || '']);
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

const SAMPLE = path.join(HERE, 'photo-sample.jpg');
const player = (o = {}) => ({ ...MID, pool: { name: 'Old Crew', ownerUid: 'u_3', joinCode: 'OLD234' }, ...o });
async function suite(url) {
  const out = {}; const notes = {};
  const ok = (name, cond, note = '') => { if (name in out) throw new Error('two checks share a name: ' + name);
    out[name] = !!cond; if (!cond) notes[name] = String(note).slice(0, 300); };
  let bn = 0;
  const block = async fn => { bn++; try { await fn(); } catch (e) { notes.__stopped = (notes.__stopped || '') + 'block ' + bn + ': ' + String(e && e.message || e).split('\n')[0].slice(0, 160) + ' | '; }
    for (const c of browser.contexts()) await c.close().catch(() => {}); };
  const profile = async a => { await a.page.evaluate(() => { try { localStorage.setItem('ps_sub', 'profile'); } catch (e) {} }); await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(800);
    await a.page.evaluate(() => { const b = document.querySelector('#subSeg [data-sub="profile"]'); if (b) b.click(); }); await a.page.waitForTimeout(300); };
  const edit = async a => { await a.page.click('#pcard [data-ps="edit"]'); await a.page.waitForTimeout(350); };
  const tile = (a, sel) => a.page.evaluate(s => { const t = document.querySelector(s); if (!t) return null; return t.classList.contains('av') ? 'av:' + (t.querySelector('svg.ic') ? 'svg' : '?') : t.querySelector('img') ? 'img:' + t.querySelector('img').getAttribute('src').slice(0, 22) : 'initials:' + ((t.querySelector('.ini') || {}).textContent || '').trim(); }, sel);
  const glass = (a, sel) => a.page.evaluate(s => { const t = document.querySelector(s); return t ? (t.classList.contains('k') ? 'black' : 'red') : null; }, sel);

  await block(async () => { // 1. the pass and the picker
    const a = await open(url, player(), { name: 'Lee' });
    await profile(a);
    ok('1 the player pass carries the initials until a picture is picked', (await tile(a, '#pcard .pp-av')) === 'initials:L', await tile(a, '#pcard .pp-av'));
    await edit(a);
    const box = await a.page.evaluate(() => { const r = s => document.querySelector(s).getBoundingClientRect(); const t = r('#ppCur .pav'), u = r('label.pp-up'), n = r('#ppNone');
      return { top: Math.abs(u.top - t.top), bot: Math.abs(n.bottom - t.bottom), w: Math.abs(u.width - n.width), c: Math.abs((u.left + u.width / 2) - (n.left + n.width / 2)) }; });
    ok('1 the two buttons line up with the picture: top with top, bottom with bottom, same width, centered on each other', box.top <= 1 && box.bot <= 1 && box.w <= 1 && box.c <= 1, J(box));
    ok('1 Edit profile offers Add a photo, red or black glass and fifteen avatars, and says it is using the initials', (await a.T('label.pp-up')) === 'Add a photo' && (await a.page.$$('#ppGrid [data-av]')).length === 15 && (await a.page.$$('#ppGlass [data-g]')).length === 2 && (await a.T('#ppNone')) === 'Using my initials' && await a.page.isDisabled('#ppNone'), await a.T('#psEdit'));
    ok('1 every avatar has a name for a screen reader', (await a.page.$$eval('#ppGrid [data-av]', b => b.every(x => x.getAttribute('aria-label')))));
    await a.page.click('#ppGrid [data-av="trophy"]'); await a.page.waitForTimeout(150);
    ok('1 tapping an avatar shows it and marks it picked, nothing is saved yet', (await tile(a, '#ppCur .pav')) === 'av:svg' && (await a.page.getAttribute('#ppGrid [data-av="trophy"]', 'aria-pressed')) === 'true' && (await a.log('leaguePhoto')).length === 0);
    await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('1 Save sends just that avatar to the desk', J(await a.log('leaguePhoto:')) === J(['leaguePhoto:av:trophy']), J(await a.log('leaguePhoto')));
    ok('1 the sheet closes, says so, and the pass shows it at once', !(await a.vis('#psEdit.on')) && /Picture saved/.test(await a.T('#toast') || '') && (await tile(a, '#pcard .pp-av')) === 'av:svg', await a.T('#toast'));
    ok('1 the name was not touched', (await a.page.evaluate(() => window.__nameWrites || [])).length === 0);
    await edit(a);
    await a.page.setInputFiles('#ppFile', SAMPLE); await a.page.waitForTimeout(800);
    ok('1 an uploaded photo shows in the picker, and the button offers to change it', /^img:data:image\/jpeg;base/.test(await tile(a, '#ppCur .pav') || '') && (await a.T('label.pp-up')) === 'Change photo' && (await a.T('#ppNone')) === 'Use my initials' && await a.page.isEnabled('#ppNone'), await tile(a, '#ppCur .pav'));
    await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    const sent = await a.page.evaluate(() => window.__photo || '');
    ok('1 what goes to the desk is a small square JPEG, under the limit', /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(sent) && sent.length <= 5500, String(sent.length));
    ok('1 and the pass shows the photo', /^img:data:image\/jpeg;base/.test(await tile(a, '#pcard .pp-av') || ''));
    const dims = await a.page.evaluate(src => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.onerror = () => r(null); setTimeout(() => r(null), 2000); i.src = src; }), sent);
    ok('1 96 by 96 pixels, cut from the middle', J(dims) === J([96, 96]), J(dims));
    await edit(a);
    await a.page.click('#ppNone'); await a.page.waitForTimeout(150);
    ok('1 after Use my initials the focus stays in the window, on Add a photo', await a.page.evaluate(() => !!document.activeElement && document.activeElement.id === 'ppFile'), await a.page.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName)));
    await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('1 Use my initials takes the picture off', (await a.log('leaguePhoto:')).slice(-1)[0] === 'leaguePhoto:none' && (await tile(a, '#pcard .pp-av')) === 'initials:L', J(await a.log('leaguePhoto:')));
    ok('1 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 2. the desk says no, and a file that is not a picture
    const a = await open(url, player({ photoFail: 'That picture cannot be used. Try another one.' }));
    await profile(a); await edit(a);
    await a.page.click('#ppGrid [data-av="shield"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('2 a refusal keeps the sheet open and says so, and the pass is unchanged', await a.vis('#psEdit.on') && /cannot be used/.test(await a.T('#psEditNote') || '') && (await tile(a, '#pcard .pp-av')) !== 'av:svg' && await a.page.isEnabled('#psSave'), await a.T('#psEditNote'));
    await a.page.setInputFiles('#ppFile', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }); await a.page.waitForTimeout(300);
    ok('2 a file that is not a picture is turned away here', /not a picture/.test(await a.T('#psEditNote') || ''), await a.T('#psEditNote'));
    await a.page.setInputFiles('#ppFile', { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not really a jpeg') }); await a.page.waitForTimeout(500);
    ok('2 a broken picture says so, and nothing is picked', /could not be used/.test(await a.T('#psEditNote') || '') && (await a.T('label.pp-up')) !== 'Getting it ready', await a.T('#psEditNote'));
    /* v1.84.0 review: Done that cannot save says why where it can be seen, then lets you out */
    await a.page.evaluate(() => { const s = document.querySelector('#psEdit'); if (s) s.scrollTop = 0; });
    const calls0 = (await a.log('leaguePhoto:')).length;
    await a.page.click('#ppGrid [data-av="flag"]'); await a.page.click('#psEdit .ps-done'); await a.page.waitForTimeout(900);
    ok('2 Done that cannot save keeps the window open and brings the reason into view', await a.vis('#psEdit.on') && await a.page.evaluate(() => { const r = document.querySelector('#psEditNote').getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; }) && (await a.log('leaguePhoto:')).length === calls0 + 1);
    await a.page.click('#psEdit .ps-done'); await a.page.waitForTimeout(500);
    ok('2 and the next Done closes it without trying again, so there is always a way out', !(await a.vis('#psEdit.on')) && (await a.log('leaguePhoto:')).length === calls0 + 1, J(await a.log('leaguePhoto:')));
  });

  await block(async () => { // 3. everyone's pictures, and nothing unsafe is drawn
    const face = 'data:image/jpeg;base64,' + fs.readFileSync(SAMPLE).toString('base64');
    const a = await open(url, player({ photos: { u_1: face, u_2: 'av:helmet', u_3: 'data:image/jpeg;base64,' + 'A'.repeat(6001), u_4: 'javascript:alert(1)', u_5: 'data:image/svg+xml;base64,PHN2Zz4=', u_6: 'av:nfl', u_7: 'data:image/jpeg;base64,AA"><img src=x onerror=window.__x=1>', u_8: 'k|av:trophy', u_9: 'k|', u_10: 'k|av:nfl', u_11: 'k|' + face } }));
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(700);
    await a.page.evaluate(() => { const b = document.querySelector('#subSeg [data-sub="league"]'); if (b) b.click(); }); await a.page.waitForTimeout(300);
    await a.page.click('#plOpt [data-pl="who"]'); await a.page.waitForTimeout(400);
    const rows = await a.page.$$eval('#whoSheet .who-it', r => r.map(x => { const t = x.querySelector('.pav'); return x.querySelector('.who-nm').textContent + '=' + (t.classList.contains('av') ? 'av' : t.querySelector('img') ? 'img' : 'ini') + (t.classList.contains('k') ? '/k' : ''); }));
    ok('3 Who\'s playing shows each photo and avatar', rows.includes('Monse=img') && rows.includes('Dad=av'), J(rows));
    ok('3 anything that is not a small image or a known avatar shows initials', ['Uncle Ray=ini', 'Coach K=ini', 'Sam=ini', 'Priya=ini', 'Marcus=ini', 'Ali=ini/k'].every(x => rows.includes(x)) && rows.filter(r => /=img/.test(r)).length === 2 && rows.filter(r => /=av/.test(r)).length === 2, J(rows));
    ok('3 each player shows in their own glass, red or black', rows.includes('Jo=av/k') && rows.includes('Tay=ini/k') && rows.includes('Rob=img/k') && rows.includes('Dad=av') && rows.includes('Lee=ini'), J(rows));
    ok('3 no unsafe picture ever reaches the page', await a.page.evaluate(() => !window.__x && ![...document.querySelectorAll('img')].some(i => /javascript|svg/.test(i.getAttribute('src') || ''))));
  });
  await block(async () => { // 4. after review: a picture alone, half a save, the pass kept, focus
    const a = await open(url, player({ playerCount: 0, members: ['Lee', 'Monse', 'LEE'] }), { name: 'Lee' });
    await profile(a); await edit(a);
    ok('4 the picker says public leagues show avatars, not photos', /Public leagues show avatars, not photos/.test(await a.T('#psEdit') || ''));
    await a.page.click('#ppGrid [data-av="shield"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('4 a picture alone saves, even where another player has the same name', J(await a.log('leaguePhoto:')) === J(['leaguePhoto:av:shield']) && !(await a.vis('#psEdit.on')), (await a.T('#psEditNote')) + ' ' + J(await a.log('leaguePhoto')));
    await a.page.evaluate(() => { window.__g = document.querySelector('#pcard .gk'); });
    await a.page.evaluate(() => { const t = document.querySelector('#tzsel'); t.dispatchEvent(new Event('change')); }); await a.page.waitForTimeout(250);
    ok('4 the pass is not drawn again when nothing on it changed', await a.page.evaluate(() => document.querySelector('#pcard .gk') === window.__g));
    await a.page.focus('#pcard [data-ps="edit"]'); await a.page.keyboard.press('Enter'); await a.page.waitForTimeout(350);
    await a.page.click('#ppGrid [data-av="helmet"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('4 after a save that changes the pass, focus is back on its Edit button', await a.page.evaluate(() => !!document.activeElement && document.activeElement.matches('#pcard [data-ps="edit"]') && document.querySelector('#pcard .gk') !== window.__g),
      await a.page.evaluate(() => document.activeElement && document.activeElement.outerHTML.slice(0, 80)));
    ok('4 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });

  await block(async () => { // 5. the picture saves and the name does not
    const a = await open(url, player({ failName: true }), { name: 'Lee' });
    await profile(a); await edit(a);
    await a.page.fill('#psName', 'Leeroy'); await a.page.click('#ppGrid [data-av="trophy"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(600);
    ok('5 half a save says which half, keeps the sheet open, and shows the picture', await a.vis('#psEdit.on') && /^Picture saved\. The name did not save/.test(await a.T('#psEditNote') || '') && (await tile(a, '#pcard .pp-av')) === 'av:svg' && await a.page.isEnabled('#psSave'), await a.T('#psEditNote'));
    await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('5 trying again sends only the name', (await a.log('leaguePhoto:')).length === 1, J(await a.log('leaguePhoto:')));
  });
  await block(async () => { // 6. at 320px nothing on the pass is cut
    const a = await open(url, player({ playerCount: 0, members: ['Christopher Williams', 'Monse', 'Dad'], pool: { name: 'Hail Mary Hall Regulars II', ownerUid: 'u_2', joinCode: 'OLD234' } }), { w: 320, email: 'chris.williams@example.com' });
    await profile(a); await a.page.waitForTimeout(400);
    const cut = await a.page.evaluate(() => [...document.querySelectorAll('#pcard .pp-nm .u, #pcard .pp-lg .u, #pcard .gk-stats .u, #pcard .gk-stub .u, #pcard .gk-stub .t')]
      .filter(sp => sp.scrollWidth > sp.parentElement.clientWidth + 1 || (sp.closest('.pp-tx') && sp.scrollHeight > sp.clientHeight + 1)).map(sp => sp.textContent.trim() + ' ' + sp.scrollWidth + '>' + sp.parentElement.clientWidth));
    ok('6 at 320px the name, league, figures and place all show in full', cut.length === 0 && /Christopher Williams/.test(await a.T('#pcard .pp-nm') || ''), cut.join(' | '));
    ok('6 nothing on the pass spills past it', await a.page.evaluate(() => { const g = document.querySelector('#pcard .gk').getBoundingClientRect();
      return [...document.querySelectorAll('#pcard .u, #pcard .t')].every(sp => { const r = sp.getBoundingClientRect(); return r.width === 0 || (r.left >= g.left - 1 && r.right <= g.right + 1); }); }));
    ok('6 the third box says THIS WEEK in full', /THIS WEEK\s*POINTS/.test(await a.T('#pcard .pp-st') || ''), await a.T('#pcard .pp-st'));
    const labs = await a.page.$$eval('#pcard .pp-st .gk-l .u', l => l.map(x => parseFloat(getComputedStyle(x).fontSize)));
    ok('6 the six labels share one size, 7px or more', labs.length === 6 && labs.every(x => x === labs[0]) && labs[0] >= 7, J(labs));
    ok('6 the words on the pass lean with the ticket, none stand up against it', await a.page.$$eval('#pcard .u, #pcard .t', l => l.length > 10 && l.every(x => getComputedStyle(x).transform === 'none')));
  });

  await block(async () => { // 7. a slow save holds the sheet open
    const a = await open(url, player({ photoSlowMs: 1500 }), { name: 'Lee' });
    await profile(a); await edit(a);
    await a.page.click('#ppGrid [data-av="trophy"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(200);
    await a.page.keyboard.press('Escape'); await a.page.waitForTimeout(200);
    ok('7 Escape does not close the sheet while a picture is saving', await a.vis('#psEdit.on') && (await a.T('#psSave')) === 'Saving');
    await a.page.waitForTimeout(1800);
    ok('7 when it lands the sheet closes and the pass shows it', !(await a.vis('#psEdit.on')) && (await tile(a, '#pcard .pp-av')) === 'av:svg');
  });

  await block(async () => { // 8. a public pool shows me what everyone sees
    const face = 'data:image/jpeg;base64,' + fs.readFileSync(SAMPLE).toString('base64');
    const a = await open(url, player({ pool: { name: 'Flea Flicker', ownerUid: '', public: true, joinCode: '' } }), { name: 'Lee', photo: face });
    await profile(a);
    ok('8 in a public pool my pass shows initials, as everyone sees me there', (await tile(a, '#pcard .pp-av')) === 'initials:L', await tile(a, '#pcard .pp-av'));
    await edit(a);
    ok('8 the picker still shows my photo for my other leagues, and can take it off', /^img:data:image\/jpeg/.test(await tile(a, '#ppCur .pav') || '') && await a.vis('#ppNone'), await tile(a, '#ppCur .pav'));
    await a.page.fill('#psName', 'Zed'); await a.page.waitForTimeout(100);
    await a.page.click('#ppGrid [data-av="helmet"]'); await a.page.fill('#psName', 'Lee'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('8 an avatar does show in a public pool', (await tile(a, '#pcard .pp-av')) === 'av:svg' && J(await a.log('leaguePhoto:')) === J(['leaguePhoto:av:helmet']), J(await a.log('leaguePhoto:')));
    await edit(a); await a.page.setInputFiles('#ppFile', SAMPLE); await a.page.waitForTimeout(800); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('8 a photo saved in a public pool is not shown there', (await tile(a, '#pcard .pp-av')) === 'initials:L', await tile(a, '#pcard .pp-av'));
  });
  await block(async () => { // 9. v1.83.0 each player's own glass, and the helmet wears your initials
    const a = await open(url, player(), { name: 'Lee' });
    await profile(a);
    ok('9 everyone starts on red glass with their initials', (await glass(a, '#pcard .pp-av')) === 'red' && (await tile(a, '#pcard .pp-av')) === 'initials:L');
    await edit(a);
    ok('9 Edit profile has Red picked to start', (await a.page.getAttribute('#ppGlass [data-g="red"]', 'aria-pressed')) === 'true' && (await a.page.getAttribute('#ppGlass [data-g="black"]', 'aria-pressed')) === 'false');
    await a.page.click('#ppGlass [data-g="black"]'); await a.page.waitForTimeout(150);
    ok('9 tapping Black shows the picture and every avatar in black glass, nothing saved yet', (await glass(a, '#ppCur .pav')) === 'black' && await a.page.$$eval('#ppGrid .pav', t => t.length === 15 && t.every(x => x.classList.contains('k'))) && (await a.log('leaguePhoto')).length === 0 && (await glass(a, '#pcard .pp-av')) === 'red');
    await a.page.click('.psheet.on .ps-done'); await a.page.waitForTimeout(600);
    ok('9 Done keeps what was changed: black glass is saved and the pass shows it (Lee: "when I click Done they don\'t stay")', J(await a.log('leagueGlass:')) === J(['leagueGlass:black']) && (await a.log('leaguePhoto')).length === 0 && !(await a.vis('#psEdit.on')) && (await glass(a, '#pcard .pp-av')) === 'black' && (await tile(a, '#pcard .pp-av')) === 'initials:L', J(await a.log('league')));
    await edit(a);
    ok('9 opening it again shows Black picked', (await a.page.getAttribute('#ppGlass [data-g="black"]', 'aria-pressed')) === 'true');
    await a.page.click('.psheet.on .ps-done'); await a.page.waitForTimeout(400);
    ok('9 Done with nothing changed just closes and sends nothing', !(await a.vis('#psEdit.on')) && (await a.log('leagueGlass:')).length === 1 && (await a.log('leaguePhoto')).length === 0);
    await edit(a);
    await a.page.fill('#psName', ''); await a.page.click('.psheet.on .ps-done'); await a.page.waitForTimeout(300);
    ok('9 Done with a name that cannot be saved keeps the window open and says why', await a.vis('#psEdit.on') && /1 to 20 characters/.test(await a.T('#psEditNote') || ''), await a.T('#psEditNote'));
    await a.page.fill('#psName', 'Lee'); await a.page.click('.psheet.on .ps-done'); await a.page.waitForTimeout(400);
    await edit(a);
    await a.page.fill('#psName', 'Dana Kim'); await a.page.waitForTimeout(100);
    ok('9 the helmet in the list wears the initials being typed', (await a.page.evaluate(() => { const t = document.querySelector('#ppGrid [data-av="helmet"] .dtx'); return t ? t.textContent : null; })) === 'DK');
    await a.page.fill('#psName', 'Lee');
    await a.page.click('#ppGrid [data-av="helmet"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('9 an avatar keeps the glass color: black glass and the helmet go together', (await a.log('leaguePhoto:')).slice(-1)[0] === 'leaguePhoto:k|av:helmet' && (await glass(a, '#pcard .pp-av')) === 'black' && (await a.page.evaluate(() => { const t = document.querySelector('#pcard .pp-av .dtx'); return t ? t.textContent : null; })) === 'L', J(await a.log('leaguePhoto:')));
    await edit(a);
    const box = await a.page.$eval('#ppScroll', b => ({ h: b.clientHeight, s: b.scrollHeight }));
    ok('9 the avatars sit in a short box that scrolls', box.h < 200 && box.s > box.h + 100, J(box));
    await a.page.$eval('#ppScroll', b => { b.scrollTop = b.scrollHeight; }); await a.page.waitForTimeout(300);
    ok('9 the fade under them goes at the last row', (await a.page.$eval('#ppFade', f => getComputedStyle(f).opacity)) === '0');
    await a.page.click('#ppGlass [data-g="red"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    ok('9 back to red keeps the avatar', (await a.log('leagueGlass:')).slice(-1)[0] === 'leagueGlass:red' && (await glass(a, '#pcard .pp-av')) === 'red' && (await tile(a, '#pcard .pp-av')) === 'av:svg');
    ok('9 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });
  await block(async () => { // 10. a color change on a phone that does not know my photo never wipes it
    const face = 'data:image/jpeg;base64,' + fs.readFileSync(SAMPLE).toString('base64');
    const a = await open(url, player({ pool: { name: 'Flea Flicker', ownerUid: '', public: true, joinCode: '' }, photos: { u_0: 'k|' }, acctPhoto: 'k|' + face }), { name: 'Lee' });
    await profile(a); await edit(a);
    ok('10 in a public pool the picker shows black glass from the roster', (await glass(a, '#ppCur .pav')) === 'black');
    const y0 = await a.page.$eval('#ppScroll', b => Math.round(b.getBoundingClientRect().top));
    await a.page.click('#ppGrid [data-av="flag"]'); await a.page.waitForTimeout(100);
    const y1 = await a.page.$eval('#ppScroll', b => Math.round(b.getBoundingClientRect().top));
    ok('10 the avatars do not move when Use my initials appears', y0 === y1 && await a.vis('#ppNone'), y0 + ' ' + y1);
    await a.page.click('#ppNone'); await a.page.waitForTimeout(100);
    await a.page.click('.psheet.on .ps-done'); await a.page.waitForTimeout(400); await edit(a);
    await a.page.click('#ppGlass [data-g="red"]'); await a.page.click('#psSave'); await a.page.waitForTimeout(500);
    const kept = await a.page.evaluate(() => window.__acct);
    ok('10 only the color goes to the desk, and the kept photo survives it', J(await a.log('leagueGlass:')) === J(['leagueGlass:red']) && (await a.log('leaguePhoto')).length === 0 && kept === face, J(await a.log('league')) + ' ' + String(kept).slice(0, 30));
    ok('10 the pass shows red glass, and still no photo in a public pool', (await glass(a, '#pcard .pp-av')) === 'red' && (await tile(a, '#pcard .pp-av')) === 'initials:L', await tile(a, '#pcard .pp-av'));
  });
  await block(async () => { // 11. v1.83.1 the commissioner pass at 320px: no word crosses its frame
    const a = await open(url, runs(), { w: 320, name: 'Lee' });
    await a.page.click('.tab[data-tab="settings"]'); await a.page.waitForTimeout(700);
    await a.page.evaluate(() => { const b = document.querySelector('#subSeg [data-sub="league"]'); if (b) b.click(); }); await a.page.waitForTimeout(600);
    const over = await a.page.evaluate(() => [...document.querySelectorAll('#tkOpt .gk .u, #tkOpt .gk .t, .gk-c .u, .gk-c .t')].filter(sp => { const row = sp.parentElement; if (!row.clientWidth || sp.closest('.gk-admit, .gk-cstrip')) return false;
      const cs = getComputedStyle(row); return sp.scrollWidth > row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 1; }).map(sp => sp.textContent.trim() + ' ' + sp.scrollWidth));
    ok('11 every word on the commissioner pass fits inside its box at 320px', over.length === 0 && (await a.page.$$('.gk-c')).length > 0, J(over));
    ok('11 no page errors', a.errs.length === 0, a.errs.join(' | '));
  });
  await block(async () => { // 12. v1.85.0 review: Done while a photo is still being made ready
    const a = await open(url, player(), { name: 'Lee' });
    await profile(a); await edit(a);
    const b64 = fs.readFileSync(SAMPLE).toString('base64');
    const held = await a.page.evaluate(b => { const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const dt = new DataTransfer(); dt.items.add(new File([u], 'face.jpg', { type: 'image/jpeg' }));
      const inp = document.getElementById('ppFile'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('.psheet.on .ps-done').click();
      return { open: document.getElementById('psEdit').classList.contains('on'), toast: (document.getElementById('toast') || {}).textContent || '' }; }, b64);
    ok('12 Done while the photo is being made ready keeps the window open and says one moment', held.open && /Getting your photo ready\. One moment\./.test(held.toast) && (await a.log('leaguePhoto')).length === 0, J(held));
    await a.page.waitForTimeout(900);
    await a.page.click('.psheet.on .ps-done'); await a.page.waitForTimeout(600);
    ok('12 once it is ready, Done saves it', (await a.log('leaguePhoto:')).length === 1 && /^leaguePhoto:data:image/.test((await a.log('leaguePhoto:'))[0]) && !(await a.vis('#psEdit.on')), J(await a.log('leaguePhoto:')));
  });
  return { out, notes };
}

const MUTATIONS = [
  ['F1', 'any string is drawn as a picture', "  return /^data:image\\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(s.pic)?pre+s.pic:pre;", "  return pre+s.pic;", ['3 anything that is not a small image or a known avatar shows initials', '3 no unsafe picture ever reaches the page']],
  ['F2', 'unknown avatars are trusted', "if(/^av:[a-z]+$/.test(s.pic))return Object.prototype.hasOwnProperty.call(AV_IC,s.pic.slice(3))?pre+s.pic:pre;", "if(/^av:[a-z]+$/.test(s.pic))return pre+s.pic;", ['3 anything that is not a small image or a known avatar shows initials']],
  ['F3', 'the photo is sent full size', "    for(const px of [96,80,64]){", "    for(const px of [900]){", ['1 96 by 96 pixels, cut from the middle']],
  ['F4', 'Save forgets the picture', "    if(pic){\n      if(!(window.PS&&(colorOnly?", "    if(0){\n      if(!(window.PS&&(colorOnly?", ['1 Save sends just that avatar to the desk']],
  ['F5', 'the pass waits for the roster', "      PHOTO_MINE=r.photo||null; photoKeep(PHOTO_MINE);", "      photoKeep(r.photo||null);", ['1 the sheet closes, says so, and the pass shows it at once']],
  ['F6', 'Who\'s playing keeps the initials', "<div class=\"who-it\">${avHTML(r.uid,r.name,'who-pav')}", "<div class=\"who-it\"><span class=\"pav\"><i>${esc(whoInitials(r.name))}</i></span>", ['3 Who\'s playing shows each photo and avatar']],
  ['F7', 'any file is taken', "  if(!/^image\\//.test(f.type||'image/')){", "  if(0){", ['2 a file that is not a picture is turned away here']],
  ['F8', 'a refusal closes anyway', "    b.disabled=false; b.textContent='Save';\n    const why=", "    psClose(); b.disabled=false; b.textContent='Save';\n    const why=", ['2 a refusal keeps the sheet open and says so, and the pass is unchanged']],
  ['F9', 'the pass keeps the old card picture', "        <div class=\"pp-top\">${avHTML(ME,nm,'pp-av')}", "        <div class=\"pp-top\">${avHTML(ME,nm,'pp-av',null)}", ['1 the sheet closes, says so, and the pass shows it at once']],
  ['F10', 'a picture alone still checks the name', "  if(named){\n    if(!v||v.length>20)", "  if(1){\n    if(!v||v.length>20)", ['4 a picture alone saves, even where another player has the same name']],
  ['F11', 'half a save hides the half that worked', "${picDone?'Picture saved. The name did not save: ':''}", "", ['5 half a save says which half, keeps the sheet open, and shows the picture']],
  ['F12', 'the pass is drawn on every call', "    if(PF_H!==h||!card.firstElementChild){", "    if(1){", ['4 the pass is not drawn again when nothing on it changed']],
  ['F13', 'focus is lost when the pass is redrawn', "back=document.querySelector(`#pcard [data-ps=\"${back.dataset.ps}\"]`);", "back=null;", ['4 after a save that changes the pass, focus is back on its Edit button']],
  ['F15', 'oversize pictures are drawn', "const PHOTO_MAX=6000;", "const PHOTO_MAX=60000;", ['3 anything that is not a small image or a known avatar shows initials']],
  ['F16', 'the name is held to one line', "<div class=\"gk-row gk-name pp-nm\" data-fit=\"13\">", "<div class=\"gk-row pp-nm\" data-fit=\"13\">", ['6 at 320px the name, league, figures and place all show in full']],
  ['F17', 'the third box is shortened again', "${pp2('THIS WEEK','POINTS',f.week)}", "${pp2('THIS WK','POINTS',f.week)}", ['6 the third box says THIS WEEK in full']],
  ['F18', 'Escape closes a sheet mid save', "(top==='psEdit'&&!!(typeof PP!=='undefined'&&PP.saving))||", "", ['7 Escape does not close the sheet while a picture is saving']],
  ['F19', 'a public pool shows me my photo', "function photoOf(uid){ return photoOk(uid===ME&&PHOTO_MINE!==undefined?shownHere(PHOTO_MINE):", "function photoOf(uid){ return photoOk(uid===ME&&PHOTO_MINE!==undefined?PHOTO_MINE:", ['8 a photo saved in a public pool is not shown there']],
  ['F20', 'the picker forgets my photo in a public pool', "  if(pubHere()){ let k=''; try{ k=localStorage.getItem('ps_photo')||''; }catch(_){} return photoOk(k)||photoOf(ME); }\n", "", ['8 the picker still shows my photo for my other leagues, and can take it off']],
  ['F21', 'a tapped color is never shown', "const k=PP.glass!==undefined?PP.glass==='black':a.k,", "const k=a.k,", ['9 tapping Black shows the picture and every avatar in black glass, nothing saved yet']],
  ['F22', 'every tile is red glass', "`<span class=\"pav${s.k?' k':''}", "`<span class=\"pav", ['3 each player shows in their own glass, red or black', '9 Done keeps what was changed: black glass is saved and the pass shows it (Lee: "when I click Done they don\'t stay")']],
  ['F23', 'the helmet has no initials', "  if(k!=='helmet')return AV_IC[k];", "  return AV_IC[k];", ['9 the helmet in the list wears the initials being typed']],
  ['F24', 'Done throws the changes away', "  if(!ppEditDirty()||PP.closeTried)return false;\n  const b=$('#psSave')", "  return false;\n  const b=$('#psSave')", ['9 Done keeps what was changed: black glass is saved and the pass shows it (Lee: "when I click Done they don\'t stay")']],
  /* F34 (Done counts as changed when nothing was) retired in v1.85.0: Save itself closes without sending when nothing changed, so it cannot be seen. */
  ['F25', 'the avatars fill the window', ".pp-scroll{height:186px;overflow-y:auto;", ".pp-scroll{overflow-y:auto;", ['9 the avatars sit in a short box that scrolls']],
  ['F26', 'an avatar loses the glass color', "  const k=PP.glass!==undefined?PP.glass==='black':a.k, pic=", "  const k=PP.glass!==undefined?PP.glass==='black':(PP.pick!==undefined?false:a.k), pic=", ['9 an avatar keeps the glass color: black glass and the helmet go together']],
  ['F27', 'a color change sends the whole picture this phone knows', "  const colorOnly=PP.pick===undefined&&PP.glass!==undefined;\n  const pic=colorOnly?(PP.glass==='black')!==picSplit(photoAcct()).k:(ppDraft()", "  const colorOnly=false;\n  const pic=colorOnly?(PP.glass==='black')!==picSplit(photoAcct()).k:(ppDraft()", ['10 only the color goes to the desk, and the kept photo survives it']],
  ['F28', 'Use my initials is offered when already on initials', "none.disabled=!s.pic;", "none.disabled=false;", ['1 Edit profile offers Add a photo, red or black glass and fifteen avatars, and says it is using the initials']],
  ['F29', 'the words stand up against the slant again', ".gk .u,.gk .t{display:inline-block;max-width:100%;vertical-align:top}", ".gk .u,.gk .t{display:inline-block;transform:skewX(12deg);max-width:100%;vertical-align:top}", ['6 the words on the pass lean with the ticket, none stand up against it']],
  ['F30', 'the picture buttons float loose', ".pp-acts{flex:1 1 auto;display:grid;grid-template-rows:1fr 1fr;gap:8px;min-width:0;min-height:96px}", ".pp-acts{display:flex;flex-direction:column;gap:8px;align-items:flex-start}", ['1 the two buttons line up with the picture: top with top, bottom with bottom, same width, centered on each other']],
  ['F31', 'the three boxes split evenly', ".pp-st{grid-template-columns:1fr .8fr 1.2fr}", ".pp-st{}", ['6 the six labels share one size, 7px or more']],
  ['F32', 'the fit counts the padding as room', "room=row.clientWidth-(parseFloat(rcs.paddingLeft)||0)-(parseFloat(rcs.paddingRight)||0)-2;", "room=row.clientWidth-2;", ['11 every word on the commissioner pass fits inside its box at 320px']],
  ['F33', 'focus falls out of the window after Use my initials', " try{ $('#ppFile').focus({preventScroll:true}); }catch(_){} }", " }", ['1 after Use my initials the focus stays in the window, on Add a photo']],
  ['F35', 'a failed Done traps you in the window', "  if(!ppEditDirty()||PP.closeTried)return false;", "  if(!ppEditDirty())return false;", ['2 and the next Done closes it without trying again, so there is always a way out']],
  ['F37', 'Done drops a photo still being made ready', "  if(PP.busy){ toast('Getting your photo ready. One moment.'); return true; }\n  if(!ppEditDirty()||PP.closeTried)return false;", "  if(!ppEditDirty()||PP.closeTried)return false;\n  if(PP.busy){ toast('Getting your photo ready. One moment.'); return true; }", ['12 Done while the photo is being made ready keeps the window open and says one moment']],
  ['F36', 'the reason stays under the fold', "if(nt0.textContent.trim())try{ nt0.scrollIntoView", "if(0)try{ nt0.scrollIntoView", ['2 Done that cannot save keeps the window open and brings the reason into view']],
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
  console.log('1. Pictures, as they are');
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
