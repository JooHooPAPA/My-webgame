/* 뿅뿅 월드 순위 서버: Cloudflare Worker + Durable Object(SQLite)
   - 게임 파일(index.html)은 Workers 정적 파일로, /api/* 만 이 코드가 처리해요. */
import { DurableObject } from 'cloudflare:workers';
import { PAR, RESERVED } from './games.js';

const NICK = /^[가-힣A-Za-z0-9]{2,6}$/;
const HEX = /^[0-9a-f]{32}$/;
const AVID = /^[A-Za-z0-9_-]{1,24}$/;
const pts = (game, s) => Math.round(Math.min(2.5, s / PAR[game]) * 100);
const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');

export class Ranking extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.hits = new Map();
    this.sql.exec(`CREATE TABLE IF NOT EXISTS players(k TEXT PRIMARY KEY, nick TEXT NOT NULL, h TEXT NOT NULL, av TEXT NOT NULL DEFAULT 'cat', total INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, seen INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS scores(k TEXT NOT NULL, game TEXT NOT NULL, s INTEGER NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(k, game))`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS sc_game ON scores(game, s DESC, t ASC)`);
    this.sql.exec(`CREATE INDEX IF NOT EXISTS pl_total ON players(total DESC, created ASC)`);
  }

  /* 같은 주소에서 1분에 쓰기 요청 40번까지 */
  limit(ip) {
    const now = Date.now(), a = (this.hits.get(ip) || []).filter(t => now - t < 60000);
    a.push(now); this.hits.set(ip, a);
    if (this.hits.size > 2000) for (const [k, v] of this.hits) if (!v.length || now - v[v.length - 1] > 60000) this.hits.delete(k);
    return a.length <= 40;
  }

  async auth(nick, key) {
    if (typeof nick !== 'string' || typeof key !== 'string' || !HEX.test(key)) return null;
    const k = nick.toLowerCase();
    const row = this.sql.exec('SELECT k, h FROM players WHERE k=?', k).toArray()[0];
    if (!row || row.h !== await sha(key)) return null;
    return row.k;
  }

  async register(nick, key, av) {
    if (typeof nick !== 'string' || !NICK.test(nick)) return { err: 'nick' };
    if (typeof key !== 'string' || !HEX.test(key)) return { err: 'key' };
    if (typeof av !== 'string' || !AVID.test(av)) av = 'cat';
    const k = nick.toLowerCase();
    if (RESERVED.some(n => n.toLowerCase() === k)) return { err: 'taken' };
    const h = await sha(key), row = this.sql.exec('SELECT h FROM players WHERE k=?', k).toArray()[0];
    if (row) return row.h === h ? { ok: 1, again: 1 } : { err: 'taken' };
    const now = Date.now();
    this.sql.exec('INSERT INTO players(k,nick,h,av,total,created,seen) VALUES(?,?,?,?,0,?,?)', k, nick, h, av, now, now);
    return { ok: 1 };
  }

  async sync(nick, key, av) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    if (typeof av === 'string' && AVID.test(av)) this.sql.exec('UPDATE players SET av=?, seen=? WHERE k=?', av, Date.now(), k);
    return { ok: 1 };
  }

  async score(nick, key, av, game, score) {
    const k = await this.auth(nick, key);
    if (!k) return { err: 'auth' };
    if (!Object.prototype.hasOwnProperty.call(PAR, game)) return { err: 'game' };
    if (!Number.isInteger(score) || score < 1 || score > PAR[game] * 40) return { err: 'score' };
    const now = Date.now(), old = this.sql.exec('SELECT s FROM scores WHERE k=? AND game=?', k, game).toArray()[0];
    let improved = false;
    if (!old) { this.sql.exec('INSERT INTO scores(k,game,s,t) VALUES(?,?,?,?)', k, game, score, now); improved = true; }
    else if (score > old.s) { this.sql.exec('UPDATE scores SET s=?, t=? WHERE k=? AND game=?', score, now, k, game); improved = true; }
    let total = 0;
    for (const r of this.sql.exec('SELECT game, s FROM scores WHERE k=?', k)) if (PAR[r.game]) total += pts(r.game, r.s);
    this.sql.exec('UPDATE players SET total=?, seen=?' + (typeof av === 'string' && AVID.test(av) ? ', av=?' : '') + ' WHERE k=?', ...[total, now, ...(typeof av === 'string' && AVID.test(av) ? [av] : []), k]);
    const best = this.sql.exec('SELECT s FROM scores WHERE k=? AND game=?', k, game).one().s;
    return { ok: 1, improved, best, total };
  }

  rows(game, n) {
    return this.sql.exec('SELECT p.nick AS n, p.av AS k, s.s AS s FROM scores s JOIN players p ON p.k=s.k WHERE s.game=? ORDER BY s.s DESC, s.t ASC LIMIT ?', game, n).toArray();
  }

  board(game) {
    if (!Object.prototype.hasOwnProperty.call(PAR, game)) return { err: 'game' };
    return { rows: this.rows(game, 50) };
  }

  /* 모든 게임 상위 30명 + 종합 상위 50명을 한 번에 */
  boards() {
    const boards = {};
    for (const g of Object.keys(PAR)) boards[g] = this.rows(g, 30);
    const overall = this.sql.exec('SELECT nick AS n, av AS k, total AS s FROM players WHERE total>0 ORDER BY total DESC, created ASC LIMIT 50').toArray();
    return { boards, overall };
  }
}

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    try {
      const rk = env.RANK.get(env.RANK.idFromName('main'));
      const p = url.pathname;
      if (request.method === 'GET') {
        if (p === '/api/ping') return json({ ok: 1 });
        if (p === '/api/board') return json(await rk.board(url.searchParams.get('game') || ''));
        if (p === '/api/boards') return json(await rk.boards());
        return json({ err: 'notfound' }, 404);
      }
      if (request.method !== 'POST') return json({ err: 'method' }, 405);
      const text = await request.text();
      if (text.length > 2000) return json({ err: 'big' }, 413);
      let b; try { b = JSON.parse(text); } catch { return json({ err: 'json' }, 400); }
      if (!b || typeof b !== 'object') return json({ err: 'json' }, 400);
      const ip = request.headers.get('cf-connecting-ip') || 'x';
      if (!(await rk.limit(ip))) return json({ err: 'slow' }, 429);
      if (p === '/api/register') return json(await rk.register(b.nick, b.key, b.av));
      if (p === '/api/score') return json(await rk.score(b.nick, b.key, b.av, b.game, b.score));
      if (p === '/api/sync') return json(await rk.sync(b.nick, b.key, b.av));
      return json({ err: 'notfound' }, 404);
    } catch (e) {
      return json({ err: 'server' }, 500);
    }
  },
};
