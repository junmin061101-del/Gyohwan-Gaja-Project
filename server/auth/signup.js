// POST {username, password, name, agree, email, emailCode, marketing?} → creates an account and signs in.
// The email is required and confirmed with the code from /api/auth/recover {action:'signupCode'}; it is used to find a lost ID or password.
// marketing: optional consent to event and benefit news (law: advertising consent can never be a condition of signing up).
// Optional `invite`: a friend's invite code; the friend gets one AI reset token once this account sets up its plan.
// Only these fields are ever set on sign-up; roles or review status cannot be sent from the page.
import { guard, body, send, normUsername, validPassword, hashPassword, cleanText, getJSON, saveUser, startSession, publicUser, allow, clientIp, isApp, redis, normEmail, validEmail, useCode } from '../../api/_lib.js';
import { link } from './recover.js';

export default async function handler(req, res) {
  if (!guard(req, res, ['POST'])) return;
  const b = body(req), username = normUsername(b.username);
  if (!username) return send(res, 400, { error: 'bad_username' });
  if (!validPassword(b.password)) return send(res, 400, { error: 'weak_password' });
  const name = cleanText(b.name, 40);
  if (!name) return send(res, 400, { error: 'name_required' });
  if (b.agree !== true) return send(res, 400, { error: 'consent_required' });
  if (!(await allow(`signup-ip:${clientIp(req)}`, 10, 3600))) return send(res, 429, { error: 'too_many_requests' });
  if (await getJSON('user:' + username)) return send(res, 409, { error: 'username_taken' });
  const email = normEmail(b.email);
  if (!validEmail(email)) return send(res, 400, { error: 'email_required' });
  const ok = await useCode('signup', email, String(b.emailCode || '').trim());
  if (!ok.ok) return send(res, 400, { error: ok.error, left: ok.left });
  const now = new Date().toISOString();
  const user = { key: username, username, name, pw: hashPassword(b.password), created: now, email, emailAt: now, consent: { terms: '2026-12-03', privacy: '2026-12-03', at: now, marketing: { on: b.marketing === true, at: now } }, profile: {}, mentor: { status: 'none' } };
  const code = String(b.invite || '').trim().toUpperCase();
  if (/^[A-Z2-9]{6}$/.test(code)) { const inviter = await redis('GET', 'invite:' + code); if (inviter && inviter !== username) user.invitedBy = inviter; }
  await saveUser(user);
  await link(email, username);
  const sid = await startSession(res, user);
  send(res, 200, isApp(req) ? { user: publicUser(user), token: sid } : { user: publicUser(user) });
}
