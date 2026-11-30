// Finding a forgotten ID or password through an email the student verified.
// POST {action:'emailCode', email}            (signed in) → sends a 6-digit code to confirm the recovery email
// POST {action:'emailVerify', code}           (signed in) → saves the confirmed email on the account
// POST {action:'signupCode', email}           → sends the code that sign-up needs (an email is required to sign up)
// POST {action:'findId', email}               → emails every ID linked to that address
// POST {action:'resetCode', username, email}  → emails a code when the address belongs to that ID
// POST {action:'resetPw', username, code, password} → sets a new password with that code
// findId and resetCode always answer {ok:true}, so nobody can test which addresses or IDs exist.
import { guard, body, send, currentUser, normEmail, validEmail, normUsername, validPassword, hashPassword, getJSON, setJSON, saveUser, publicUser,
  allow, clientIp, redis, issueCode, useCode, sendMail, codeMail, mailLayout, escHtml, uid } from '../../api/_lib.js';

const idsOf = async email => (await getJSON('remail:' + email)) || [];
export const link = async (email, id) => { const l = await idsOf(email); if (!l.includes(id)) await setJSON('remail:' + email, [...l, id].slice(-10)); };
export const unlinkEmail = async (email, id) => { if (!email) return; const l = (await idsOf(email)).filter(x => x !== id); l.length ? await setJSON('remail:' + email, l) : await redis('DEL', 'remail:' + email); };
// a verified university email (mentors) also works for resetting the password
const ownsEmail = (user, email) => !!email && (user.email === email || (user.mentor?.uniVerified && normEmail(user.mentor.uniEmail) === email));

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const b = body(req), ip = clientIp(req);

  if (b.action === 'emailCode' || b.action === 'emailVerify' || b.action === 'emailRemove') {
    const user = await currentUser(req);
    if (!user) return send(res, 401, { error: 'login_required' });
    const me = uid(user);
    if (b.action === 'emailRemove') return send(res, 409, { error: 'email_required' });  // every account keeps an email (it can be changed, not removed)
    if (b.action === 'emailCode') {
      const email = normEmail(b.email);
      if (!validEmail(email)) return send(res, 400, { error: 'bad_email' });
      if (!(await allow(`remail-send:${me}`, 5, 3600)) || !(await allow(`remail-ip:${ip}`, 20, 3600))) return send(res, 429, { error: 'too_many_requests' });
      if (!(await redis('SET', `remail-wait:${me}`, '1', 'NX', 'EX', 60))) return send(res, 429, { error: 'wait_a_minute' });
      const code = await issueCode('remail', me, { email });
      try { await sendMail({ to: email, subject: '[교환가자] 이메일 인증 코드', html: codeMail('아이디·비밀번호 찾기용 이메일 인증', code) }); }
      catch { await redis('DEL', `remail-wait:${me}`); return send(res, 502, { error: 'mail_failed' }); }
      return send(res, 200, { ok: true });
    }
    const r = await useCode('remail', me, String(b.code || '').trim());
    if (!r.ok) return send(res, 400, { error: r.error, left: r.left });
    if (user.email && user.email !== r.rec.email) await unlinkEmail(user.email, me);
    user.email = r.rec.email; user.emailAt = new Date().toISOString();
    await link(user.email, me); await saveUser(user);
    return send(res, 200, { user: publicUser(user) });
  }

  if (b.action === 'signupCode') {
    const email = normEmail(b.email);
    if (!validEmail(email)) return send(res, 400, { error: 'bad_email' });
    if (!(await allow(`signupcode-ip:${ip}`, 10, 3600)) || !(await allow(`signupcode:${email}`, 5, 3600))) return send(res, 429, { error: 'too_many_requests' });
    if ((await idsOf(email)).length >= 3) return send(res, 409, { error: 'email_limit' });
    if (!(await redis('SET', `signupcode-wait:${email}`, '1', 'NX', 'EX', 60))) return send(res, 429, { error: 'wait_a_minute' });
    const code = await issueCode('signup', email);
    try { await sendMail({ to: email, subject: '[교환가자] 회원가입 인증 코드', html: codeMail('교환가자 회원가입 이메일 인증', code) }); }
    catch { await redis('DEL', `signupcode-wait:${email}`); return send(res, 502, { error: 'mail_failed' }); }
    return send(res, 200, { ok: true });
  }

  if (b.action === 'findId') {
    const email = normEmail(b.email);
    if (!validEmail(email)) return send(res, 400, { error: 'bad_email' });
    if (!(await allow(`findid-ip:${ip}`, 10, 3600)) || !(await allow(`findid:${email}`, 3, 3600))) return send(res, 429, { error: 'too_many_requests' });
    const ids = [];
    for (const id of await idsOf(email)) { const u = await getJSON('user:' + id); if (u && u.email === email) ids.push(u.username || id); }
    if (ids.length) await sendMail({ to: email, subject: '[교환가자] 아이디 안내', html: mailLayout('가입한 아이디를 알려드려요',
      `<p>이 이메일로 등록된 교환가자 아이디예요.</p><p style="font-size:20px;font-weight:700">${ids.map(escHtml).join('<br>')}</p><p>비밀번호가 기억나지 않으면 로그인 화면의 "비밀번호 찾기"를 눌러 주세요. 직접 요청하지 않았다면 이 메일은 무시하셔도 돼요.</p>`) }).catch(() => {});
    return send(res, 200, { ok: true });
  }

  if (b.action === 'resetCode') {
    const username = normUsername(b.username), email = normEmail(b.email);
    if (!username) return send(res, 400, { error: 'bad_username' });
    if (!validEmail(email)) return send(res, 400, { error: 'bad_email' });
    if (!(await allow(`reset-ip:${ip}`, 10, 3600)) || !(await allow(`reset:${username}`, 5, 3600))) return send(res, 429, { error: 'too_many_requests' });
    const user = await getJSON('user:' + username);
    if (user && ownsEmail(user, email)) {
      const code = await issueCode('reset', username, { email });
      await sendMail({ to: email, subject: '[교환가자] 비밀번호 재설정 코드', html: codeMail(`${escHtml(username)} 계정 비밀번호 재설정`, code) }).catch(() => {});
    }
    return send(res, 200, { ok: true });
  }

  if (b.action === 'resetPw') {
    const username = normUsername(b.username);
    if (!username) return send(res, 400, { error: 'bad_username' });
    if (!validPassword(b.password)) return send(res, 400, { error: 'weak_password' });
    if (!(await allow(`resetpw-ip:${ip}`, 20, 3600))) return send(res, 429, { error: 'too_many_requests' });
    const r = await useCode('reset', username, String(b.code || '').trim());
    if (!r.ok) return send(res, 400, { error: r.error, left: r.left });
    const user = await getJSON('user:' + username);
    if (!user || !ownsEmail(user, r.rec.email)) return send(res, 400, { error: 'code_expired' });
    user.pw = hashPassword(b.password); user.pwResetAt = new Date().toISOString();
    delete user.pwFails; delete user.pwLocked; await redis('DEL', 'pwlock:' + username);  // the new password ends any lock
    await saveUser(user);
    return send(res, 200, { ok: true });
  }
  send(res, 400, { error: 'bad_request' });
}
