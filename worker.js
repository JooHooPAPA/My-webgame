/* 뿅뿅 월드 서버: Cloudflare Worker + Durable Object(SQLite)
   - 게임 파일(index.html)은 Workers 정적 파일로, /api/* 만 이 코드가 처리해요.
   - 순위, 복구 코드, 백업, 익명 플레이 통계, 운영자 도구(ADMIN_KEY 필요) */
import { DurableObject } from 'cloudflare:workers';
import { PAR, NAMES, RESERVED, capOf, SUS, challengeOf } from './games.js';

const NICK = /^[가-힣A-Za-z0-9]{2,6}$/;
const HEX = /^[0-9a-f]{32}$/;
const AVID = /^[A-Za-z0-9_-]{1,24}$/;
const TTID = /^[a-z0-9_]{1,24}$/; /* 칭호 이름표 */
const LIKE_CAP = 5, LIKE_PTS = 5; /* 하루에 포인트를 받는 좋아요 횟수 / 한 번에 받는 포인트 */
const KEYID = /^[A-Za-z0-9_]{1,24}$/;
const DAY = /^\d{4}-\d\d-\d\d$/;
const ALPHA = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const pts = (game, s) => Math.round(Math.min(2.5, s / PAR[game]) * 100);
const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');
const kst = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10); /* 한국 날짜 */
/* 주(월요일 0시 한국 시간 ~ 일요일 밤) 계산 */
const weekStart = (ms) => { const d = new Date(ms + 9 * 3600e3), dow = (d.getUTCDay() + 6) % 7; return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow)).toISOString().slice(0, 10); };
const weekEndMs = (w) => Date.parse(w + 'T00:00:00Z') + 7 * 864e5 - 9 * 3600e3;
const prevWeek = (w) => new Date(Date.parse(w + 'T00:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
/* 달(한국 시간 1일 0시 ~ 말일 밤) 계산 */
const monthOf = (ms) => kst(ms).slice(0, 7);
const monthStartMs = (m) => Date.parse(m + '-01T00:00:00Z') - 9 * 3600e3;
const monthEndMs = (m) => { const y = +m.slice(0, 4), mo = +m.slice(5, 7); return Date.UTC(y, mo, 1) - 9 * 3600e3; };
const prevMonth = (m) => { const y = +m.slice(0, 4), mo = +m.slice(5, 7); return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7); };
const WREWARD = [300, 200, 100];
const isGame = (g) => typeof g === 'string' && Object.prototype.hasOwnProperty.call(PAR, g);
const int = (v, max) => (Number.isFinite(v) ? Math.max(0, Math.min(max, Math.floor(v))) : 0);
const makeCode = () => { const a = new Uint8Array(10); crypto.getRandomValues(a); return [...a].map(x => ALPHA[x % 32]).join(''); };
const normCode = (c) => (typeof c === 'string' ? c.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');

/* 백업 데이터는 허용한 항목만 골라서 저장해요 */
/* 뿅뿅 하우스 방 꾸밈 (벽지·바닥·놓은 물건 최대 20개·데려온 친구 최대 3명). 모양과 범위만 확인해요. 모르는 물건은 화면에서 그냥 안 보여요 */
function cleanRoom(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  return {
    w: typeof r.w === 'string' && TTID.test(r.w) ? r.w : '',
    f: typeof r.f === 'string' && TTID.test(r.f) ? r.f : '',
    it: (Array.isArray(r.it) ? r.it : []).slice(0, 20)
      .filter(a => a && typeof a === 'object' && typeof a.i === 'string' && TTID.test(a.i) && Number.isFinite(a.x) && Number.isFinite(a.y))
      .map(a => ({ i: a.i, x: Math.max(0, Math.min(360, Math.round(a.x))), y: Math.max(0, Math.min(400, Math.round(a.y))), f: a.f ? 1 : 0 })),
    av: (Array.isArray(r.av) ? r.av : []).filter(x => typeof x === 'string' && AVID.test(x)).slice(0, 3),
  };
}

function cleanBackup(d) {
  if (!d || typeof d !== 'object') return null;
  const o = {};
  o.av = typeof d.av === 'string' && AVID.test(d.av) ? d.av : 'cat';
  o.owned = (Array.isArray(d.owned) ? d.owned : []).filter(x => typeof x === 'string' && AVID.test(x)).slice(0, 80);
  for (const k of ['pts', 'earned']) o[k] = int(d[k], 1e9);
  for (const k of ['total', 'recs', 'buys']) o[k] = int(d[k], 1e7);
  o.best = {}; o.plays = {};
  for (const g of Object.keys(PAR)) {
    if (d.best && Number.isFinite(d.best[g]) && d.best[g] > 0) o.best[g] = Math.min(capOf(g), Math.floor(d.best[g]));
    if (d.plays && Number.isFinite(d.plays[g]) && d.plays[g] > 0) o.plays[g] = int(d.plays[g], 1e7);
  }
  o.days = (Array.isArray(d.days) ? d.days : []).filter(x => typeof x === 'string' && DAY.test(x)).slice(-500);
  o.st = {};
  if (d.st && typeof d.st === 'object') for (const k of Object.keys(d.st).slice(0, 80)) if (KEYID.test(k) && Number.isFinite(d.st[k])) o.st[k] = Math.max(0, Math.min(1e9, d.st[k]));
  o.ach = {};
  if (d.ach && typeof d.ach === 'object') for (const k of Object.keys(d.ach).slice(0, 120)) {
    const a = d.ach[k];
    if (KEYID.test(k) && a && typeof a === 'object') o.ach[k] = { t: int(a.t, 4e12), claimed: !!a.claimed, seen: !!a.seen };
  }
  o.tl = (Array.isArray(d.tl) ? d.tl : []).filter(x => typeof x === 'string' && TTID.test(x)).slice(0, 200);
  o.ti = typeof d.ti === 'string' && TTID.test(d.ti) ? d.ti : '';
  for (const k of ['dcn', 'shr', 'wk1', 'wk3']) o[k] = int(d[k], 1e6);
  /* 뽑기: 뽑기권, 천장 횟수, 같은 캐릭터 여분 개수, 전환 보상 여부 */
  const dd = d.tk && typeof d.tk === 'object' ? d.tk : {}, pp = d.pt && typeof d.pt === 'object' ? d.pt : {};
  o.tk = { g: int(dd.g, 9999), s: int(dd.s, 9999) };
  o.pt = { gl: int(pp.gl, 999), gm: int(pp.gm, 999), sl: int(pp.sl, 999) };
  o.cp = {};
  if (d.cp && typeof d.cp === 'object') for (const k of Object.keys(d.cp).slice(0, 80)) if (AVID.test(k) && Number.isFinite(d.cp[k])) o.cp[k] = int(d.cp[k], 999);
  o.gn = int(d.gn, 1e6);
  o.conv = d.conv ? 1 : 0;
  o.ld = typeof d.ld === 'string' && DAY.test(d.ld) ? d.ld : '';
  o.dcd = (Array.isArray(d.dcd) ? d.dcd : []).filter(x => typeof x === 'string' && DAY.test(x)).slice(-80);
  /* 테두리: 얻은 테두리 목록, 장착한 테두리, 아바타별 별 단계 */
  o.fo = (Array.isArray(d.fo) ? d.fo : []).filter(x => typeof x === 'string' && TTID.test(x)).slice(0, 60);
  o.fe = typeof d.fe === 'string' && TTID.test(d.fe) ? d.fe : '';
  o.sr = {};
  if (d.sr && typeof d.sr === 'object') for (const k of Object.keys(d.sr).slice(0, 80)) if (AVID.test(k) && Number.isFinite(d.sr[k]) && d.sr[k] > 0) o.sr[k] = Math.min(11, Math.floor(d.sr[k]));
  /* 뿅뿅 하우스: 가진 아이템 개수, 방 꾸밈(벽지·바닥·놓은 물건·데려온 친구) */
  o.hi = {};
  if (d.hi && typeof d.hi === 'object' && !Array.isArray(d.hi)) for (const k of Object.keys(d.hi).slice(0, 80)) if (TTID.test(k) && Number.isFinite(d.hi[k]) && d.hi[k] > 0) o.hi[k] = Math.min(99, Math.floor(d.hi[k]));
  o.rm = cleanRoom(d.rm);
  o.sound = d.sound !== false;
  return o;
}

export class Ranking extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.hits = new Map();
    this.fails = new Map();
    const x = (q, ...a) => this.sql.exec(q, ...a);
    x(`CREATE TABLE IF NOT EXISTS players(k TEXT PRIMARY KEY, nick TEXT NOT NULL, h TEXT NOT NULL, av TEXT NOT NULL DEFAULT 'cat', total INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, seen INTEGER NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS scores(k TEXT NOT NULL, game TEXT NOT NULL, s INTEGER NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(k, game))`);
    x(`CREATE INDEX IF NOT EXISTS sc_game ON scores(game, s DESC, t ASC)`);
    x(`CREATE INDEX IF NOT EXISTS pl_total ON players(total DESC, created ASC)`);
    x(`CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)`);
    /* 1차 업데이트에서 추가된 표와 칸 */
    x(`CREATE TABLE IF NOT EXISTS devs(k TEXT NOT NULL, h TEXT NOT NULL, added INTEGER NOT NULL, PRIMARY KEY(k, h))`);
    x(`CREATE TABLE IF NOT EXISTS bk(k TEXT PRIMARY KEY, data TEXT NOT NULL, t INTEGER NOT NULL)`);
    x(`CREATE TABLE IF NOT EXISTS gp(game TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, sec INTEGER NOT NULL DEFAULT 0, sc INTEGER NOT NULL DEFAULT 0, mx INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(game, k))`);
    x(`CREATE TABLE IF NOT EXISTS act(day TEXT NOT NULL, k TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, k))`);
    x(`CREATE TABLE IF NOT EXISTS ban(k TEXT PRIMARY KEY, t INTEGER NOT NULL)`);
    /* 2차 업데이트: 주간/오늘의 도전 기록, 주간 보상 수령 기록 */
    x(`CREATE TABLE IF NOT EXISTS wk(per TEXT NOT NULL, k TEXT NOT NULL, game TEXT NOT NULL, s INTEGER NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(per, k, game))`);
    x(`CREATE INDEX IF NOT EXISTS wk_board ON wk(per, game, s DESC, t ASC)`);
    x(`CREATE TABLE IF NOT EXISTS wclaim(week TEXT NOT NULL, k TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(week, k))`);
    const ver = x(`SELECT v FROM meta WHERE k='schema'`).toArray()[0];
    if (!ver || Number(ver.v) < 2) {
      try { x(`ALTER TABLE players ADD COLUMN rh TEXT`); } catch (e) { /* 이미 있음 */ }
      try { x(`ALTER TABLE scores ADD COLUMN sus INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* 이미 있음 */ }
      x(`INSERT INTO meta(k,v) VALUES('schema','2') ON CONFLICT(k) DO UPDATE SET v='2'`);
    }
    /* 4차 업데이트: 칭호(닉네임 앞 뱃지) 칸, 월간 순위는 wk 표에 'M2026-12' 처럼 함께 담아요 */
    if (!ver || Number(ver.v) < 3) {
      try { x(`ALTER TABLE players ADD COLUMN tt TEXT`); } catch (e) { /* 이미 있음 */ }
      x(`INSERT INTO meta(k,v) VALUES('schema','3') ON CONFLICT(k) DO UPDATE SET v='3'`);
    }
    /* 6차 업데이트: 프로필 테두리(fr)와 장착한 아바타의 별 단계(sr) 칸 */
    if (!ver || Number(ver.v) < 4) {
      try { x(`ALTER TABLE players ADD COLUMN fr TEXT`); } catch (e) { /* 이미 있음 */ }
      try { x(`ALTER TABLE players ADD COLUMN sr INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* 이미 있음 */ }
      x(`INSERT INTO meta(k,v) VALUES('schema','4') ON CONFLICT(k) DO UPDATE SET v='4'`);
    }
    /* 8차 업데이트: 방 구경(방 모습 rm · 올린 시각 rmt · 받은 좋아요 수 lk)과 하루 좋아요 기록 */
    x(`CREATE TABLE IF NOT EXISTS likes(day TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, rw INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, a, b))`);
    if (!ver || Number(ver.v) < 5) {
      try { x(`ALTER TABLE players ADD COLUMN rm TEXT`); } catch (e) { /* 이미 있음 */ }
      try { x(`ALTER TABLE players ADD COLUMN rmt INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* 이미 있음 */ }
      try { x(`ALTER TABLE players ADD COLUMN lk INTEGER NOT NULL DEFAULT 0`); } catch (e) { /* 이미 있음 */ }
      x(`INSERT INTO meta(k,v) VALUES('schema','5') ON CONFLICT(k) DO UPDATE SET v='5'`);
    }
  }

  /* 같은 주소에서 1분에 정해진 횟수까지 (종류별로 따로 셈) */
  limit(ip, bucket, max) {
    const now = Date.now(), key = bucket + '|' + ip, a = (this.hits.get(key) || []).filter(t => now - t < 60000);
    a.push(now); this.hits.set(key, a);
    if (this.hits.size > 3000) for (const [k, v] of this.hits) if (!v.length || now - v[v.length - 1] > 60000) this.hits.delete(k);
    return a.length <= max;
  }

  /* 틀린 시도가 쌓이면 잠깐 막아요 (복구 코드 / 운영자 키) */
  locked(id, max, win) {
    const now = Date.now(), a = (this.fails.get(id) || []).filter(t => now - t < win);
    this.fails.set(id, a);
    return a.length >= max;
  }
  failed(id) {
    const a = this.fails.get(id) || []; a.push(Date.now()); this.fails.set(id, a);
    if (this.fails.size > 2000) { const now = Date.now(); for (const [k, v] of this.fails) if (!v.length || now - v[v.length - 1] > 3600e3) this.fails.delete(k); }
  }

  async auth(nick, key) {
    if (typeof nick !== 'string' || typeof key !== 'string' || !HEX.test(key)) return null;
    const k = nick.toLowerCase();
    const row = this.sql.exec('SELECT k, h FROM players WHERE k=?', k).toArray()[0];
    if (!row) return null;
    const h = await sha(key);
    if (row.h === h) return row.k;
    if (this.sql.exec('SELECT 1 AS o FROM devs WHERE k=? AND h=?', k, h).toArray().length) return row.k;
    return null;
  }

  async register(nick, key, av) {
    if (typeof nick !== 'string' || !NICK.test(nick)) return { err: 'nick' };
    if (typeof key !== 'string' || !HEX.test(key)) return { err: 'key' };
    if (typeof av !== 'string' || !AVID.test(av)) av = 'cat';
    const k = nick.toLowerCase();
    if (RESERVED.some(n => n.toLowerCase() === k)) return { err: 'taken' };
    if (this.sql.exec('SELECT 1 AS o FROM ban WHERE k=?', k).toArray().length) return { err: 'taken' };
    const h = await sha(key), row = this.sql.exec('SELECT h FROM players WHERE k=?', k).toArray()[0];
    if (row) {
      if (row.h === h || this.sql.exec('SELECT 1 AS o FROM devs WHERE k=? AND h=?', k, h).toArray().length) return { ok: 1, again: 1, rs: this.epochs() };
      return { err: 'taken' };
    }
    const now = Date.now();
    this.sql.exec('INSERT INTO players(k,nick,h,av,total,created,seen) VALUES(?,?,?,?,0,?,?)', k, nick, h, av, now, now);
    return { ok: 1, rs: this.epochs() };
  }

  async sync(nick, key, av, tt, fr, sr) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    if (typeof av === 'string' && AVID.test(av)) this.sql.exec('UPDATE players SET av=?, seen=? WHERE k=?', av, Date.now(), k);
    this.setTT(k, tt);
    this.setPF(k, fr, sr);
    return { ok: 1 };
  }

  /* 프로필 테두리 이름표와 별 단계 (꾸미기용이라 모양과 범위만 확인해요. 모르는 테두리는 화면에서 기본 테두리로 보여요) */
  setPF(k, fr, sr) {
    if (fr === undefined && sr === undefined) return;
    const f = typeof fr === 'string' && TTID.test(fr) ? fr : '';
    const r = Number.isFinite(sr) ? Math.max(0, Math.min(11, Math.floor(sr))) : 0;
    this.sql.exec('UPDATE players SET fr=?, sr=? WHERE k=?', f, r, k);
  }

  /* 장착한 칭호 (꾸미기용이라 모양만 확인해요. 모르는 칭호는 화면에서 그냥 안 보여요) */
  setTT(k, tt) {
    if (tt === undefined) return;
    this.sql.exec('UPDATE players SET tt=? WHERE k=?', typeof tt === 'string' && TTID.test(tt) ? tt : '', k);
  }

  /* ----- 뿅뿅 하우스: 방 올리기 · 방 목록 · 방 보기 · 좋아요 ----- */
  /* 내 방 모습을 올려요 (모두에게 공개). 받은 좋아요 수도 같이 돌려줘요 */
  async setRoom(nick, key, rm) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    const c = cleanRoom(rm);
    this.sql.exec('UPDATE players SET rm=?, rmt=? WHERE k=?', c ? JSON.stringify(c) : null, c ? Date.now() : 0, k);
    return { ok: 1, lk: this.sql.exec('SELECT lk FROM players WHERE k=?', k).one().lk };
  }

  /* 방 목록: s='hot'(좋아요 많은 순) 또는 'new'(최근에 꾸민 순). 물건이 하나도 없는 방은 빼요 */
  rooms(s) {
    const order = s === 'new' ? 'rmt DESC' : 'lk DESC, rmt DESC';
    const rows = [];
    for (const r of this.sql.exec(`SELECT nick, av, tt, fr, sr, lk, rmt, rm FROM players WHERE rm IS NOT NULL AND rmt>0 ORDER BY ${order} LIMIT 80`)) {
      let o = null; try { o = JSON.parse(r.rm); } catch (e) { /* 건너뜀 */ }
      const ic = o && Array.isArray(o.it) ? o.it.length : 0;
      if (!ic) continue;
      rows.push({ n: r.nick, k: r.av, t: r.tt || '', f: r.fr || '', r: r.sr || 0, lk: r.lk, ic, u: r.rmt });
      if (rows.length >= 20) break;
    }
    return { ok: 1, rows };
  }

  /* 한 사람의 방 보기 (내 방도 가능). 오늘 좋아요 했는지, 오늘 포인트를 받을 수 있는 남은 횟수도 같이 */
  async roomView(nick, key, target) {
    const me = await this.auth(nick, key);
    if (!me) return { err: 'auth' };
    if (typeof target !== 'string' || !NICK.test(target)) return { err: 'none' };
    const t = this.sql.exec('SELECT k, nick, av, tt, fr, sr, lk, rm FROM players WHERE k=?', target.toLowerCase()).toArray()[0];
    if (!t) return { err: 'none' };
    let rm = null; try { rm = t.rm ? JSON.parse(t.rm) : null; } catch (e) { /* 비어 있음 */ }
    const d = kst(Date.now());
    const liked = this.sql.exec('SELECT 1 AS o FROM likes WHERE day=? AND a=? AND b=?', d, me, t.k).toArray().length > 0;
    const used = this.sql.exec('SELECT COUNT(*) AS n FROM likes WHERE day=? AND a=? AND rw=1', d, me).one().n;
    return { ok: 1, n: t.nick, k: t.av, t: t.tt || '', f: t.fr || '', r: t.sr || 0, lk: t.lk, rm, liked, mine: t.k === me, left: Math.max(0, LIKE_CAP - used) };
  }

  /* 좋아요: 한 사람 방에 하루 한 번. 하루 LIKE_CAP 번까지는 포인트(LIKE_PTS)도 받아요. 내 방에는 못 눌러요 */
  async like(nick, key, target) {
    const me = await this.auth(nick, key);
    if (!me) return { err: 'auth' };
    if (typeof target !== 'string' || !NICK.test(target)) return { err: 'none' };
    const t = this.sql.exec('SELECT k, lk, rm FROM players WHERE k=?', target.toLowerCase()).toArray()[0];
    if (!t || !t.rm) return { err: 'none' };
    if (t.k === me) return { err: 'self' };
    const now = Date.now(), d = kst(now);
    if (this.sql.exec('SELECT 1 AS o FROM likes WHERE day=? AND a=? AND b=?', d, me, t.k).toArray().length) {
      const used = this.sql.exec('SELECT COUNT(*) AS n FROM likes WHERE day=? AND a=? AND rw=1', d, me).one().n;
      return { ok: 1, again: 1, reward: 0, lk: t.lk, left: Math.max(0, LIKE_CAP - used) };
    }
    const used = this.sql.exec('SELECT COUNT(*) AS n FROM likes WHERE day=? AND a=? AND rw=1', d, me).one().n;
    const rw = used < LIKE_CAP ? 1 : 0;
    this.sql.exec('INSERT INTO likes(day,a,b,rw) VALUES(?,?,?,?)', d, me, t.k, rw);
    this.sql.exec('UPDATE players SET lk=lk+1 WHERE k=?', t.k);
    this.sql.exec('DELETE FROM likes WHERE day<?', kst(now - 7 * 864e5));
    return { ok: 1, reward: rw ? LIKE_PTS : 0, lk: t.lk + 1, left: Math.max(0, LIKE_CAP - used - rw) };
  }

  recalc(k) {
    let total = 0;
    for (const r of this.sql.exec('SELECT game, s FROM scores WHERE k=?', k)) if (PAR[r.game]) total += pts(r.game, r.s);
    this.sql.exec('UPDATE players SET total=? WHERE k=?', total, k);
    return total;
  }

  /* 게임별 ‘기록 초기화’ 시각 { 게임: 시각 }. 앱이 이걸 보고 자기 폰에 남은 옛 기록을 정리해요 */
  epochs() {
    const r = this.sql.exec(`SELECT v FROM meta WHERE k='rs'`).toArray()[0];
    try { const o = r ? JSON.parse(r.v) : {}; return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
  }

  async score(nick, key, av, game, score, tt, rs, fr, sr) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    if (!isGame(game)) return { err: 'game' };
    /* 초기화 이후 한 번도 순위를 못 받아 본 앱이 옛 기록을 올리면 받지 않아요.
       옛 앱도 알아서 넘어가도록 err 는 'score' 로 두고, 새 앱은 reset 표시를 보고 폰의 옛 기록을 지워요 */
    const ep = this.epochs();
    if ((ep[game] || 0) > (Number.isFinite(rs) ? rs : 0)) return { err: 'score', reset: 1, rs: ep };
    if (!Number.isInteger(score) || score < 1 || score > capOf(game)) return { err: 'score' };
    const now = Date.now(), sus = score > PAR[game] * SUS ? 1 : 0;
    const old = this.sql.exec('SELECT s FROM scores WHERE k=? AND game=?', k, game).toArray()[0];
    let improved = false;
    if (!old) { this.sql.exec('INSERT INTO scores(k,game,s,t,sus) VALUES(?,?,?,?,?)', k, game, score, now, sus); improved = true; }
    else if (score > old.s) { this.sql.exec('UPDATE scores SET s=?, t=?, sus=? WHERE k=? AND game=?', score, now, sus, k, game); improved = true; }
    this.bump(k, game, score, now);
    this.setTT(k, tt);
    this.setPF(k, fr, sr);
    const total = this.recalc(k);
    if (typeof av === 'string' && AVID.test(av)) this.sql.exec('UPDATE players SET av=?, seen=? WHERE k=?', av, now, k);
    else this.sql.exec('UPDATE players SET seen=? WHERE k=?', now, k);
    const best = this.sql.exec('SELECT s FROM scores WHERE k=? AND game=?', k, game).one().s;
    return { ok: 1, improved, best, total };
  }

  /* 게임별 전체 플레이 횟수 (게임 선택 화면의 인기순 정렬용). 1분 동안은 기억해 둔 값을 줘요 */
  async popular() {
    const now = Date.now();
    if (this._pop && now - this._pop.t < 60000) return this._pop.v;
    const g = {};
    for (const r of this.sql.exec('SELECT game, SUM(n) n FROM gp GROUP BY game').toArray()) if (isGame(r.game) && r.n > 0) g[r.game] = r.n;
    const v = { ok: 1, g };
    this._pop = { t: now, v };
    return v;
  }

  /* 플레이 기록(몇 번 했는지, 얼마나 했는지)을 합계로만 쌓아요 */
  async plays(nick, key, ev) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    if (!Array.isArray(ev)) return { err: 'ev' };
    const agg = new Map();
    let cnt = 0;
    for (const e of ev.slice(0, 50)) {
      if (!e || typeof e !== 'object' || !isGame(e.g)) continue;
      const s = Number.isFinite(e.s) ? Math.max(0, Math.min(capOf(e.g), Math.floor(e.s))) : 0, d = int(e.d, 3600);
      const a = agg.get(e.g) || { n: 0, sec: 0, sc: 0, mx: 0 };
      a.n++; a.sec += d; a.sc += s; a.mx = Math.max(a.mx, s);
      agg.set(e.g, a); cnt++;
    }
    const now = Date.now();
    for (const [g, a] of agg) {
      this.bump(k, g, a.mx, now);
      this.sql.exec('INSERT INTO gp(game,k,n,sec,sc,mx,last) VALUES(?,?,?,?,?,?,?) ON CONFLICT(game,k) DO UPDATE SET n=n+excluded.n, sec=sec+excluded.sec, sc=sc+excluded.sc, mx=MAX(mx,excluded.mx), last=excluded.last', g, k, a.n, a.sec, a.sc, a.mx, now);
    }
    if (cnt) {
      this.sql.exec('INSERT INTO act(day,k,n) VALUES(?,?,?) ON CONFLICT(day,k) DO UPDATE SET n=n+excluded.n', kst(now), k, cnt);
      this.sql.exec('UPDATE players SET seen=? WHERE k=?', now, k);
    }
    return { ok: 1, n: cnt };
  }

  /* 이번 주 / 오늘의 도전 최고 기록 갱신 */
  bump(k, game, s, now) {
    if (!(s > 0)) return;
    const d = kst(now);
    const up = (per) => this.sql.exec('INSERT INTO wk(per,k,game,s,t) VALUES(?,?,?,?,?) ON CONFLICT(per,k,game) DO UPDATE SET s=excluded.s, t=excluded.t WHERE excluded.s > wk.s', per, k, game, s, now);
    this.ensureMonth(now);
    up('W' + weekStart(now));
    up('M' + monthOf(now));
    if (game === challengeOf(d)) up('D' + d);
  }

  /* 월간 순위: 업데이트 직후 처음 한 번, 이번 달에 세운 기록을 누적 기록에서 가져와 채워요 */
  ensureMonth(now) {
    const m = monthOf(now), got = this.sql.exec(`SELECT v FROM meta WHERE k='mseed'`).toArray()[0];
    if (got && got.v === m) return;
    this.sql.exec(`INSERT OR IGNORE INTO wk(per,k,game,s,t) SELECT ?, k, game, s, t FROM scores WHERE t>=?`, 'M' + m, monthStartMs(m));
    this.sql.exec(`INSERT INTO meta(k,v) VALUES('mseed',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, m);
  }

  /* 한 주의 종합 점수 순위 (진짜 플레이어만) */
  weekTotals(per, n) {
    const m = new Map();
    for (const r of this.sql.exec('SELECT k, game, s FROM wk WHERE per=?', per)) if (PAR[r.game]) m.set(r.k, (m.get(r.k) || 0) + pts(r.game, r.s));
    const all = [...m].map(([k, s]) => ({ k, s })).filter(r => r.s > 0).sort((a, b) => b.s - a.s || (a.k < b.k ? -1 : 1));
    const out = [];
    for (const r of all.slice(0, n)) {
      const p = this.sql.exec('SELECT nick, av, tt, fr, sr FROM players WHERE k=?', r.k).toArray()[0];
      if (p) out.push({ k: r.k, n: p.nick, a: p.av, t: p.tt || '', f: p.fr || '', r: p.sr || 0, s: r.s });
    }
    return { rows: out, count: all.length };
  }

  /* 이번 주 순위표 + 오늘의 도전 순위표 + 지난주 1~3위 */
  weekly(now) {
    const w = weekStart(now), d = kst(now), ch = challengeOf(d), per = 'W' + w;
    const boards = {};
    for (const g of Object.keys(PAR)) boards[g] = this.sql.exec('SELECT p.nick AS n, p.av AS k, p.tt AS t, p.fr AS f, p.sr AS r, x.s AS s FROM wk x JOIN players p ON p.k=x.k WHERE x.per=? AND x.game=? ORDER BY x.s DESC, x.t ASC LIMIT 30', per, g).toArray();
    const overall = this.weekTotals(per, 50).rows.map(r => ({ n: r.n, k: r.a, t: r.t, f: r.f, r: r.r, s: r.s }));
    const dboard = this.sql.exec('SELECT p.nick AS n, p.av AS k, p.tt AS t, p.fr AS f, p.sr AS r, x.s AS s FROM wk x JOIN players p ON p.k=x.k WHERE x.per=? AND x.game=? ORDER BY x.s DESC, x.t ASC LIMIT 30', 'D' + d, ch).toArray();
    const lw = prevWeek(w), top = this.weekTotals('W' + lw, 3).rows.map(r => ({ n: r.n, k: r.a, t: r.t, f: r.f, r: r.r, s: r.s }));
    return { week: w, end: weekEndMs(w), day: d, ch, boards, overall, dboard, last: { week: lw, top } };
  }

  /* 월간 순위표 + 지난달 1~3위 (보상은 없어요) */
  monthly(now) {
    this.ensureMonth(now);
    const m = monthOf(now), per = 'M' + m, boards = {};
    for (const g of Object.keys(PAR)) boards[g] = this.sql.exec('SELECT p.nick AS n, p.av AS k, p.tt AS t, p.fr AS f, p.sr AS r, x.s AS s FROM wk x JOIN players p ON p.k=x.k WHERE x.per=? AND x.game=? ORDER BY x.s DESC, x.t ASC LIMIT 30', per, g).toArray();
    const overall = this.weekTotals(per, 50).rows.map(r => ({ n: r.n, k: r.a, t: r.t, f: r.f, r: r.r, s: r.s }));
    const lm = prevMonth(m), top = this.weekTotals('M' + lm, 3).rows.map(r => ({ n: r.n, k: r.a, t: r.t, f: r.f, r: r.r, s: r.s }));
    return { month: m, end: monthEndMs(m), boards, overall, last: { month: lm, top } };
  }

  /* 지난주 1~3위 보상 (한 번만 받을 수 있어요. 둘 이상 참가한 주만) */
  async wclaim(nick, key) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    const week = prevWeek(weekStart(Date.now()));
    if (this.sql.exec('SELECT 1 AS o FROM wclaim WHERE week=? AND k=?', week, k).toArray().length) return { ok: 1, none: 1 };
    const t = this.weekTotals('W' + week, 3);
    const i = t.rows.findIndex(r => r.k === k);
    if (t.count < 2 || i < 0) return { ok: 1, none: 1 };
    this.sql.exec('INSERT INTO wclaim(week,k,t) VALUES(?,?,?)', week, k, Date.now());
    return { ok: 1, week, rank: i + 1, pts: WREWARD[i] };
  }

  async backup(nick, key, data, rs) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    const d = cleanBackup(data);
    if (!d) return { err: 'data' };
    /* 초기화된 게임의 기록은, 그 사실을 아직 모르는 앱(옛 앱 포함)이 보낸 백업에서는 빼요.
       안 그러면 복구 코드로 옛 기록이 되살아날 수 있어요 */
    const ep = this.epochs(), known = rs && typeof rs === 'object' ? rs : {};
    for (const g of Object.keys(ep)) if (ep[g] > (Number(known[g]) || 0)) delete d.best[g];
    this.sql.exec('INSERT INTO bk(k,data,t) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET data=excluded.data, t=excluded.t', k, JSON.stringify(d), Date.now());
    return { ok: 1 };
  }

  /* 복구 코드: 서버에는 코드의 해시만 저장하고, 코드 자체는 만든 순간 한 번만 알려줘요 */
  async recovery(nick, key) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    const code = makeCode();
    this.sql.exec('UPDATE players SET rh=? WHERE k=?', await sha('rc|' + k + '|' + code), k);
    return { ok: 1, code };
  }

  /* 새 폰에서: 닉네임 + 복구 코드 -> 이 기기의 새 열쇠를 등록하고 기록을 돌려줘요 */
  async restore(nick, code, key) {
    if (typeof nick !== 'string' || !NICK.test(nick) || typeof key !== 'string' || !HEX.test(key)) return { err: 'bad' };
    const k = nick.toLowerCase(), c = normCode(code);
    if (this.locked('rs|' + k, 8, 600e3)) return { err: 'locked' };
    const row = this.sql.exec('SELECT k, nick, av, rh FROM players WHERE k=?', k).toArray()[0];
    if (!row || !row.rh || c.length !== 10 || row.rh !== await sha('rc|' + k + '|' + c)) { this.failed('rs|' + k); return { err: 'bad' }; }
    const now = Date.now();
    this.sql.exec('INSERT INTO devs(k,h,added) VALUES(?,?,?) ON CONFLICT(k,h) DO NOTHING', k, await sha(key), now);
    this.sql.exec('DELETE FROM devs WHERE k=? AND h NOT IN (SELECT h FROM devs WHERE k=? ORDER BY added DESC LIMIT 5)', k, k);
    this.sql.exec('UPDATE players SET seen=? WHERE k=?', now, k);
    const best = {};
    for (const r of this.sql.exec('SELECT game, s FROM scores WHERE k=?', k)) best[r.game] = r.s;
    const b = this.sql.exec('SELECT data FROM bk WHERE k=?', k).toArray()[0];
    let backup = null;
    if (b) { try { backup = JSON.parse(b.data); } catch (e) { backup = null; } }
    return { ok: 1, nick: row.nick, av: row.av, best, backup, rs: this.epochs() };
  }

  rows(game, n) {
    return this.sql.exec('SELECT p.nick AS n, p.av AS k, p.tt AS t, p.fr AS f, p.sr AS r, s.s AS s FROM scores s JOIN players p ON p.k=s.k WHERE s.game=? ORDER BY s.s DESC, s.t ASC LIMIT ?', game, n).toArray();
  }

  board(game) {
    if (!isGame(game)) return { err: 'game' };
    return { rows: this.rows(game, 50) };
  }

  /* 모든 게임 상위 30명 + 종합 상위 50명을 한 번에 */
  boards() {
    const boards = {};
    for (const g of Object.keys(PAR)) boards[g] = this.rows(g, 30);
    const overall = this.sql.exec('SELECT nick AS n, av AS k, tt AS t, fr AS f, sr AS r, total AS s FROM players WHERE total>0 ORDER BY total DESC, created ASC LIMIT 50').toArray();
    return { boards, overall, rs: this.epochs() };
  }

  /* ---------- 운영자 전용 (키 확인은 바깥에서 끝낸 뒤 불려요) ---------- */
  adminLocked(ip) { return this.locked('ad|' + ip, 8, 600e3); }
  adminFail(ip) { this.failed('ad|' + ip); }

  admin(op, a) {
    const x = (q, ...p) => this.sql.exec(q, ...p);
    const now = Date.now();
    if (op === 'stats') {
      const one = (q, ...p) => x(q, ...p).toArray()[0] || {};
      const players = one('SELECT COUNT(*) c FROM players').c;
      const withPlay = one('SELECT COUNT(DISTINCT k) c FROM act').c;
      const new7 = one('SELECT COUNT(*) c FROM players WHERE created>?', now - 7 * 864e5).c;
      const days = [];
      for (let i = 0; i < 7; i++) {
        const d = kst(now - i * 864e5), r = one('SELECT COUNT(*) p, COALESCE(SUM(n),0) n FROM act WHERE day=?', d);
        days.push({ day: d, players: r.p, plays: r.n });
      }
      const d1 = one(`WITH f AS (SELECT k, MIN(day) d FROM act GROUP BY k)
        SELECT COUNT(*) base, COALESCE(SUM(CASE WHEN EXISTS(SELECT 1 FROM act a WHERE a.k=f.k AND a.day=date(f.d,'+1 day')) THEN 1 ELSE 0 END),0) ret
        FROM f WHERE d<=date(?, '-1 day')`, kst(now));
      const gm = new Map(x(`SELECT game, SUM(n) plays, COUNT(*) players, SUM(sec) sec, SUM(sc) sc, SUM(CASE WHEN n=1 THEN 1 ELSE 0 END) once, SUM(CASE WHEN n>=3 THEN 1 ELSE 0 END) rep FROM gp GROUP BY game`).toArray().map(r => [r.game, r]));
      const games = Object.keys(PAR).map(g => {
        const r = gm.get(g) || { plays: 0, players: 0, sec: 0, sc: 0, once: 0, rep: 0 };
        return { game: g, plays: r.plays, players: r.players, avgSec: r.plays ? Math.round(r.sec / r.plays) : 0, avgRatio: r.plays ? Math.round(r.sc / r.plays / PAR[g] * 100) : 0, once: r.once, rep: r.rep };
      });
      const flagged = one('SELECT COUNT(*) c FROM scores WHERE sus=1').c;
      return { ok: 1, players, withPlay, new7, days, d1: { base: d1.base || 0, ret: d1.ret || 0 }, games, flagged, rs: this.epochs() };
    }
    if (op === 'players') {
      return { ok: 1, rows: x(`SELECT p.nick n, p.av av, p.total total, p.created created, p.seen seen, (SELECT COUNT(*) FROM scores s WHERE s.k=p.k) sc, (SELECT COUNT(*) FROM scores s WHERE s.k=p.k AND s.sus=1) sus, (SELECT COALESCE(SUM(n),0) FROM gp WHERE gp.k=p.k) plays FROM players p ORDER BY p.seen DESC LIMIT 300`).toArray() };
    }
    if (op === 'flags') {
      return { ok: 1, rows: x(`SELECT p.nick n, s.game game, s.s s, s.t t FROM scores s JOIN players p ON p.k=s.k WHERE s.sus=1 ORDER BY s.t DESC LIMIT 200`).toArray().map(r => ({ ...r, par: PAR[r.game] })) };
    }
    if (op === 'scores') {
      const k = String(a.nick || '').toLowerCase();
      return { ok: 1, rows: x('SELECT game, s, sus FROM scores WHERE k=? ORDER BY game', k).toArray() };
    }
    if (op === 'delscore') {
      const k = String(a.nick || '').toLowerCase();
      if (!isGame(a.game)) return { err: 'game' };
      x('DELETE FROM scores WHERE k=? AND game=?', k, a.game);
      x('DELETE FROM wk WHERE k=? AND game=?', k, a.game);
      return { ok: 1, total: this.recalc(k) };
    }
    /* 게임 하나의 기록을 처음부터 다시 시작해요. go 가 true 가 아니면 지우지 않고 ‘미리보기’만 돌려줘요.
       지우는 것: 누적 기록, 이번 주·이번 달·오늘의 도전 순위 기록, 백업 속 그 게임 최고 기록
       그대로 두는 것: 포인트, 아바타, 업적, 칭호, 지난 주·지난 달 순위(이미 끝난 보상 기준) */
    if (op === 'resetgame') {
      const g = a.game;
      if (!isGame(g)) return { err: 'game' };
      const one = (q, ...p) => x(q, ...p).toArray()[0] || {};
      const wkWhere = `game=? AND (per=? OR per=? OR per LIKE 'D%')`, wp = [g, 'W' + weekStart(now), 'M' + monthOf(now)];
      const bkHit = () => x('SELECT k, data FROM bk').toArray().filter(r => { try { const d = JSON.parse(r.data); return d && d.best && d.best[g] !== undefined; } catch (e) { return false; } });
      if (a.go !== true) {
        return {
          ok: 1, dry: 1, game: g,
          scores: one('SELECT COUNT(*) c FROM scores WHERE game=?', g).c,
          wk: one(`SELECT COUNT(*) c FROM wk WHERE ${wkWhere}`, ...wp).c,
          bk: bkHit().length,
          gp: one('SELECT COUNT(*) c FROM gp WHERE game=?', g).c,
          top: x('SELECT p.nick n, s.s s FROM scores s JOIN players p ON p.k=s.k WHERE s.game=? ORDER BY s.s DESC, s.t ASC LIMIT 5', g).toArray(),
          last: this.epochs()[g] || 0,
        };
      }
      const removedScores = x('SELECT p.nick n, s.s s, s.t t, s.sus sus FROM scores s JOIN players p ON p.k=s.k WHERE s.game=? ORDER BY s.s DESC, s.t ASC', g).toArray();
      const removedWk = x(`SELECT w.per per, p.nick n, w.s s, w.t t FROM wk w JOIN players p ON p.k=w.k WHERE w.game=? AND (w.per=? OR w.per=? OR w.per LIKE 'D%') ORDER BY w.per, w.s DESC`, ...wp).toArray();
      const keys = x('SELECT k FROM scores WHERE game=?', g).toArray().map(r => r.k);
      x('DELETE FROM scores WHERE game=?', g);
      x(`DELETE FROM wk WHERE ${wkWhere}`, ...wp);
      for (const k of keys) this.recalc(k);
      let bks = 0;
      for (const r of bkHit()) { const d = JSON.parse(r.data); delete d.best[g]; x('UPDATE bk SET data=? WHERE k=?', JSON.stringify(d), r.k); bks++; }
      if (a.stats === true) x('DELETE FROM gp WHERE game=?', g);
      const ep = this.epochs();
      ep[g] = Math.max(now, (ep[g] || 0) + 1);
      x(`INSERT INTO meta(k,v) VALUES('rs',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, JSON.stringify(ep));
      return { ok: 1, game: g, at: ep[g], scores: removedScores.length, wk: removedWk.length, bk: bks, stats: a.stats === true, removed: { scores: removedScores, wk: removedWk } };
    }
    if (op === 'delplayer') {
      const k = String(a.nick || '').toLowerCase();
      if (!x('SELECT 1 AS o FROM players WHERE k=?', k).toArray().length) return { err: 'none' };
      for (const t of ['scores', 'devs', 'bk', 'gp', 'act', 'wk', 'wclaim', 'players']) x(`DELETE FROM ${t} WHERE k=?`, k);
      if (a.ban) x('INSERT INTO ban(k,t) VALUES(?,?) ON CONFLICT(k) DO NOTHING', k, now);
      return { ok: 1 };
    }
    return { err: 'op' };
  }
}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

/* 요청 종류별: [본문 최대 글자, 1분에 허용 횟수] */
const ROUTES = {
  '/api/register': [600, 30], '/api/score': [600, 90], '/api/sync': [600, 90],
  '/api/plays': [5000, 90], '/api/backup': [24000, 40],
  '/api/recovery': [600, 20], '/api/restore': [600, 15], '/api/wclaim': [600, 20],
  '/api/room': [3000, 40], '/api/room/view': [600, 90], '/api/room/like': [600, 40],
};

/* 도전장 링크(/?c=게임~점수~닉네임)로 들어오면, 카카오톡 같은 곳에 뜨는 미리보기 문구를 그 기록으로 바꿔요.
   그림은 모두 같은 대표 이미지(og.png)예요. 값은 모양을 확인한 것만 쓰고, 이상하면 기본 미리보기 그대로 보여줘요. */
async function inviteCard(request, env, url) {
  const res = await env.ASSETS.fetch(request);
  const [id, sc, nk] = String(url.searchParams.get('c') || '').split('~');
  const n = Number(sc);
  if (!isGame(id) || !Number.isInteger(n) || n < 1 || n > capOf(id) || !NICK.test(nk || '')) return res;
  const title = `${nk}님이 '${NAMES[id]}'에서 ${n.toLocaleString('en-US')}점!`;
  const desc = '나를 이겨볼래? 뿅뿅 월드에서 바로 도전해요.';
  const set = (v) => ({ element(e) { e.setAttribute('content', v); } });
  const out = new HTMLRewriter()
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="description"]', set(title + ' ' + desc))
    .on('meta[property="og:url"]', set(request.url))
    .transform(res);
  const h = new Headers(out.headers);
  h.delete('etag'); h.set('cache-control', 'no-cache');
  return new Response(out.body, { status: out.status, headers: h });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      if (!env.ASSETS) return new Response('Not found', { status: 404 });
      if (request.method === 'GET' && url.pathname === '/' && url.searchParams.has('c')) return inviteCard(request, env, url);
      return env.ASSETS.fetch(request);
    }
    try {
      const rk = env.RANK.get(env.RANK.idFromName('main'));
      const p = url.pathname;
      if (request.method === 'GET') {
        if (p === '/api/ping') return json({ ok: 1 });
        if (p === '/api/board') return json(await rk.board(url.searchParams.get('game') || ''));
        if (p === '/api/boards') return json(await rk.boards());
        if (p === '/api/wk') return json(await rk.weekly(Date.now()));
        if (p === '/api/mo') return json(await rk.monthly(Date.now()));
        if (p === '/api/rooms') return json(await rk.rooms(url.searchParams.get('s') || 'hot'));
        if (p === '/api/popular') return json(await rk.popular());
        return json({ err: 'notfound' }, 404);
      }
      if (request.method !== 'POST') return json({ err: 'method' }, 405);
      const ip = request.headers.get('cf-connecting-ip') || 'x';
      const isAdmin = p.startsWith('/api/admin/');
      const rule = isAdmin ? [1500, 120] : ROUTES[p];
      if (!rule) return json({ err: 'notfound' }, 404);
      const text = await request.text();
      if (text.length > rule[0]) return json({ err: 'big' }, 413);
      let b; try { b = JSON.parse(text); } catch { return json({ err: 'json' }, 400); }
      if (!b || typeof b !== 'object') return json({ err: 'json' }, 400);
      if (!(await rk.limit(ip, isAdmin ? 'admin' : p, rule[1]))) return json({ err: 'slow' }, 429);

      if (isAdmin) {
        /* 운영자 키는 Cloudflare 설정(ADMIN_KEY 비밀값)에만 있어요. 없으면 이 기능은 꺼진 채로 있어요. */
        if (typeof env.ADMIN_KEY !== 'string' || env.ADMIN_KEY.length < 8) return json({ err: 'notfound' }, 404);
        if (await rk.adminLocked(ip)) return json({ err: 'slow' }, 429);
        if (typeof b.key !== 'string' || (await sha('adm|' + b.key)) !== (await sha('adm|' + env.ADMIN_KEY))) {
          await rk.adminFail(ip);
          return json({ err: 'auth' }, 401);
        }
        return json(await rk.admin(p.slice('/api/admin/'.length), b));
      }

      if (p === '/api/register') return json(await rk.register(b.nick, b.key, b.av));
      if (p === '/api/score') return json(await rk.score(b.nick, b.key, b.av, b.game, b.score, b.tt, b.rs, b.fr, b.sr));
      if (p === '/api/sync') return json(await rk.sync(b.nick, b.key, b.av, b.tt, b.fr, b.sr));
      if (p === '/api/plays') return json(await rk.plays(b.nick, b.key, b.ev));
      if (p === '/api/backup') return json(await rk.backup(b.nick, b.key, b.data, b.rs));
      if (p === '/api/recovery') return json(await rk.recovery(b.nick, b.key));
      if (p === '/api/restore') return json(await rk.restore(b.nick, b.code, b.key));
      if (p === '/api/wclaim') return json(await rk.wclaim(b.nick, b.key));
      if (p === '/api/room') return json(await rk.setRoom(b.nick, b.key, b.rm));
      if (p === '/api/room/view') return json(await rk.roomView(b.nick, b.key, b.who));
      if (p === '/api/room/like') return json(await rk.like(b.nick, b.key, b.who));
      return json({ err: 'notfound' }, 404);
    } catch (e) {
      return json({ err: 'server' }, 500);
    }
  },
};
