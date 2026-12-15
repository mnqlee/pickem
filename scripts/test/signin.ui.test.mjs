/* Drives the real sign-in screens in a real browser.
   Each case is a way these flows break for actual users. */
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8099';
let pass = 0, fail = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ok   ' + n); }
  else { fail++; fails.push(n + (x ? ' -> ' + x : '')); console.log('  FAIL ' + n + (x ? '  -> ' + x : '')); } };

const browser = await chromium.launch();

/* Boots a fresh page with /api scripted. Returns helpers. */
async function open(plan = {}, opts = {}) {
  const ctx = await browser.newContext({
    viewport: opts.viewport || { width: 390, height: 844 },   // iPhone-ish
    userAgent: opts.ua,
  });
  const page = await ctx.newPage();
  // This sandbox has no egress; block anything off-origin (fonts, CDNs) so
  // the page settles instead of hanging on requests that can never resolve.
  await page.route('**/*', r => r.request().url().startsWith(BASE)
    ? r.continue() : r.abort());
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error'
    && !/ERR_FAILED|Failed to load resource/.test(m.text()))
    errors.push('console: ' + m.text()); });
  await page.request.post(BASE + '/__plan', {
    data: { session: { status: 401, body: { error: 'no_session' } }, ...plan } });
  await page.goto(BASE + (opts.path || '/'), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#obNameIn', { timeout: 10000 }).catch(() => {});
  const calls = async () => (await page.request.get(BASE + '/__calls')).json();
  return { ctx, page, errors, calls };
}

const fillSignin = async (page, name = 'Lee', email = 'lee@example.com') => {
  await page.fill('#obNameIn', name);
  await page.fill('#obMailIn', email);
};
const typeCode = async (page, code) => {
  for (let i = 0; i < 6; i++) await page.fill('#pin' + i, code[i]);
};

/* ------------------------------------------------------------------ */
console.log('\n1. The screen the whole app is judged on');
{
  const { ctx, page, errors } = await open();
  ok('onboarding appears for a signed-out visitor', await page.isVisible('#obNameIn'));
  ok('no javascript errors on load', errors.length === 0, errors[0]);
  ok('the continue button starts disabled', await page.isDisabled('#obGo'));
  await page.fill('#obNameIn', 'Lee');
  ok('still disabled with a name but no email', await page.isDisabled('#obGo'));
  await page.fill('#obMailIn', 'not-an-email');
  ok('still disabled on a malformed email', await page.isDisabled('#obGo'));
  await page.fill('#obMailIn', 'lee@example.com');
  ok('enabled once both are valid', await page.isEnabled('#obGo'));
  await ctx.close();
}

console.log('\n2. Double submit  (the bug that made a good code look expired)');
{
  const { ctx, page, calls } = await open({ 'verify-code': { delay: 300, body: { token: 't', uid: 'u' } } });
  await fillSignin(page);
  await page.click('#obGo');
  await page.waitForSelector('#pin0');
  await page.request.post(BASE + '/__plan', {
    data: { session: { status: 401, body: {} }, 'verify-code': { delay: 300, body: { token: 't', uid: 'u' } } } });
  // Fill all six: the sixth triggers the auto-submit. Then hammer the button.
  await typeCode(page, '123456');
  // Bypass both the disabled attribute and Playwright's actionability checks
  // so this exercises the obBusy guard itself, not the button state.
  await page.evaluate(() => { const b = document.getElementById('obGo');
    b.click(); b.onclick(); b.onclick(); });
  await page.waitForTimeout(1200);
  const c = (await calls()).filter(x => x.name === 'verify-code');
  ok('one code produces exactly ONE verify request', c.length === 1, c.length + ' requests');
  await ctx.close();
}

console.log('\n3. Double-tapping the first button does not send two codes');
{
  const { ctx, page, calls } = await open({ 'request-code': { delay: 300 } });
  await fillSignin(page);
  await page.evaluate(() => { const b = document.getElementById('obGo');
    b.click(); b.onclick(); b.onclick(); });
  await page.waitForTimeout(1000);
  const c = (await calls()).filter(x => x.name === 'request-code');
  ok('three taps send exactly one code', c.length === 1, c.length + ' requests');
  await ctx.close();
}

