// AI counselor (Claude Haiku 5.5), question credits, reset tokens, invite codes and token purchases.
//
// How the counselor answers: the app itself holds every school's checklist, English requirements and visa
// steps, so Claude asks the app for them through four tools (the app runs them and sends back the result).
// For the newest visa rules and fees it may also search official government and university sites.
//
// GET  /api/ai                                   → { used, limit, tokens, code, invited, rc }  (my credits)
// POST /api/ai {action:'ask', question, history, plan, photos?, frames?, videoSecs?} → { answer, sources } or { turn, calls } (tools to run)
//   photos: up to 10 JPEG URLs, frames: up to 8 stills from one video; both uploaded first to ai/<student tag>/ via /api/upload
// POST /api/ai {action:'tool', turn, results:[{id, content}]} → same as ask, after the app ran the tools
// POST /api/ai {action:'reset'}                  → spends one reset token: today's 25 questions start over
// POST /api/ai {action:'purchased'}              → checks the stores (through RevenueCat) and adds bought tokens
// POST /api/ai {action:'invite', code}           → enters a friend's invite code (new accounts, first 7 days)
// POST /api/ai {action:'reportAnswer', question, answer} → flags a wrong or harmful answer for the operations team
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';
import { del } from '@vercel/blob';
import { guard, body, send, currentUser, cleanText, redis, allow, uid, hmac, getJSON, setJSON, saveUser, sendPush } from './_lib.js';
import { aiFolderOf } from './upload.js';

// pictures with a question: up to 10 photos, or one video sent as up to 8 still frames (Claude reads images, not video)
const MAX_PHOTOS = 10, MAX_FRAMES = 8;
const mediaOf = (b, me) => { const ok = u => typeof u === 'string' && /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\//.test(u) && new URL(u).pathname.slice(1).startsWith(aiFolderOf(me));
  const photos = (Array.isArray(b.photos) ? b.photos : []).filter(ok).slice(0, MAX_PHOTOS), frames = (Array.isArray(b.frames) ? b.frames : []).filter(ok).slice(0, MAX_FRAMES);
  return { photos, frames, secs: Math.max(0, Math.min(600, Number(b.videoSecs) || 0)) }; };
const dropMedia = async urls => { if (urls?.length && process.env.BLOB_READ_WRITE_TOKEN) await del(urls).catch(() => 0); };

const MODEL = 'claude-haiku-5-5';
export const FREE_PER_DAY = 25;
const MAX_ROUNDS = 6, INVITE_CAP = 50;
// store products (consumable, same ID on both stores) → reset tokens each one gives; a product not created in the store simply does not show
const PRODUCTS = { aitoken_1: 1 };
const kstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const usedKey = u => `aiq:${u}:${kstDay()}`;
export const inviteCode = id => { const h = hmac('invite|' + id); let c = ''; for (let i = 0; c.length < 6; i += 2) c += 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[parseInt(h.slice(i, i + 2), 16) % 32]; return c; };
const rcUser = id => 'gg_' + hmac('rc|' + id).slice(0, 24);
const aiConfigured = () => !!process.env.ANTHROPIC_API_KEY;

// official sources the counselor may search (governments, embassies, national study portals)
const OFFICIAL = ['travel.state.gov', 'studyinthestates.dhs.gov', 'ice.gov', 'kr.usembassy.gov', 'uscis.gov', 'gov.uk', 'canada.ca',
  'immi.homeaffairs.gov.au', 'studyaustralia.gov.au', 'immigration.govt.nz', 'mofa.go.jp', 'kr.emb-japan.go.jp', 'isa.go.jp',
  'visaforchina.cn', 'ica.gov.sg', 'immd.gov.hk', 'boca.gov.tw', 'france-visas.gouv.fr', 'campusfrance.org', 'auswaertiges-amt.de',
  'seoul.diplo.de', 'make-it-in-germany.com', 'ind.nl', 'studyinnl.org', 'migrationsverket.se', 'migri.fi', 'nyidanmark.dk', 'udi.no',
  'sem.admin.ch', 'migration.gv.at', 'vistoperitalia.esteri.it', 'exteriores.gob.es', 'home-affairs.ec.europa.eu', '0404.go.kr', 'mofa.go.kr'];

