// Changing the password from Me, after confirming the account's email:
// POST {action:'code'}        → sends a 6-digit code to the email on the account
// POST {code, next}           → sets the new password (the code proves the student still owns that email)
// A new password also clears any lock from wrong passwords (server/auth/login.js).
import { guard, body, send, currentUser, validPassword, hashPassword, saveUser, allow, uid, redis, issueCode, useCode, sendMail, codeMail } from '../../api/_lib.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const user = await currentUser(req);
  if (!user) return send(res, 401, { error: 'login_required' });
  const me = uid(user), b = body(req);
  if (!(await allow(`pw:${me}`, 15, 900))) return send(res, 429, { error: 'too_many_requests' });
  if (!user.email) return send(res, 409, { error: 'email_required' });
  if (b.action === 'code') {
    if (!(await redis('SET', `pwcode-wait:${me}`, '1', 'NX', 'EX', 60))) return send(res, 429, { error: 'wait_a_minute' });
    const code = await issueCode('pwchange', me, { email: user.email });
    try { await sendMail({ to: user.email, subject: '[교환가자] 비밀번호 변경 인증 코드', html: codeMail('비밀번호 변경 확인', code) }); }
    catch { await redis('DEL', `pwcode-wait:${me}`); return send(res, 502, { error: 'mail_failed' }); }
    return send(res, 200, { ok: true });
  }
  if (!validPassword(b.next)) return send(res, 400, { error: 'weak_password' });
  const r = await useCode('pwchange', me, String(b.code || '').trim());
  if (!r.ok) return send(res, 400, { error: r.error, left: r.left });
  if (r.rec.email !== user.email) return send(res, 400, { error: 'code_expired' });
  user.pw = hashPassword(b.next);
  delete user.pwFails; delete user.pwLocked; await redis('DEL', 'pwlock:' + me);
  await saveUser(user);
  send(res, 200, { ok: true });
}
