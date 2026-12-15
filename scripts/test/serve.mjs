/* Serves the real index.html with a stub PS layer and a scriptable /api.
   The app code under test is byte-identical to what ships. */
import http from 'node:http';
import fs from 'node:fs';

/* Resolve against THIS file, not a hardcoded checkout. A hardcoded path
   once made the release tree's harness grade a different tree entirely. */
const APP = new URL('../../index.html', import.meta.url).pathname;

// Test control: the page POSTs here to set how /api will behave next.
let plan = {};
let calls = [];

const STUB = `
/* Stand-in for firebase-init.js. Records what the app asks of it and can be
   told to fail, so post-verify failures can be tested without Firebase. */
const log = [];
window.__ps = { log, fail: {} };
const rec = (n, a) => { log.push({ fn: n, args: a });
  if (window.__ps.fail[n]) throw new Error('stub failure: ' + n); };
window.PS = {
  SEASON: '2026', user: null, poolId: null,
  async signInWithToken(t){ rec('signInWithToken',[t]); this.user={uid:'u_test'}; return this.user; },
  joinWasNew: null,
  async joinPool(c, nm){ rec('joinPool', nm === undefined ? [c] : [c, nm]); const ms=(window.__ps.slow||{}).joinPool; if(ms) await new Promise(r=>setTimeout(r,ms));
    /* v1.79.0 __ps.taken {name, league}: that league already has this name. */
    const T=window.__ps.taken, K=n=>String(n==null?'':n).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    const RF=window.__ps.joinRefuse; if(RF)throw Object.assign(new Error(RF.message||RF.code),{code:RF.code,data:{error:RF.code}});
    if(T&&K(nm)===K(T.name))throw Object.assign(new Error('taken'),{code:'player_name_taken',data:{error:'player_name_taken',league:T.league,taken:T.name}}); this.poolId='p_test'; this.joinWasNew=!window.__ps.already; return {id:'p_test',name:'Test'}; },  /* __ps.already: the account was in the league before this sign-in */  /* like the real one, poolId lands only when the join is done */
  async upsertRoster(x){ rec('upsertRoster',[x]); },
  /* __ps.havePool: once joined, the pool exists (lets a test reach the app) */
  async ensureCurrentPool(){ rec('ensureCurrentPool',[]); const ms=(window.__ps.slow||{}).ensureCurrentPool; if(ms) await new Promise(r=>setTimeout(r,ms)); return (window.__ps.havePool&&this.poolId)?{id:this.poolId,name:'Test',ownerUid:'u_owner',joinCode:'TEST23'}:null; },
  async getPool(){ return (window.__ps.havePool&&this.poolId)?{id:this.poolId,name:'Test',ownerUid:'u_owner',joinCode:'TEST23'}:null; },
  async getAllWeeks(){ const ms=(window.__ps.slow||{}).getAllWeeks; if(ms) await new Promise(r=>setTimeout(r,ms)); return []; },
  async getMembers(){ return (this.poolId&&this.user)?[{uid:this.user.uid,name:'Test'}]:[]; },   /* v1.78.0 joined means a member, as in the real roster */
  async getWeek(){ return []; },
  async getRevealed(){ return []; },
  async getTiebreaks(){ return {}; },
  async getStandings(){ return []; },
  async getScoringMode(){ return 'confidence'; },
  async getArchive(){ return []; },
  async myPicks(){ return {}; },
  async savePicks(){}, async saveTiebreak(){},
  watchWeek(){}, watchRevealed(wk, cb){ setTimeout(() => cb && cb([], wk), 0); },   /* a real listener always answers once */ watchAuth(cb){ cb(null); },
  async signOut(){}, async enablePush(){}, async refreshPushToken(){},
  async alertsHealthy(){ return true; },
};
`;

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, body, type = 'application/json') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

  if (u.pathname === '/__plan') {                 // test harness control
    let b = ''; for await (const c of req) b += c;
    plan = JSON.parse(b || '{}'); calls = []; return send(200, { ok: true });
  }
  if (u.pathname === '/__calls') return send(200, calls);

  if (u.pathname.startsWith('/api/')) {
    const name = u.pathname.slice(5);
    calls.push({ name, at: Date.now() });
    const p = plan[name] || {};
    if (p.delay) await new Promise(r => setTimeout(r, p.delay));
    if (p.hang) return;                            // never responds
    return send(p.status || 200, p.body ?? { ok: true });
  }

  if (u.pathname === '/firebase-init.js')
    return send(200, STUB, 'text/javascript');

  if (u.pathname === '/' || u.pathname === '/index.html')
    return send(200, fs.readFileSync(APP, 'utf8'), 'text/html');

  send(404, 'nope', 'text/plain');
});
srv.listen(8099, () => console.log('ready'));