const SYSTEM = `You are 교환가자's AI counselor for Korean university students preparing an exchange semester, summer school or winter school abroad.

Answer in Korean (switch to English only if the student writes in English). Be concise and practical: a short direct answer first, then the steps or facts that matter, at most about 250 words. Use only simple markdown: **bold**, "- " bullet lists and [text](url) links.

Where facts come from:
- For anything about a university, its programs, deadlines, the preparation checklist, documents or the visa steps for the host's country, call the app's tools first (search_universities, get_program_checklist, get_english_requirement, get_my_plan). They hold the same verified data the app shows, with official links.
- Call get_my_plan when the student says "my school", "my program" or asks about their own schedule.
- Use web_search only for official visa rules, fees or processing times that the tools do not cover, or when the student asks about something recent. It searches only government, embassy and official study sites.
- Never invent numbers, dates, fees or requirements. If neither the tools nor an official page says it, say you are not sure and point to the official link.
- When you give a requirement, fee or deadline, add the official link it came from.

Rules:
- Policies change: for visas and applications, end with a short reminder to confirm on the official page before submitting.
- You give general guidance, not legal or immigration advice; for a refused visa or a special case, suggest the embassy or the school's international office.
- 교환가자 does not sell or process payments. Mentoring sessions are arranged between the student and the mentor; do not discuss or help with payment.
- Stay on studying abroad (applications, visas, housing, insurance, money, courses, life there). Politely decline unrelated requests.
- Do not ask for passport numbers or other sensitive personal data.
- The student may attach photos (forms, notices, screenshots, documents) or stills from a video. Use only what matters for the question; never repeat passport, ID, visa or account numbers that appear in them. If a picture is unreadable or unrelated, say so briefly.
- Questions may come from voice input, so allow for small transcription mistakes.`;

