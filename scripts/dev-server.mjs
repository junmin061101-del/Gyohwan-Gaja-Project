// Local test server: serves the site and the /api functions with in-memory stand-ins for
// Upstash Redis, email and text messages, so everything runs without real accounts or keys.
//   node scripts/dev-server.mjs            → http://localhost:8790
//   GET /__mails                           → emails the app "sent"
//   GET /__keys                            → keys currently in the fake Redis
//   GET /__toss                            → card payments "confirmed" or "cancelled" (NO_PAY=1 runs without payments)
//   /__claude, /__rc                       → stand-ins for the Claude API (asks the app one tool, then answers) and RevenueCat
//   POST /__rc/buy {user}                  → pretend that user bought one AI token in the store
// Never deploy this file; Vercel only runs files under /api.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), PORT = Number(process.env.PORT || 8790);
const db = new Map(), exp = new Map(), mails = [], tossLog = [];
const alive = k => { if (exp.has(k) && Date.now() > exp.get(k)) { db.delete(k); exp.delete(k); } return db.has(k); };
const J = k => (alive(k) ? JSON.parse(db.get(k)) : null);
function cmd([c, ...x]) {
  const C = c.toUpperCase();
  if (C === 'GET') return alive(x[0]) ? db.get(x[0]) : null;
  if (C === 'SET') { const [k, v, ...o] = x; const O = o.map(String); if (O.includes('NX') && alive(k)) return null; db.set(k, String(v)); const i = O.indexOf('EX'); if (i >= 0) exp.set(k, Date.now() + Number(O[i + 1]) * 1000); else if (!O.includes('KEEPTTL')) exp.delete(k); return 'OK'; }
  if (C === 'DEL') { let n = 0; for (const k of x) { if (alive(k)) n++; db.delete(k); exp.delete(k); } return n; }
  if (C === 'INCRBY') { const v = (alive(x[0]) ? Number(db.get(x[0])) : 0) + Number(x[1]); db.set(x[0], String(v)); return v; }
  if (C === 'INCR') { const v = (alive(x[0]) ? Number(db.get(x[0])) : 0) + 1; db.set(x[0], String(v)); return v; }
  if (C === 'DECR') { const v = (alive(x[0]) ? Number(db.get(x[0])) : 0) - 1; db.set(x[0], String(v)); return v; }
  if (C === 'TTL') { if (!alive(x[0])) return -2; return exp.has(x[0]) ? Math.ceil((exp.get(x[0]) - Date.now()) / 1000) : -1; }
  if (C === 'EXPIRE') { if (!alive(x[0])) return 0; exp.set(x[0], Date.now() + Number(x[1]) * 1000); return 1; }
  if (C === 'MGET') return x.map(k => (alive(k) ? db.get(k) : null));
  if (C === 'HSET') { const h = J(x[0]) || {}; const n = x[1] in h ? 0 : 1; h[x[1]] = String(x[2]); db.set(x[0], JSON.stringify(h)); return n; }
  if (C === 'HGET') { const h = J(x[0]); return h && x[1] in h ? h[x[1]] : null; }
  if (C === 'HGETALL') { const h = J(x[0]); return h ? Object.entries(h).flat() : []; }
  if (C === 'HDEL') { const h = J(x[0]); if (!h) return 0; const n = x[1] in h ? 1 : 0; delete h[x[1]]; db.set(x[0], JSON.stringify(h)); return n; }
  if (C === 'SCAN') { const re = new RegExp('^' + String(x[2]).split('*').map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'); return ['0', [...db.keys()].filter(k => alive(k) && re.test(k))]; }
  if (C === 'LPUSH') { const l = J(x[0]) || []; l.unshift(...x.slice(1).map(String).reverse()); db.set(x[0], JSON.stringify(l)); return l.length; }
  if (C === 'LTRIM') { const l = J(x[0]); if (l) db.set(x[0], JSON.stringify(l.slice(+x[1], +x[2] + 1))); return 'OK'; }
  if (C === 'LREM') { const l = J(x[0]); if (!l) return 0; const n = l.filter(v => v === String(x[2])).length; db.set(x[0], JSON.stringify(l.filter(v => v !== String(x[2])))); return n; }
  if (C === 'LRANGE') { const l = J(x[0]); if (!l) return []; const e = +x[2] < 0 ? l.length + +x[2] + 1 : +x[2] + 1; return l.slice(+x[1], e); }
  throw new Error('unsupported ' + C);
}
Object.assign(process.env, {
  UPSTASH_REDIS_REST_URL: `http://localhost:${PORT}/__redis`, UPSTASH_REDIS_REST_TOKEN: 'dev',
  RESEND_API_KEY: 'dev', MAIL_FROM: '교환가자 <dev@example.com>', MAIL_API_URL: `http://localhost:${PORT}/__mail`,
  ANTHROPIC_API_KEY: 'dev', ANTHROPIC_BASE_URL: `http://localhost:${PORT}/__claude`, REVENUECAT_SECRET: 'dev', RC_API_URL: `http://localhost:${PORT}/__rc`,
  RC_IOS_KEY: 'appl_dev', RC_ANDROID_KEY: 'goog_dev',
  APP_SECRET: 'dev-secret-'.padEnd(40, 'x'), REVIEW_EMAIL: 'ops@example.com',
  ...(process.env.NO_PAY ? {} : { TOSS_CLIENT_KEY: 'dev', TOSS_SECRET_KEY: 'dev', TOSS_API_URL: `http://localhost:${PORT}/__toss` }),
});
const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); let raw = ''; for await (const c of req) raw += c;
  const json = v => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
  if (u.pathname === '/__redis') { try { return json({ result: cmd(JSON.parse(raw)) }); } catch (e) { return json({ error: e.message }); } }
  if (u.pathname === '/__mail') { mails.push(JSON.parse(raw)); return json({ id: '1' }); }
  // stand-in for the Toss Payments API: confirm and cancel always succeed
  if (u.pathname === '/__toss/v1/payments/confirm') { const b = JSON.parse(raw); tossLog.push({ op: 'confirm', ...b }); return json({ status: 'DONE', totalAmount: b.amount, method: '카드', receipt: { url: 'https://example.com/receipt' } }); }
  if (u.pathname.startsWith('/__toss/v1/payments/') && u.pathname.endsWith('/cancel')) { tossLog.push({ op: 'cancel', key: u.pathname.split('/')[4], ...JSON.parse(raw) }); return json({ status: 'CANCELED' }); }
  if (u.pathname === '/__toss') return json(tossLog);
  if (u.pathname === '/__claude/v1/messages') {
    const b = JSON.parse(raw), last = b.messages[b.messages.length - 1];
    const fromTool = Array.isArray(last.content) && last.content.some(c => c.type === 'tool_result');
    const c0 = b.messages[0].content, q = typeof c0 === 'string' ? c0 : c0.filter(x => x.type === 'text').map(x => x.text).join(' ');
    const imgs = typeof c0 === 'string' ? 0 : c0.filter(x => x.type === 'image').length;  // pictures sent with the question
    const base = { id: 'msg_dev', type: 'message', role: 'assistant', model: b.model, usage: { input_tokens: 10, output_tokens: 10 } };
    if (!fromTool && /체크리스트|비자|준비/.test(q)) return json({ ...base, stop_reason: 'tool_use', content: [{ type: 'text', text: '' }, { type: 'tool_use', id: 'toolu_dev' + Date.now(), name: 'get_my_plan', input: {} }] });
    const got = fromTool ? last.content.map(c => String(c.content)).join(' ').slice(0, 160) : '';
    return json({ ...base, stop_reason: 'end_turn', content: [{ type: 'text', text: `(테스트 답변) **질문 잘 받았어요.**${imgs ? `\n- 받은 이미지: ${imgs}장` : ''}\n- 앱 정보: ${got || '없음'}\n- [공식 안내](https://travel.state.gov)` }] });
  }
  if (u.pathname === '/__rc/buy') { const { user } = JSON.parse(raw); const k = 'rc:' + user, l = J(k) || []; l.push({ id: 'tx' + Date.now(), store_transaction_id: 'tx' + Date.now(), store: 'app_store', is_sandbox: true }); db.set(k, JSON.stringify(l)); return json({ ok: true }); }
  if (u.pathname.startsWith('/__rc/v1/subscribers/')) { const user = decodeURIComponent(u.pathname.split('/')[4]); return json({ subscriber: { non_subscriptions: { aitoken_1: J('rc:' + user) || [] } } }); }
  if (u.pathname === '/__mails') return json(mails.map(m => ({ to: m.to, subject: m.subject, html: m.html, att: (m.attachments || []).map(a => a.filename) })));
  if (u.pathname === '/__keys') return json([...db.keys()].filter(alive));
  if (u.pathname.startsWith('/api/')) {
    let f = path.join(ROOT, u.pathname + '.js'); if (!fs.existsSync(f)) f = path.join(ROOT, path.dirname(u.pathname), '[op].js');
    if (!fs.existsSync(f)) { res.statusCode = 404; return res.end('{}'); }
    try { const ct = String(req.headers['content-type'] || ''); req.body = !raw ? {} : ct.includes('json') ? JSON.parse(raw) : ct.includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : {}; } catch { req.body = {}; }
    try { await (await import(pathToFileURL(f).href)).default(req, res); } catch (e) { console.error(e); res.statusCode = 500; res.end('{"error":"crash"}'); }
    return;
  }
  let p = u.pathname === '/' ? '/index.html' : u.pathname; if (!path.extname(p)) p += '.html';
  const f = path.join(ROOT, p); if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.statusCode = 404; return res.end('not found'); }
  res.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`dev server on http://localhost:${PORT}`));
