'use strict';
// Zoom webhook helpers. Each board pastes the "Secret Token" from its own Zoom
// webhook-only / general app into Board settings; we verify every request with it.
// Docs: https://developers.zoom.us/docs/api/webhooks/
const crypto = require('node:crypto');

const hmac = (secret, msg) => crypto.createHmac('sha256', secret).update(msg).digest('hex');

// Returns true if the x-zm-signature header matches and the timestamp is fresh (5 minutes).
function verify(secret, headers, rawBody, now = Date.now()) {
  const ts = headers['x-zm-request-timestamp'], sig = headers['x-zm-signature'];
  if (!secret || !ts || !sig) return false;
  if (Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const expected = 'v0=' + hmac(secret, `v0:${ts}:${rawBody}`);
  const a = Buffer.from(expected), b = Buffer.from(String(sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Response to Zoom's endpoint.url_validation challenge.
function urlValidation(secret, plainToken) {
  return { plainToken, encryptedToken: hmac(secret, plainToken) };
}

const normName = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\b(cm|cb\d*|member|chair|vice ?chair|treasurer|secretary|dm)\b/g, ' ')
  .replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

// Match a Zoom participant to a roster member by email, then exact name, then first+last name.
function matchMember(members, participant) {
  const email = String(participant.email || '').toLowerCase().trim();
  if (email) { const m = members.find(x => x.email && x.email.toLowerCase() === email); if (m) return m; }
  const n = normName(participant.user_name);
  if (!n) return null;
  const exact = members.filter(x => normName(x.name) === n); if (exact.length === 1) return exact[0];
  const parts = n.split(' '); if (parts.length < 2) return null;
  const fl = `${parts[0]} ${parts[parts.length - 1]}`;
  const loose = members.filter(x => { const p = normName(x.name).split(' '); return `${p[0]} ${p[p.length - 1]}` === fl; });
  return loose.length === 1 ? loose[0] : null;
}

const meetingIdDigits = (s) => String(s || '').replace(/\D/g, '');

module.exports = { verify, urlValidation, matchMember, normName, meetingIdDigits, hmac };