const TOOLS = [
  { name: 'search_universities', description: 'Find universities on the platform by name (English or Korean), short name or country. Returns up to 8 matches with country and the programs the app supports for each.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'University name, short name or country, e.g. "버클리", "Waseda", "Germany"' } }, required: ['query'], additionalProperties: false } },
  { name: 'get_program_checklist', description: "The app's preparation checklist for one university and program: every step in order with its category (Apply, Visa, Health, Life, Academics, Arrival), how many days before departure it is due, what to do, step-by-step guidance and official links. Includes the visa steps for that country.",
    input_schema: { type: 'object', properties: { university: { type: 'string', description: 'Exact university name as returned by search_universities' },
      program: { type: 'string', enum: ['exS', 'exF', 'exY', 'visit', 'ss', 'ws'], description: 'exS spring exchange, exF fall exchange, exY year exchange, visit visiting/study-abroad student, ss summer school, ws winter school' } },
      required: ['university', 'program'], additionalProperties: false } },
  { name: 'get_english_requirement', description: "The university's verified English (or local language) requirement with the official source, when the app has it.",
    input_schema: { type: 'object', properties: { university: { type: 'string' } }, required: ['university'], additionalProperties: false } },
  { name: 'get_my_plan', description: "The student's own plan in the app: host university, program, departure and return dates, and checklist progress (done and upcoming steps).",
    input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { type: 'web_search_20250305', name: 'web_search', max_uses: 3, allowed_domains: OFFICIAL },
];

let client;
const claude = () => (client ||= new Anthropic());

// one round with Claude; continues by itself while a server tool (web search) pauses the turn
async function run(state) {
  for (let i = 0; i < 4; i++) {
    const r = await claude().messages.create({
      model: MODEL, max_tokens: 4096, cache_control: { type: 'ephemeral' },
      system: [{ type: 'text', text: SYSTEM }], tools: TOOLS, output_config: { effort: 'medium' }, messages: state.messages,
    });
    state.messages.push({ role: 'assistant', content: r.content });
    if (r.stop_reason === 'pause_turn') continue;
    if (r.stop_reason === 'tool_use') {
      const calls = r.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input }));
      if (calls.length) return { calls };
    }
    if (r.stop_reason === 'refusal') return { answer: '이 질문에는 답하기 어려워요. 교환·서머스쿨 준비와 관련된 질문으로 다시 물어봐 주세요.', sources: [] };
    return { answer: answerText(state.messages), sources: sourcesOf(state.messages) };
  }
  return { answer: answerText(state.messages) || '답변을 만들지 못했어요. 잠시 후 다시 시도해 주세요.', sources: sourcesOf(state.messages) };
}
const answerText = msgs => { const last = [...msgs].reverse().find(m => m.role === 'assistant'); return (last?.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim(); };
function sourcesOf(msgs) {
  const out = new Map();
  for (const m of msgs) if (m.role === 'assistant') for (const b of m.content || []) {
    if (b.type === 'text') for (const c of b.citations || []) if (c.url) out.set(c.url, c.title || c.url);
  }
  return [...out].slice(0, 6).map(([url, title]) => ({ url, title }));
}
async function answerOrCalls(res, state, turnId) {
  const r = await run(state);
  if (r.calls) {
    state.rounds = (state.rounds || 0) + 1;
    await setJSON('aiturn:' + turnId, state, 'EX', 600);
    return send(res, 200, { turn: turnId, calls: r.calls });
  }
  await redis('DEL', 'aiturn:' + turnId);
  await dropMedia(state.media);  // the pictures are only needed while Claude answers
  return send(res, 200, { answer: r.answer, sources: r.sources });
}
function apiFailure(res, e) {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return send(res, 503, { error: 'ai_not_configured' });
  if (e instanceof Anthropic.RateLimitError) return send(res, 429, { error: 'ai_busy' });
  if (e instanceof Anthropic.BadRequestError && /credit|balance/i.test(e.message)) return send(res, 503, { error: 'ai_unavailable' });
  console.error('ai error', e?.status, e?.message);
  return send(res, 502, { error: 'ai_error' });
}

async function status(user) {
  const me = uid(user), code = inviteCode(me);
  await redis('SET', 'invite:' + code, me);
  const [used, tokens, invited] = await Promise.all([redis('GET', usedKey(me)), redis('GET', 'aitok:' + me), redis('GET', 'aiinvn:' + me)]);
  return { folder: aiFolderOf(me), used: Number(used) || 0, limit: FREE_PER_DAY, tokens: Number(tokens) || 0, code, invited: Number(invited) || 0, ai: aiConfigured(),
    canEnterInvite: !user.invitedBy && Date.now() - Date.parse(user.created || 0) < 7 * 86400e3,
    rc: { user: rcUser(me), ios: process.env.RC_IOS_KEY || '', android: process.env.RC_ANDROID_KEY || '', products: Object.keys(PRODUCTS) } };
}
// called when an invited student finishes setting up their plan: their inviter gets one reset token
export async function rewardInviter(user) {
  if (!user.invitedBy || user.inviteRewarded) return false;
  user.inviteRewarded = true;
  const n = await redis('INCR', 'aiinvn:' + user.invitedBy);
  if (n > INVITE_CAP) return true;
  await redis('INCR', 'aitok:' + user.invitedBy);
  await sendPush(user.invitedBy, '교환가자 · 초대 보상', '초대한 친구가 가입했어요. AI 질문 리셋 토큰 1개를 받았어요.', { go: 'ai' }).catch(() => 0);
  return true;
}

export default async function handler(req, res) {
  if (!guard(req, res, ['GET', 'POST'])) return;
  const user = await currentUser(req);
  if (!user) return send(res, 401, { error: 'login_required' });
  const me = uid(user);
  if (req.method === 'GET') return send(res, 200, await status(user));
  const b = body(req);

  if (b.action === 'ask') {
    if (!aiConfigured()) return send(res, 503, { error: 'ai_not_configured' });
    if (!(await allow('ai:' + me, 60, 3600))) return send(res, 429, { error: 'too_many_requests' });
    const M = mediaOf(b, me), urls = [...M.photos, ...M.frames];
    const question = cleanText(b.question, 1000) || (urls.length ? (M.frames.length ? '이 동영상을 보고 도와줘.' : '이 사진을 보고 도와줘.') : '');
    if (!question) return send(res, 400, { error: 'empty_message' });
    const used = await redis('INCR', usedKey(me));
    await redis('EXPIRE', usedKey(me), 3 * 86400);
    if (used > FREE_PER_DAY) { await redis('DECR', usedKey(me)); return send(res, 402, { error: 'limit_reached' }); }
    // earlier questions travel as plain text, so every question starts a fresh, unedited conversation
    const history = (Array.isArray(b.history) ? b.history : []).slice(-4)
      .map(h => `학생: ${cleanText(h && h.q, 400)}\n상담사: ${cleanText(h && h.a, 600)}`).filter(t => t.length > 12).join('\n\n');
    const plan = cleanText(b.plan, 1200);
    const text = [plan && `[학생의 현재 계획]\n${plan}`, history && `[이전 대화]\n${history}`, `[질문]\n${question}`].filter(Boolean).join('\n\n');
    const turnId = crypto.randomBytes(12).toString('hex');
    const img = url => ({ type: 'image', source: { type: 'url', url } });
    const content = urls.length ? [
      ...M.photos.map(img),
      ...(M.frames.length ? [{ type: 'text', text: `[아래 ${M.frames.length}장은 학생이 보낸 동영상${M.secs ? `(${Math.round(M.secs)}초)` : ''}에서 시간 순서대로 고른 장면이에요]` }, ...M.frames.map(img)] : []),
      { type: 'text', text: (M.photos.length ? `[학생이 사진 ${M.photos.length}장을 함께 보냈어요]\n\n` : '') + text },
    ] : text;
    for (const u of urls) await redis('LPUSH', 'files:' + me, u);  // if anything is left behind, it goes with the account
    const state = { u: me, rounds: 0, media: urls, messages: [{ role: 'user', content }] };
    try { return await answerOrCalls(res, state, turnId); }
    catch (e) { await redis('DECR', usedKey(me)); await dropMedia(urls); return apiFailure(res, e); }  // a failed question does not count
  }

  if (b.action === 'tool') {
    const turnId = /^[a-f0-9]{24}$/.test(String(b.turn || '')) ? b.turn : '';
    const state = turnId ? await getJSON('aiturn:' + turnId) : null;
    if (!state || state.u !== me) return send(res, 404, { error: 'turn_expired' });
    if (state.rounds > MAX_ROUNDS) { await redis('DEL', 'aiturn:' + turnId); await dropMedia(state.media); return send(res, 200, { answer: '질문이 너무 복잡해서 여기서 멈출게요. 조금 더 구체적으로 나눠서 물어봐 주세요.', sources: [] }); }
    const last = state.messages[state.messages.length - 1], pending = (last?.content || []).filter(x => x.type === 'tool_use').map(x => x.id);
    const results = Array.isArray(b.results) ? b.results : [];
    if (!pending.length || pending.some(id => !results.find(r => r && r.id === id))) return send(res, 400, { error: 'bad_request' });
    state.messages.push({ role: 'user', content: pending.map(id => {
      const r = results.find(x => x.id === id);
      return { type: 'tool_result', tool_use_id: id, content: String(r.content ?? '').slice(0, 24000) || '(no data)', ...(r.error ? { is_error: true } : {}) };
    }) });
    try { return await answerOrCalls(res, state, turnId); } catch (e) { return apiFailure(res, e); }
  }

  if (b.action === 'reset') {
    const left = await redis('DECR', 'aitok:' + me);
    if (left < 0) { await redis('INCR', 'aitok:' + me); return send(res, 409, { error: 'no_tokens' }); }
    await redis('DEL', usedKey(me));
    return send(res, 200, await status(user));
  }

  if (b.action === 'purchased') {
    // the stores tell RevenueCat about every purchase; each transaction is turned into one token, once
    const secret = process.env.REVENUECAT_SECRET;
    if (!secret) return send(res, 503, { error: 'purchases_not_configured' });
    const r = await fetch((process.env.RC_API_URL || 'https://api.revenuecat.com') + '/v1/subscribers/' + encodeURIComponent(rcUser(me)), { headers: { Authorization: 'Bearer ' + secret } });
    if (!r.ok) return send(res, 502, { error: 'purchase_check_failed' });
    const j = await r.json().catch(() => ({}));
    let added = 0;
    for (const [product, n] of Object.entries(PRODUCTS)) for (const t of j?.subscriber?.non_subscriptions?.[product] || []) {
      const tx = String(t.store_transaction_id || t.id || '');
      if (!tx || !(await redis('SET', 'aibuy:' + tx, me, 'NX'))) continue;
      await redis('INCRBY', 'aitok:' + me, n); added += n;
      await redis('LPUSH', 'admin:purchases', JSON.stringify({ at: new Date().toISOString(), u: me, tx, product, store: t.store || '', sandbox: !!t.is_sandbox }));
    }
    return send(res, 200, { ...(await status(user)), added });
  }

  if (b.action === 'invite') {
    const code = String(b.code || '').trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(code)) return send(res, 400, { error: 'bad_invite' });
    if (user.invitedBy) return send(res, 409, { error: 'invite_used' });
    if (Date.now() - Date.parse(user.created || 0) > 7 * 86400e3) return send(res, 409, { error: 'invite_too_late' });
    const inviter = await redis('GET', 'invite:' + code);
    if (!inviter || inviter === me) return send(res, 404, { error: 'bad_invite' });
    user.invitedBy = inviter;
    if (user.plan) await rewardInviter(user);  // already set up: reward right away
    await saveUser(user);
    return send(res, 200, await status(user));
  }

  if (b.action === 'reportAnswer') {
    const q = cleanText(b.question, 300), a = cleanText(b.answer, 600);
    if (!a) return send(res, 400, { error: 'bad_request' });
    await redis('LPUSH', 'admin:reports', JSON.stringify({ at: new Date().toISOString(), where: 'AI 상담 답변 신고', cat: 'ai', text: `질문: ${q} · 답변: ${a}`.slice(0, 300), reason: 'false', by: me }));
    await redis('LTRIM', 'admin:reports', 0, 499);
    return send(res, 200, { ok: true });
  }
  send(res, 400, { error: 'bad_request' });
}
