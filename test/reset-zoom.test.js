const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbm-'));
const mailer = require('../lib/mailer.js');
const zoom = require('../lib/zoom.js');
const sent = []; mailer.sendMail = async (m) => { sent.push(m); return { ok: true }; };
const { server } = require('../server.js');

let base;
before(() => new Promise(r => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
after(() => server.close());
function client() {
  let cookie = '';
  return async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cbm', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
}

test('password reset by email and by admin link', async (t) => {
  const A = client();
  await A('POST', '/api/auth/signup', { boardName: 'Queens CB 1', slug: 'qcb1', name: 'Admin', email: 'admin@example.org', password: 'first-password-1' });
  await A('POST', '/api/admin/users', { name: 'Parl', email: 'parl@example.org', password: 'temp-password-1', role: 'parliamentarian' });

  // new boards default to the Charter vote basis
  assert.equal((await A('GET', '/api/admin/board')).data.board.vote_basis, 'present');

  // unknown email: same generic answer, no mail
  const C = client();
  const unknown = await C('POST', '/api/auth/forgot', { email: 'nobody@example.org' });
  assert.equal(unknown.status, 200); assert.equal(sent.length, 0);

  const P = client();
  assert.equal((await P('POST', '/api/auth/login', { email: 'parl@example.org', password: 'temp-password-1' })).status, 200);
  const r = await C('POST', '/api/auth/forgot', { email: 'PARL@example.org' });
  assert.deepEqual(r.data, unknown.data, 'response must not reveal whether the account exists');
  assert.equal(sent.length, 1); assert.equal(sent[0].to, 'parl@example.org');
  const token = sent[0].text.match(/token=([\w-]+)/)[1];
  assert.equal((await C('GET', '/api/auth/reset/' + token)).data.email, 'parl@example.org');
  assert.equal((await C('POST', '/api/auth/reset', { token, password: 'short' })).status, 400);
  assert.equal((await C('POST', '/api/auth/reset', { token, password: 'brand-new-password' })).status, 200);
  assert.equal((await C('GET', '/api/auth/me')).data.user.email, 'parl@example.org', 'signed in after reset');
  assert.equal((await C('POST', '/api/auth/reset', { token, password: 'another-password' })).status, 400, 'token is single-use');
  assert.equal((await P('GET', '/api/admin/meetings')).status, 401, 'old sessions revoked');
  assert.equal((await client()('POST', '/api/auth/login', { email: 'parl@example.org', password: 'temp-password-1' })).status, 401);

  // admin-issued link (no email needed); parliamentarians can't issue them
  const users = (await A('GET', '/api/admin/users')).data; const parl = users.find(u => u.role === 'parliamentarian');
  assert.equal((await C('POST', `/api/admin/users/${parl.id}/reset-link`, {})).status, 403);
  const link = (await A('POST', `/api/admin/users/${parl.id}/reset-link`, {})).data.link;
  const tok2 = new URL(link).searchParams.get('token');
  assert.equal((await client()('POST', '/api/auth/reset', { token: tok2, password: 'admin-set-password' })).status, 200);
  // a board admin can't issue links for another board's users
  const B = client(); await B('POST', '/api/auth/signup', { boardName: 'Other', slug: 'other-b', name: 'O', email: 'o@example.org', password: 'other-password-1' });
  assert.equal((await B('POST', `/api/admin/users/${parl.id}/reset-link`, {})).status, 404);
});

test('zoom webhook: signature, validation, remote attendance and quorum', async () => {
  const A = client();
  await A('POST', '/api/auth/login', { email: 'admin@example.org', password: 'first-password-1' });
  const secret = 'zoom-secret-token-abc';
  await A('PUT', '/api/admin/board', { name: 'Queens CB 1', total_members: 5, vote_basis: 'present', zoom_secret: secret });
  await A('POST', '/api/admin/members', { names: 'Ana Silva | Chair | ana@example.org\nBo Chen\nCy Diaz\nDee Evans\nEd Flynn' });
  const members = (await A('GET', '/api/admin/members')).data;
  const { id } = (await A('POST', '/api/admin/meetings', { title: 'Full Board', zoom_join_url: 'https://us02web.zoom.us/j/81234567890?pwd=x' })).data;
  assert.equal((await A('POST', '/api/admin/meetings', { title: 'x', zoom_join_url: 'https://evil.example/j/1' })).status, 400);
  await A('POST', `/api/admin/meetings/${id}/status`, { status: 'live' });

  const hook = async (body, { sign = true, ts = Math.floor(Date.now() / 1000) } = {}) => {
    const raw = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'x-zm-request-timestamp': String(ts) };
    if (sign) headers['x-zm-signature'] = 'v0=' + zoom.hmac(secret, `v0:${ts}:${raw}`);
    const r = await fetch(`${base}/api/zoom/webhook/qcb1`, { method: 'POST', headers, body: raw });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  // URL validation challenge
  const v = await hook({ event: 'endpoint.url_validation', payload: { plainToken: 'abc123' } });
  assert.equal(v.data.encryptedToken, zoom.hmac(secret, 'abc123'));
  // bad / missing / stale signatures rejected
  assert.equal((await hook({ event: 'meeting.participant_joined' }, { sign: false })).status, 401);
  assert.equal((await hook({ event: 'meeting.participant_joined' }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401);

  const ev = (event, participant) => hook({ event, payload: { object: { id: '81234567890', participant } } });
  // 2 in the room, 2 on Zoom (one by email, one by display name with a suffix), 1 member of the public
  await A('PUT', `/api/admin/meetings/${id}/attendance`, { entries: [members.find(m => m.name === 'Cy Diaz'), members.find(m => m.name === 'Dee Evans')].map(m => ({ member_id: m.id, present: true, mode: 'in_person' })) });
  assert.equal((await ev('meeting.participant_joined', { user_name: 'Ana', email: 'ana@example.org', participant_user_id: 'p1' })).data.matched, true);
  assert.equal((await ev('meeting.participant_joined', { user_name: 'Bo Chen (CB1)', participant_user_id: 'p2' })).data.matched, true);
  assert.equal((await ev('meeting.participant_joined', { user_name: 'Curious Neighbor', participant_user_id: 'p3' })).data.matched, false);
  // an in-room member who also opens Zoom stays "in room"
  await ev('meeting.participant_joined', { user_name: 'Cy Diaz', participant_user_id: 'p4' });

  let s = (await A('GET', `/api/admin/meetings/${id}/state`)).data;
  assert.equal(s.present, 4); assert.equal(s.remote, 2); assert.equal(s.quorum_count, 2);
  assert.equal(s.quorum_met, false, 'quorum (3 of 5) needs members in the room by default');
  assert.equal(s.members.find(m => m.name === 'Cy Diaz').mode, 'in_person');
  assert.deepEqual(s.zoom_live, { total: 4, members: 3 });

  await A('PUT', '/api/admin/board', { name: 'Queens CB 1', total_members: 5, vote_basis: 'present', remote_counts_quorum: true });
  s = (await A('GET', `/api/admin/meetings/${id}/state`)).data; assert.equal(s.quorum_met, true);

  // leaving Zoom un-marks Zoom-sourced attendance only
  await ev('meeting.participant_left', { user_name: 'Bo Chen (CB1)', participant_user_id: 'p2' });
  await ev('meeting.participant_left', { user_name: 'Cy Diaz', participant_user_id: 'p4' });
  s = (await A('GET', `/api/admin/meetings/${id}/state`)).data;
  assert.equal(s.members.find(m => m.name === 'Bo Chen').present, 0);
  assert.equal(s.members.find(m => m.name === 'Cy Diaz').present, 1);

  // other meeting IDs are ignored; another board can't use this board's secret
  assert.equal((await hook({ event: 'meeting.participant_joined', payload: { object: { id: '99999999999', participant: { email: 'ana@example.org' } } } })).data.meetings, 0);
  const zlist = (await A('GET', `/api/admin/meetings/${id}/zoom`)).data; assert.ok(zlist.some(z => z.name === 'Curious Neighbor'));
  // the public state must never expose the Zoom secret
  const pub = await fetch(`${base}/api/public/meetings/${id}/state`).then(r => r.text());
  assert.ok(!pub.includes(secret));
});

test('mail message is header-injection safe', () => {
  const m = mailer.buildMessage({ to: 'a@b.org\r\nBcc: x@y.org', subject: 'Hi\r\nBcc: evil@x.org', text: 'line\n.\nend' });
  assert.ok(!/\r\nBcc:/i.test(m.split('\r\n\r\n')[0]));
  assert.ok(m.includes('\r\n..\r\n'), 'dot-stuffing');
});
