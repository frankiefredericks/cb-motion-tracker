const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cbm-'));
const { server } = require('../server.js');

let base;
function client() {
  let cookie = '';
  return async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cbm', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const data = await r.json().catch(() => null);
    return { status: r.status, data };
  };
}

test('full meeting flow', async (t) => {
  await new Promise(r => server.listen(0, r)); base = `http://localhost:${server.address().port}`;
  t.after(() => server.close());
  const A = client(), B = client();
  assert.equal((await A('POST', '/api/auth/signup', { boardName: 'Queens Community Board 1', slug: 'queens-cb1', name: 'Parl', email: 'p@example.org', password: 'correct horse battery' })).status, 200);
  assert.equal((await B('POST', '/api/auth/signup', { boardName: 'Bronx CB 2', slug: 'bronx-cb2', name: 'Other', email: 'o@example.org', password: 'correct horse battery' })).status, 200);
  assert.equal((await A('POST', '/api/auth/signup', { boardName: 'X', slug: 'queens-cb1', name: 'x', email: 'x@example.org', password: 'correct horse battery' })).status, 400, 'slug taken');

  // CSRF header required
  assert.equal((await A('POST', '/api/admin/meetings', { title: 'x' }, { 'X-Requested-With': '' })).status, 403);

  await A('POST', '/api/admin/members', { names: Array.from({ length: 10 }, (_, i) => `Member ${i + 1}`).join('\n') });
  const members = (await A('GET', '/api/admin/members')).data;
  const { id: mid } = (await A('POST', '/api/admin/meetings', { title: 'Full Board', meeting_date: '2026-12-16' })).data;

  // tenant isolation
  assert.equal((await B('GET', `/api/admin/meetings/${mid}/state`)).status, 404);
  assert.equal((await B('POST', `/api/admin/meetings/${mid}/motions`, { type: 'main', text: 'hack' })).status, 404);

  await A('POST', `/api/admin/meetings/${mid}/status`, { status: 'live' });
  await A('PUT', `/api/admin/meetings/${mid}/attendance`, { entries: members.slice(0, 8).map(m => ({ member_id: m.id, present: true })) });
  const st = async () => (await A('GET', `/api/admin/meetings/${mid}/state`)).data;
  const act = (id, action, x = {}) => A('POST', `/api/admin/motions/${id}/action`, { action, ...x });

  const main = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'main', text: 'Resolved, that the board supports the bike lane on 31st Street.', maker: 'Member 1' })).data.id;
  let s = await st(); assert.equal(s.motions[0].status, 'pending_second');
  await act(main, 'second', { seconder: 'Member 2' });

  // a second main motion is out of order while one is pending
  assert.equal((await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'main', text: 'another' })).status, 400);

  const am1 = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'amend', parent_id: main, proposed_text: 'Resolved, that the board strongly supports the bike lane on 31st Street.', instruction: 'Insert "strongly"', maker: 'Member 3', seconder: 'Member 4' })).data.id;
  // second primary amendment not allowed while one pending
  assert.equal((await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'amend', parent_id: main, proposed_text: 'zzz' })).status, 400);
  const am2 = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'amend', parent_id: am1, proposed_text: 'Resolved, that the board enthusiastically supports the bike lane on 31st Street.', maker: 'Member 5', seconder: 'Member 6' })).data.id;
  // third degree not allowed
  assert.equal((await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'amend', parent_id: am2, proposed_text: 'zzz' })).status, 400);

  // secondary fails 3-5
  await act(am2, 'call_vote'); await act(am2, 'tally', { yes: 3, no: 5, abstain: 0 }); await act(am2, 'announce');
  s = await st(); assert.equal(s.motions.find(m => m.id === am2).status, 'failed');

  // primary adopted by roll call 6-1-1
  await act(am1, 'call_vote');
  for (const [i, m] of members.slice(0, 8).entries()) await act(am1, 'vote', { member_id: m.id, vote: i < 6 ? 'yes' : i === 6 ? 'no' : 'abstain' });
  await act(am1, 'announce');
  s = await st();
  assert.equal(s.motions.find(m => m.id === am1).status, 'adopted');
  assert.match(s.motions.find(m => m.id === main).text, /strongly supports/);

  // friendly amendment accepted applies text
  const fr = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'amend', parent_id: main, friendly: true, proposed_text: 'Resolved, that the board strongly supports the protected bike lane on 31st Street.' })).data.id;
  s = await st(); assert.equal(s.motions.find(m => m.id === fr).status, 'friendly_pending');
  await act(fr, 'accept_friendly');
  s = await st(); assert.match(s.motions.find(m => m.id === main).text, /protected bike lane/);

  // friendly with objection becomes regular amendment awaiting second
  const fr2 = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'amend', parent_id: main, friendly: true, proposed_text: 'something else' })).data.id;
  await act(fr2, 'object_friendly'); s = await st(); assert.equal(s.motions.find(m => m.id === fr2).status, 'pending_second');
  await act(fr2, 'no_second');

  // undo restores
  s = await st(); assert.equal(s.motions.find(m => m.id === fr2).status, 'no_second');
  await A('POST', `/api/admin/meetings/${mid}/undo`); s = await st(); assert.equal(s.motions.find(m => m.id === fr2).status, 'pending_second');
  await act(fr2, 'withdraw');

  // lay on table (lower precedence check: postpone indefinitely after table should warn)
  const tbl = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'lay_on_table', maker: 'Member 7', seconder: 'Member 8' })).data.id;
  const r = await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'postpone_indefinitely', seconder: 'x' });
  assert.equal(r.status, 400); assert.equal(r.data.confirm, true);
  await act(tbl, 'call_vote'); await act(tbl, 'tally', { yes: 5, no: 3 }); await act(tbl, 'announce');
  s = await st(); assert.equal(s.motions.find(m => m.id === main).status, 'tabled');

  // take from table
  const tft = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'take_from_table', target_id: main, seconder: 'Member 1' })).data.id;
  await act(tft, 'consent');
  s = await st(); assert.equal(s.motions.find(m => m.id === main).status, 'debate');

  // previous question needs 2/3: 5-3 fails (5*3=15 < 16)
  const pq = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'previous_question', seconder: 'Member 2' })).data.id;
  await act(pq, 'call_vote'); await act(pq, 'tally', { yes: 5, no: 3 }); await act(pq, 'announce');
  s = await st(); assert.equal(s.motions.find(m => m.id === pq).status, 'failed');
  // 6-3 passes and puts main to vote
  const pq2 = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'previous_question', seconder: 'Member 2' })).data.id;
  await act(pq2, 'call_vote'); await act(pq2, 'tally', { yes: 6, no: 3 }); await act(pq2, 'announce');
  s = await st(); assert.equal(s.motions.find(m => m.id === main).status, 'voting');
  await act(main, 'tally', { yes: 7, no: 1 }); await act(main, 'announce');
  s = await st(); assert.equal(s.motions.find(m => m.id === main).status, 'adopted');

  // public state & board page are readable without login, admin endpoints aren't
  const pub = await fetch(`${base}/api/public/meetings/${mid}/state`).then(r => r.json());
  assert.equal(pub.board.slug, 'queens-cb1'); assert.ok(!('pw_hash' in pub.board));
  assert.equal((await fetch(`${base}/api/admin/meetings`)).status, 401);

  // adjourn motion ends meeting
  const adj = (await A('POST', `/api/admin/meetings/${mid}/motions`, { type: 'adjourn', seconder: 'Member 3' })).data.id;
  await act(adj, 'consent'); s = await st(); assert.equal(s.meeting.status, 'adjourned');
});

test('vote basis math', () => {
  const R = require('../public/js/rules.js');
  assert.equal(R.decide({ yes: 5, no: 4, abstain: 10 }, 'majority', { vote_basis: 'cast' }).adopted, true);
  assert.equal(R.decide({ yes: 5, no: 4, abstain: 10 }, 'majority', { vote_basis: 'present' }, 19).adopted, false);
  assert.equal(R.decide({ yes: 4, no: 4 }, 'majority', { vote_basis: 'cast' }).adopted, false, 'tie fails');
  assert.equal(R.decide({ yes: 20, no: 0 }, 'majority', { vote_basis: 'appointed', total_members: 50 }).adopted, false);
  assert.equal(R.decide({ yes: 26, no: 0 }, 'majority', { vote_basis: 'appointed', total_members: 50 }).adopted, true);
  assert.equal(R.decide({ yes: 10, no: 5 }, 'two_thirds', { vote_basis: 'cast' }).adopted, true);
  assert.equal(R.applyAmendment('the quick fox', { action: 'strike_insert', strike: 'quick', insert: 'slow' }), 'the slow fox');
  assert.equal(R.applyAmendment('the fox', { action: 'insert', position: 'after', anchor: 'the', insert: 'red' }), 'the red fox');
});