console.log('\n4. A failed send must not pretend it worked');
{
  const { ctx, page } = await open({ 'request-code': { status: 502, body: { error: 'send_failed' } } });
  await fillSignin(page);
  await page.click('#obGo');
  await page.waitForTimeout(400);
  ok('the user stays on the sign-in screen', await page.isVisible('#obMailIn'));
  ok('an error is shown', await page.isVisible('#obSignErr'));
  const t = await page.textContent('#obSignErr');
  ok('the error says the send failed, not "check your inbox"', /couldn't send/i.test(t), t);
  ok('and the button is usable again', await page.isEnabled('#obGo'));
  await ctx.close();
}
{
  const { ctx, page } = await open({ 'request-code': { status: 400, body: { error: 'bad_email' } } });
  await fillSignin(page, 'Lee', 'lee@exmaple.com');
  await page.click('#obGo');
  await page.waitForTimeout(400);
  const t = await page.textContent('#obSignErr');
  ok('a rejected address says so plainly', /address/i.test(t), t);
  await ctx.close();
}

console.log('\n5. Loading state  (Resend can take a second or two)');
{
  const { ctx, page } = await open({ 'request-code': { delay: 700 } });
  await fillSignin(page);
  await page.click('#obGo');
  await page.waitForTimeout(200);
  const label = await page.textContent('#obGo');
  ok('the button says what it is doing', /sending/i.test(label), label);
  ok('and is disabled while it does it', await page.isDisabled('#obGo'));
  ok('it looks busy rather than dead', await page.evaluate(
    () => document.getElementById('obGo').classList.contains('busy')));
  await page.waitForTimeout(900);
  ok('and hands control back afterwards', await page.isVisible('#pin0'));
  await ctx.close();
}

console.log('\n6. Wrong code');
{
  const { ctx, page } = await open({ 'verify-code': { status: 400, body: { error: 'wrong_code', left: 4 } } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await typeCode(page, '111111');
  await page.waitForTimeout(600);
  const t = await page.textContent('#obPinErr');
  ok('says the code is wrong and how many tries are left', /isn't right/i.test(t) && /4 tries/.test(t), t);
  ok('stays on the code screen', await page.isVisible('#pin0'));
  ok('clears the boxes so they can retype', (await page.inputValue('#pin0')) === '');
  ok('and puts the cursor back in the first box',
     await page.evaluate(() => document.activeElement?.id === 'pin0'));
  await ctx.close();
}

console.log('\n7. Locked out');
{
  const { ctx, page } = await open({ 'verify-code': { status: 429, body: { error: 'locked' } } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await typeCode(page, '111111');
  await page.waitForTimeout(600);
  const t = await page.textContent('#obPinErr');
  ok('explains the lockout instead of saying "expired"', /too many tries/i.test(t), t);
  await ctx.close();
}

console.log('\n8. Signed in, but the pool failed to open');
console.log('   (old code sent them back to the keypad with a spent code)');
{
  const { ctx, page } = await open({ 'verify-code': { body: { token: 't', uid: 'u' } } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await page.evaluate(() => { window.__ps.fail.joinPool = true; });
  await typeCode(page, '123456');
  await page.waitForTimeout(700);
  const t = await page.textContent('#obPinErr');
  ok('does NOT blame the connection', !/reach the server/i.test(t), t);
  ok('tells them they are signed in', /signed in/i.test(t), t);
  ok('keeps their digits rather than wiping them',
     (await page.inputValue('#pin0')) === '1');
  await ctx.close();
}

console.log('\n9. Genuinely offline');
{
  const { ctx, page } = await open();
  await fillSignin(page);
  await ctx.setOffline(true);
  await page.click('#obGo');
  await page.waitForTimeout(600);
  const t = await page.textContent('#obSignErr');
  ok('offline is the one case that blames the connection', /connection/i.test(t), t);
  ok('and the app has not crashed', await page.isEnabled('#obGo'));
  await ctx.setOffline(false);
  await ctx.close();
}

console.log('\n6b. Dead code and storage hiccup (v1.52.0)');
{
  const { ctx, page } = await open({ 'verify-code': { status: 400, body: { error: 'code_dead' } } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await typeCode(page, '111111');
  await page.waitForTimeout(600);
  const t = await page.textContent('#obPinErr');
  ok('a dead code says exactly what to do', t.trim() === 'That code has expired or was used. Ask for a new one.', t);
  ok('and clears the boxes', (await page.inputValue('#pin0')) === '');
  await ctx.close();
}
{
  const { ctx, page } = await open({ 'verify-code': { status: 503, body: { error: 'try_again' } } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await typeCode(page, '111111');
  await page.waitForTimeout(600);
  const t = await page.textContent('#obPinErr');
  ok('a storage hiccup says try again, not wrong code', /try again in a moment/i.test(t) && !/isn't right/.test(t), t);
  await ctx.close();
}

console.log('\n10. Resend countdown');
{
  const { ctx, page, calls } = await open({ 'verify-code': { status: 400, body: { error: 'wrong_code', left: 3 } } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  ok('resend starts locked', await page.isDisabled('#obResend'));
  const first = await page.evaluate(() => window.obTick ?? null);
  // Three failures used to stack three countdown timers on the same counter.
  for (let i = 0; i < 3; i++) { await typeCode(page, '111111'); await page.waitForTimeout(500); }
  const before = await page.textContent('#obCd');
  await page.waitForTimeout(3000);
  const after = await page.textContent('#obCd');
  const b = +(before.match(/\d+/) || [0])[0], a = +(after.match(/\d+/) || [0])[0];
  const drop = b - a;
  ok('the clock still runs at one second per second after 3 errors',
     drop >= 2 && drop <= 4, `${b}s -> ${a}s in 3s (drop ${drop})`);
  const c = (await calls()).filter(x => x.name === 'request-code');
  ok('and no extra codes were sent', c.length === 1, String(c.length));
  await ctx.close();
}

console.log('\n11. Entering the code the way people actually do');
{
  const { ctx, page, calls } = await open({ 'verify-code': { hang: true } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');

  // Paste, including the spaced form people copy out of an email.
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.setData('text', '458 219');
    document.getElementById('pin0').dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(400);
  const vals = await page.evaluate(() =>
    [...Array(6)].map((_, i) => document.getElementById('pin' + i).value).join(''));
  ok('a pasted code with a space in it lands correctly', vals === '458219', vals);
  await ctx.close();
}
{
  // iOS/Android autofill drops the WHOLE code into the first box.
  const { ctx, page } = await open({ 'verify-code': { hang: true } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await page.evaluate(() => {
    const b = document.getElementById('pin0');
    b.value = '731904';                       // what SMS/email autofill does
    b.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(400);
  const vals = await page.evaluate(() =>
    [...Array(6)].map((_, i) => document.getElementById('pin' + i).value).join(''));
  ok('autofilling all six digits into the first box fills the row', vals === '731904', vals);
  await ctx.close();
}
{
  const { ctx, page } = await open();
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await page.fill('#pin0', '1'); await page.fill('#pin1', '2');
  await page.focus('#pin1'); await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  ok('backspace walks back through the boxes',
     await page.evaluate(() => document.activeElement?.id === 'pin0'));
  await ctx.close();
}

{
  // Autofill can also land on a box other than the first.
  const { ctx, page } = await open({ 'verify-code': { hang: true } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await page.evaluate(() => {
    const b = document.getElementById('pin2');
    b.focus(); b.value = '246813';
    b.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(400);
  const vals = await page.evaluate(() =>
    [...Array(6)].map((_, i) => document.getElementById('pin' + i).value).join(''));
  ok('a full code autofilled into a middle box still starts at box one', vals === '246813', vals);
  await ctx.close();
}
{
  // Typing one digit at a time must still behave.
  const { ctx, page } = await open({ 'verify-code': { hang: true } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await page.click('#pin0');
  for (const d of '904312') await page.keyboard.type(d);
  await page.waitForTimeout(300);
  const vals = await page.evaluate(() =>
    [...Array(6)].map((_, i) => document.getElementById('pin' + i).value).join(''));
  ok('typing six digits one by one fills the row in order', vals === '904312', vals);
  await ctx.close();
}
{
  // Partial paste, e.g. someone copies only part of the code.
  const { ctx, page } = await open({ 'verify-code': { hang: true } });
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.setData('text', '12');
    document.getElementById('pin0').dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(300);
  const st = await page.evaluate(() => ({
    vals: [...Array(6)].map((_, i) => document.getElementById('pin' + i).value).join(''),
    go: document.getElementById('obGo').disabled }));
  ok('a partial paste fills what it can and does not submit',
     st.vals === '12' && st.go === true, JSON.stringify(st));
  await ctx.close();
}

console.log('\n12. Changing a mistyped address');
{
  const { ctx, page } = await open();
  await fillSignin(page, 'Lee', 'lee@exmaple.com');
  await page.click('#obGo'); await page.waitForSelector('#obEdit');
  await page.click('#obEdit');
  await page.waitForTimeout(300);
  ok('goes back to the sign-in screen', await page.isVisible('#obMailIn'));
  ok('and keeps what they already typed',
     (await page.inputValue('#obMailIn')) === 'lee@exmaple.com'
     && (await page.inputValue('#obNameIn')) === 'Lee');
  await ctx.close();
}

console.log('\n13. Enter key');
{
  const { ctx, page, calls } = await open();
  await fillSignin(page);
  await page.focus('#obMailIn');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  ok('Enter in the email field submits', await page.isVisible('#pin0'));
  ok('and sends exactly one code',
     (await calls()).filter(x => x.name === 'request-code').length === 1);
  await ctx.close();
}

console.log('\n14. A server that never answers');
{
  const { ctx, page } = await open({ 'request-code': { hang: true } });
  await fillSignin(page);
  await page.click('#obGo');
  await page.waitForTimeout(1500);
  ok('the button stays in its busy state rather than looking broken',
     await page.evaluate(() => document.getElementById('obGo').classList.contains('busy')));
  ok('and the user is not falsely advanced', await page.isVisible('#obMailIn'));
  await ctx.close();
}

console.log('\n15. Presentation');
{
  const { ctx, page } = await open({}, { viewport: { width: 320, height: 568 } });  // iPhone SE
  const scroll = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok('no sideways scrolling on a 320px phone', scroll <= 0, scroll + 'px overflow');
  const small = await page.evaluate(() => {
    const bad = [];
    for (const el of document.querySelectorAll('#ob button, #ob input')) {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.height < 40) bad.push((el.id || el.tagName) + ':' + Math.round(r.height));
    }
    return bad;
  });
  ok('every control meets a 40px minimum tap height', small.length === 0, small.join(', '));
  const inputFont = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.getElementById('obMailIn')).fontSize));
  ok('inputs are >=16px so iOS does not zoom on focus', inputFont >= 16, inputFont + 'px');
  await ctx.close();
}
{
  const { ctx, page } = await open();
  await fillSignin(page); await page.click('#obGo'); await page.waitForSelector('#pin0');
  const attrs = await page.evaluate(() => {
    const b = document.getElementById('pin0');
    return { mode: b.getAttribute('inputmode'), otc: b.getAttribute('autocomplete') };
  });
  ok('the code boxes ask for a numeric keypad', attrs.mode === 'numeric', attrs.mode);
  ok('and opt into one-time-code autofill', attrs.otc === 'one-time-code', attrs.otc);
  const emailAttrs = await open().then(async ({ ctx: c2, page: p2 }) => {
    const a = await p2.evaluate(() => {
      const m = document.getElementById('obMailIn');
      return { type: m.type, cap: m.getAttribute('autocapitalize'), ac: m.getAttribute('autocomplete') };
    });
    await c2.close(); return a;
  });
  ok('the email field is type=email with autocapitalize off',
     emailAttrs.type === 'email' && emailAttrs.cap === 'off', JSON.stringify(emailAttrs));
  await ctx.close();
}

console.log('\n16. v1.61.0 slim sign-in; v1.63.0 intro screens on an account\'s first log in only');
{
  /* An iPhone with Safari's bars showing leaves about 390 x 664. */
  const { ctx, page, errors } = await open({}, { viewport: { width: 390, height: 664 } });
  const fit = await page.evaluate(() => {
    const ob = document.getElementById('ob'), go = document.getElementById('obGo');
    const r = go.getBoundingClientRect();
    return { bottom: r.bottom, vh: innerHeight, scroll: ob.scrollHeight - ob.clientHeight };
  });
  ok('the send button is on screen without scrolling', fit.bottom <= fit.vh, JSON.stringify(fit));
  ok('and the sign-in screen has nothing to scroll', fit.scroll <= 0, JSON.stringify(fit));
  ok('the button says what it does', /send my code/i.test(await page.textContent('#obGo')));
  ok('fields are labelled Name and Email',
     (await page.textContent('label[for="obNameIn"]')).trim() === 'Name'
     && (await page.textContent('label[for="obMailIn"]')).trim() === 'Email');
  ok('the old paragraph and stat tiles are gone',
     !(await page.$('.ob-facts')) && !/Excuses|Somebody will/.test(await page.textContent('#ob')));
  ok('one short line about the code', /No password needed\. We email you a 6-digit code\./.test(await page.textContent('#ob')));
  ok('the small brand line is not doubled on this screen', !(await page.isVisible('.ob-brand')));
  ok('no errors', errors.length === 0, errors[0]);
  await ctx.close();
  /* v1.65.0 Lee, Nov 26 2026: on a tall phone the button sat at the very
     bottom, a screen away from the fields. And the red rule under PICK'EM
     shared a class with the app's bottom bar and floated to the foot. */
  for (const [w, h] of [[390, 844], [430, 932]]) {
    const t2 = await open({}, { viewport: { width: w, height: h } });
    const g = await t2.page.evaluate(() => {
      const m = document.getElementById('obMailIn').getBoundingClientRect(), go = document.getElementById('obGo').getBoundingClientRect();
      const mk = document.querySelector('.ob-mark').getBoundingClientRect(), ru = document.querySelector('.ob-mark .ob-rule');
      const rr = ru ? ru.getBoundingClientRect() : null;
      return { gap: Math.round(go.top - m.bottom), rule: rr && { top: Math.round(rr.top), h: Math.round(rr.height), w: Math.round(rr.width) }, mark: { top: Math.round(mk.top), bottom: Math.round(mk.bottom) } };
    });
    ok(`${w}x${h}: the send button sits just under the Email box`, g.gap > 0 && g.gap <= 48, JSON.stringify(g));
    ok(`${w}x${h}: the red rule sits under PICK'EM, 44 by 4, not at the foot of the screen`, !!g.rule && g.rule.w === 44 && g.rule.h === 4 && g.rule.top > g.mark.top && g.rule.top < g.mark.bottom, JSON.stringify(g));
    await t2.ctx.close();
  }
}
async function throughCode(seen, slowJoin = 0, wait = 2500, slowLoad = 0) {
  const t = await open({ 'verify-code': { body: { token: 't', uid: 'u' } } });
  /* v1.63.0: `seen` = this account was already in the league, so this is
     not its first log in. */
  if (seen) await t.page.evaluate(() => { window.__ps.already = true; });
  if (slowJoin || slowLoad) await t.page.evaluate(([j, l]) => { window.__ps.slow = { joinPool: j, getAllWeeks: l, ensureCurrentPool: j ? 1000 : 0 }; }, [slowJoin, slowLoad]);   /* a real pool read takes a moment */
  if (seen) await t.page.evaluate(() => { window.__ps.havePool = true; });
  await fillSignin(t.page); await t.page.click('#obGo'); await t.page.waitForSelector('#pin0');
  t.accept = await t.page.textContent('#obAccept');
  await typeCode(t.page, '123456');
  /* Watch the whole wait, not just the end: the code screen coming back
     even for a moment is the bug. */
  /* The code screen legitimately stays up while the join runs (up to the
     7s bound); the bug is it coming BACK after the wizard has closed. */
  let everPinBack = false, closed = false;
  for (let left = wait; left > 0; left -= 250) {
    const [hid, pin] = await t.page.evaluate(() => [document.getElementById('ob').classList.contains('hide'), !!document.getElementById('pin0')]);
    if (hid) closed = true; else if (closed && pin) everPinBack = true;
    await t.page.waitForTimeout(250);
  }
  const st = await t.page.evaluate(() => ({
    hidden: document.getElementById('ob').classList.contains('hide'),
    inApp: document.getElementById('boot').classList.contains('hide') && !!document.querySelector('.tab[data-tab="picks"]') && document.querySelector('.tab[data-tab="picks"]').offsetParent !== null,
    pinBack: !!document.getElementById('pin0') && !document.getElementById('ob').classList.contains('hide'),
    /* This stand-in has no schedule, so the load itself fails here. What
       matters is that it ends somewhere honest: in the app, or on an error
       that says so. Never a cover left up with nothing on it. */
    bootErr: document.getElementById('boot').classList.contains('err') && /couldn't/i.test(document.getElementById('boot').innerText),
    alerts: !!document.querySelector('#obBody') && /conscience|EVERY ALERT/i.test(document.getElementById('obBody').textContent),
    text: document.getElementById('obBody').textContent.slice(0, 60) }));
  return { ...t, st: { ...st, everPinBack } };
}
{
  const { ctx, page, st, errors, accept } = await throughCode(false);
  ok('an account logging in for the first time goes on to the alerts screen', !st.hidden && st.alerts, JSON.stringify(st));
  ok('the accepted note is short', accept.trim() === 'Code accepted.', accept);
  ok('no errors', errors.length === 0, errors[0]);
  await ctx.close();
}
{
  const { ctx, page, st } = await throughCode(true);
  ok('a returning account goes straight on (no tour), and ends in the app or an honest error, never a bare cover',
     st.hidden && !st.pinBack && (st.inApp || st.bootErr), JSON.stringify(st));
  await ctx.close();
}
{
  /* Review finding: with the code screen last, a slow join (past the 7s
     bound) used to put the code screen back up with a spent code, or
     leave the cover up for good. It must end in the app. */
  const { ctx, page, st, errors } = await throughCode(true, 9000, 26000);
  ok('a slow join never puts the code screen back, and never leaves a bare cover', !st.everPinBack && (st.inApp || st.bootErr), JSON.stringify(st));
  await ctx.close();
}
{
  /* Review finding, the other half: the load started by the code screen
     is still running when the last tap closes the wizard, and then fails.
     The old call returned at once and nothing retried: a cover forever. */
  const { ctx, st } = await throughCode(true, 0, 9000, 3000);
  ok('a load still running at the last tap, that then fails, ends on an honest error, not a bare cover', st.hidden && (st.inApp || st.bootErr), JSON.stringify(st));
  await ctx.close();
}
{
  /* v1.63.0 (Lee): once per account, on its first log in. A phone that
     showed someone else the tour still shows it to a new account. */
  const t = await open({ 'verify-code': { body: { token: 't', uid: 'u' } } });
  await t.page.evaluate(() => { localStorage.setItem('ps_intro', '1'); localStorage.setItem('ps_onboarded', '1'); });
  await fillSignin(t.page); await t.page.click('#obGo'); await t.page.waitForSelector('#pin0');
  await typeCode(t.page, '123456'); await t.page.waitForTimeout(2500);
  ok("a new account on a phone that already showed someone the tour still gets it", await t.page.evaluate(() =>
    !document.getElementById('ob').classList.contains('hide') && /conscience|EVERY ALERT/i.test(document.getElementById('obBody').textContent)));
  await t.ctx.close();
}
{
  /* "Show me again" from Help still shows the whole tour to someone who was
     already in the league. */
  const { ctx, page } = await open({ session: { status: 200, body: { uid: 'u', token: 't' } } });
  /* v1.74.0 the replay row is the last row of How to play's questions, drawn when the sheet opens */
  await page.evaluate(() => { window.__ps.already = true; window.PS.joinWasNew = false; document.querySelector('#pfOpt [data-ps="how"]').click(); });
  await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('hpReplay').click());
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => ({ shown: !document.getElementById('ob').classList.contains('hide'),
    t: document.getElementById('obBody').textContent }));
  ok('a replay from Help still shows the alerts screen to a returning player', r.shown && /conscience|EVERY ALERT/i.test(r.t), r.t.slice(0, 60));
  let sawRules = false;
  for (let i = 0; i < 4 && !sawRules; i++) {
    await page.evaluate(() => { const b = document.getElementById('obSkip') || document.getElementById('obGo'); b && b.click(); });
    await page.waitForTimeout(400);
    sawRules = await page.evaluate(() => /rank every game|six rules|watch the grid/i.test(document.getElementById('obBody').textContent));
  }
  ok('and the rules screen after it', sawRules);
  await ctx.close();
}

console.log('\n20. v1.79.0 An invite link, and a name that league already has');
{
  const plain = await open();
  ok('no invite banner without a code in the link', !(await plain.page.isVisible('.ob-invite')));
  await plain.ctx.close();
  const t = await open({ 'verify-code': { body: { token: 't', uid: 'u' } } }, { path: '/?join=ABC234' });
  ok('a link with a code says so on the sign-in screen', (await t.page.textContent('.ob-invite').catch(() => '')).replace(/\s+/g, ' ').trim() === "You're invited to a league. Sign in to join.", await t.page.textContent('.ob-invite').catch(() => 'none'));
  await t.page.evaluate(() => { window.__ps.taken = { name: 'Lee', league: 'Joes Crew' }; });
  await fillSignin(t.page); await t.page.click('#obGo'); await t.page.waitForSelector('#pin0');
  await typeCode(t.page, '123456'); await t.page.waitForTimeout(2500);
  const j1 = await t.page.evaluate(() => window.__ps.log.filter(l => l.fn === 'joinPool').map(l => l.args));
  ok('the join at sign-in sends the name just typed', JSON.stringify(j1[0]) === JSON.stringify(['ABC234', 'Lee']), JSON.stringify(j1));
  const st = await t.page.evaluate(() => ({ body: document.getElementById('obBody').innerText.replace(/\s+/g, ' '), pn: (document.getElementById('obPName') || {}).value, code: (document.getElementById('obCodeIn') || {}).value, pin: !!document.getElementById('pin0') }));
  ok('a taken name opens the code screen asking for another, code kept', !st.pin && /One more thing/.test(st.body) && /Your name in Joes Crew/.test(st.body) && st.pn === 'Lee' && st.code === 'ABC234', JSON.stringify(st));
  await t.page.fill('#obPName', 'Lee B.'); await t.page.press('#obPName', 'Enter'); await t.page.waitForTimeout(1500);
  const j2 = await t.page.evaluate(() => window.__ps.log.filter(l => l.fn === 'joinPool').map(l => l.args));
  ok('the new name joins', JSON.stringify(j2[j2.length - 1]) === JSON.stringify(['ABC234', 'Lee B.']), JSON.stringify(j2));
  ok('the code is gone from the address bar', await t.page.evaluate(() => !location.search));
  ok('no errors', t.errors.length === 0, t.errors[0]);
  await t.ctx.close();
}

{
  /* Review: an old invite for someone who already plays elsewhere says why, then opens their league. */
  const t = await open({ 'verify-code': { body: { token: 't', uid: 'u' } } }, { path: '/?join=OLD234' });
  await t.page.evaluate(() => { window.__ps.joinRefuse = { code: 'removed', message: 'You were removed from this league.' }; window.__ps.havePool = true;
    window.PS.leagueMine = async () => ({ leagues: [{ id: 'p_mine', name: 'Mine', players: 8 }] });
    window.PS.leagueOpen = id => { window.__opened = id; window.PS.poolId = id; return true; }; });
  await fillSignin(t.page); await t.page.click('#obGo'); await t.page.waitForSelector('#pin0');
  await typeCode(t.page, '123456'); await t.page.waitForTimeout(2500);
  const st = await t.page.evaluate(() => ({ opened: window.__opened, toast: (document.getElementById('toast') || {}).innerText || '', code: !!document.getElementById('obCodeIn'), play: !!document.getElementById('ooPub') }));
  ok('a refused old invite, for someone in another league, says why and opens that league', st.opened === 'p_mine' && /removed/.test(st.toast) && !st.code && !st.play, JSON.stringify(st));
  await t.ctx.close();
  const u = await open({ 'verify-code': { body: { token: 't', uid: 'u' } } }, { path: '/?join=OLD234' });
  await u.page.evaluate(() => { window.__ps.joinRefuse = { code: 'removed', message: 'You were removed from this league.' };
    window.PS.leagueMine = async () => ({ leagues: [] }); window.PS.leagueOpen = () => true; });
  await fillSignin(u.page); await u.page.click('#obGo'); await u.page.waitForSelector('#pin0');
  await typeCode(u.page, '123456'); await u.page.waitForTimeout(2500);
  const s2 = await u.page.evaluate(() => ({ body: document.getElementById('obBody').innerText.replace(/\s+/g, ' ') }));
  ok('with no other league, the code screen says why', /removed/.test(s2.body) && /Enter your code/i.test(s2.body), s2.body.slice(0, 120));
  await u.ctx.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fails.length) { console.log('\nFAILURES:'); fails.forEach(f => console.log('  - ' + f)); }
await browser.close();
process.exit(fail ? 1 : 0);
