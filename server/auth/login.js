// POST {username, password} → signs in for a year; the same error for an unknown ID or a wrong password.
// Wrong passwords: after 5 in a row the ID is locked for 1 hour; after 15 in a row it stays locked until the
// password is reset by email (server/auth/recover.js) or by the operator. A correct password clears the count.
import { guard, body, send, normUsername, checkPassword, getJSON, saveUser, startSession, publicUser, allow, clientIp, isApp, redis } from '../../api/_lib.js';

export const LOCK_EVERY = 5, LOCK_SECONDS = 3600, RESET_AFTER = 15;

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const b = body(req), username = normUsername(b.username);
  if (!(await allow(`login-ip:${clientIp(req)}`, 50, 900))) return send(res, 429, { error: 'too_many_requests' });
  const user = username ? await getJSON('user:' + username) : null;
  if (user) {
    if (user.pwLocked) return send(res, 423, { error: 'reset_required' });
    const ttl = Number(await redis('TTL', 'pwlock:' + username));
    if (ttl > 0) return send(res, 423, { error: 'locked', minutes: Math.ceil(ttl / 60) });
  }
  if (!user || !user.pw || typeof b.password !== 'string' || !checkPassword(b.password, user.pw)) {
    if (!user) return send(res, 401, { error: 'invalid_login' });
    user.pwFails = (user.pwFails || 0) + 1;
    if (user.pwFails >= RESET_AFTER) { user.pwLocked = true; await saveUser(user); return send(res, 423, { error: 'reset_required' }); }
    await saveUser(user);
    if (user.pwFails % LOCK_EVERY === 0) { await redis('SET', 'pwlock:' + username, '1', 'EX', LOCK_SECONDS); return send(res, 423, { error: 'locked', minutes: LOCK_SECONDS / 60 }); }
    return send(res, 401, { error: 'invalid_login', left: LOCK_EVERY - (user.pwFails % LOCK_EVERY) });
  }
  if (user.pwFails) { delete user.pwFails; await saveUser(user); }
  const sid = await startSession(res, user);
  send(res, 200, isApp(req) ? { user: publicUser(user), token: sid } : { user: publicUser(user) });
}
