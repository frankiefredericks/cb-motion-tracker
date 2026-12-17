'use strict';
// Community Board Motion Tracker — zero-dependency Node server (Node >= 22.5).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const R = require('./public/js/rules.js');
const mailer = require('./lib/mailer.js');
const zoom = require('./lib/zoom.js');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PLATFORM_ADMINS = (process.env.PLATFORM_ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
const PRODUCTION = process.env.NODE_ENV === 'production';
const SECURE_COOKIES = PRODUCTION;
// Public base URL used in emailed links. Required in production so a forged Host header can't poison reset links.
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
if (PRODUCTION && !PUBLIC_URL) console.warn('WARNING: PUBLIC_URL is not set; password-reset emails are disabled until it is.');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------- database
const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS boards (
  id INTEGER PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, borough TEXT, district TEXT,
  total_members INTEGER NOT NULL DEFAULT 50, quorum INTEGER, vote_basis TEXT NOT NULL DEFAULT 'cast',
  verified INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pw_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'parliamentarian',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY, board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL, title TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY, board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  title TEXT NOT NULL, meeting_date TEXT, location TEXT, status TEXT NOT NULL DEFAULT 'scheduled',
  agenda_item TEXT, display_message TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, started_at TEXT, ended_at TEXT);
CREATE TABLE IF NOT EXISTS attendance (meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE, present INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (meeting_id, member_id));
CREATE TABLE IF NOT EXISTS motions (
  id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  parent_id INTEGER, target_id INTEGER, type TEXT NOT NULL, status TEXT NOT NULL, friendly INTEGER NOT NULL DEFAULT 0,
  text TEXT, proposed_text TEXT, base_text TEXT, instruction TEXT, maker TEXT, seconder TEXT, threshold TEXT,
  agenda_item TEXT, yes INTEGER, no INTEGER, abstain INTEGER, recuse INTEGER, result_note TEXT, seq INTEGER NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, disposed_at TEXT);
CREATE TABLE IF NOT EXISTS votes (motion_id INTEGER NOT NULL REFERENCES motions(id) ON DELETE CASCADE, member_id INTEGER NOT NULL, vote TEXT NOT NULL, PRIMARY KEY (motion_id, member_id));
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, motion_id INTEGER, ts TEXT DEFAULT CURRENT_TIMESTAMP, user_name TEXT, message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY, meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, label TEXT, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS zoom_participants (
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, participant_key TEXT NOT NULL,
  name TEXT, email TEXT, member_id INTEGER, in_meeting INTEGER NOT NULL DEFAULT 1, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (meeting_id, participant_key));
`);
// Additive migrations for databases created by earlier versions.
for (const [table, col, def] of [
  ['boards', 'remote_counts_quorum', 'INTEGER NOT NULL DEFAULT 0'], ['boards', 'charter_majority', 'INTEGER NOT NULL DEFAULT 0'], ['boards', 'zoom_secret', 'TEXT'],
  ['members', 'email', 'TEXT'], ['attendance', 'mode', "TEXT NOT NULL DEFAULT 'in_person'"], ['attendance', 'source', "TEXT NOT NULL DEFAULT 'manual'"],
  ['meetings', 'zoom_meeting_id', 'TEXT'], ['meetings', 'zoom_join_url', 'TEXT'],
]) { if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); }
const q = (sql) => db.prepare(sql);
const one = (sql, ...a) => q(sql).get(...a);
const all = (sql, ...a) => q(sql).all(...a);
const run = (sql, ...a) => q(sql).run(...a);
function tx(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }

// ---------------------------------------------------------------- helpers
class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const bad = (msg, extra) => { throw new HttpError(400, msg, extra); };
const str = (v, max = 5000) => (v == null ? '' : String(v)).slice(0, max).trim();

function hashPw(pw) { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(pw, salt, 64); return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`; }
function checkPw(pw, stored) {
  const [, salt, hash] = String(stored).split('$'); if (!salt) return false;
  const h = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(h, Buffer.from(hash, 'hex'));
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function parseCookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'Content-Type': isObj ? 'application/json' : 'text/plain', ...securityHeaders, ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  ...(PRODUCTION ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'",
};
async function readBody(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > 1e6) throw new HttpError(413, 'Body too large'); chunks.push(c); }
  req.rawBody = Buffer.concat(chunks).toString('utf8');
  if (!chunks.length) return {};
  try { return JSON.parse(req.rawBody); } catch { bad('Invalid JSON'); }
}

// login rate-limit (per IP, in memory)
const attempts = new Map();
function rateLimit(ip, max = 10) {
  const now = Date.now(); const a = (attempts.get(ip) || []).filter(t => now - t < 15 * 60e3);
  if (a.length >= max) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  a.push(now); attempts.set(ip, a);
}

function currentUser(req) {
  const tok = parseCookies(req).sid; if (!tok) return null;
  const s = one('SELECT * FROM sessions WHERE token_hash = ?', sha(tok));
  if (!s || s.expires_at < Date.now()) return null;
  return one('SELECT u.id, u.board_id, u.email, u.name, u.role, b.slug board_slug, b.name board_name FROM users u JOIN boards b ON b.id = u.board_id WHERE u.id = ?', s.user_id) || null;
}
function startSession(res, userId) {
  const tok = crypto.randomBytes(32).toString('base64url');
  const exp = Date.now() + 14 * 864e5;
  run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)', sha(tok), userId, exp);
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  res.setHeader('Set-Cookie', `sid=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${14 * 86400}${SECURE_COOKIES ? '; Secure' : ''}`);
}

// ---------------------------------------------------------------- live updates (SSE)
const streams = new Map(); // meetingId -> Set(res)
function broadcast(meetingId) {
  const set = streams.get(+meetingId); if (!set || !set.size) return;
  const data = `event: state\ndata: ${JSON.stringify(meetingState(meetingId))}\n\n`;
  for (const r of set) r.write(data);
}
setInterval(() => { for (const set of streams.values()) for (const r of set) r.write(': ping\n\n'); }, 25e3).unref();

// ---------------------------------------------------------------- domain
function boardPublic(b) { return b && { id: b.id, slug: b.slug, name: b.name, borough: b.borough, district: b.district, total_members: b.total_members, quorum: b.quorum || Math.floor(b.total_members / 2) + 1, vote_basis: b.vote_basis, remote_counts_quorum: !!b.remote_counts_quorum, charter_majority: !!b.charter_majority, verified: !!b.verified }; }

function meetingState(meetingId) {
  const m = one('SELECT * FROM meetings WHERE id = ?', meetingId); if (!m) return null;
  const board = boardPublic(one('SELECT * FROM boards WHERE id = ?', m.board_id));
  const motions = all('SELECT * FROM motions WHERE meeting_id = ? ORDER BY seq', meetingId);
  const votes = all('SELECT v.* FROM votes v JOIN motions mo ON mo.id = v.motion_id WHERE mo.meeting_id = ?', meetingId);
  const members = all("SELECT m.id, m.name, m.title, COALESCE(a.present, 0) present, COALESCE(a.mode, 'in_person') mode, COALESCE(a.source, 'manual') source FROM members m LEFT JOIN attendance a ON a.member_id = m.id AND a.meeting_id = ? WHERE m.board_id = ? AND m.active = 1 ORDER BY m.name", meetingId, m.board_id);
  const events = all('SELECT id, motion_id, ts, message FROM events WHERE meeting_id = ? ORDER BY id DESC LIMIT 40', meetingId);
  const present = members.filter(x => x.present).length;
  const remote = members.filter(x => x.present && x.mode === 'remote').length;
  const quorum_count = board.remote_counts_quorum ? present : present - remote;
  const zp = all('SELECT member_id FROM zoom_participants WHERE meeting_id = ? AND in_meeting = 1', meetingId);
  const zoom_live = { total: zp.length, members: zp.filter(z => z.member_id).length };
  for (const mo of motions) mo.votes = votes.filter(v => v.motion_id === mo.id).map(v => ({ member_id: v.member_id, vote: v.vote }));
  return { board, meeting: m, motions, members, present, remote, in_person: present - remote, quorum_count, quorum_met: quorum_count >= board.quorum, zoom_live, events, server_time: new Date().toISOString() };
}

function logEvent(meetingId, motionId, user, message) { run('INSERT INTO events (meeting_id, motion_id, user_name, message) VALUES (?,?,?,?)', meetingId, motionId, user ? user.name : null, message); }

function snapshot(meetingId, label) {
  const data = JSON.stringify({
    meeting: one('SELECT status, agenda_item, display_message, started_at, ended_at FROM meetings WHERE id = ?', meetingId),
    motions: all('SELECT * FROM motions WHERE meeting_id = ?', meetingId),
    votes: all('SELECT v.* FROM votes v JOIN motions mo ON mo.id = v.motion_id WHERE mo.meeting_id = ?', meetingId),
  });
  run('INSERT INTO snapshots (meeting_id, label, data) VALUES (?,?,?)', meetingId, label, data);
  run('DELETE FROM snapshots WHERE meeting_id = ? AND id NOT IN (SELECT id FROM snapshots WHERE meeting_id = ? ORDER BY id DESC LIMIT 50)', meetingId, meetingId);
}
function undo(meetingId, user) {
  const s = one('SELECT * FROM snapshots WHERE meeting_id = ? ORDER BY id DESC LIMIT 1', meetingId);
  if (!s) bad('Nothing to undo');
  const d = JSON.parse(s.data);
  tx(() => {
    run('DELETE FROM motions WHERE meeting_id = ?', meetingId);
    const cols = d.motions.length ? Object.keys(d.motions[0]) : [];
    for (const mo of d.motions) run(`INSERT INTO motions (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map(c => mo[c]));
    for (const v of d.votes) run('INSERT INTO votes (motion_id, member_id, vote) VALUES (?,?,?)', v.motion_id, v.member_id, v.vote);
    const mt = d.meeting;
    run('UPDATE meetings SET status=?, agenda_item=?, display_message=?, started_at=?, ended_at=? WHERE id=?', mt.status, mt.agenda_item, mt.display_message, mt.started_at, mt.ended_at, meetingId);
    run('DELETE FROM snapshots WHERE id = ?', s.id);
    logEvent(meetingId, null, user, `Undo: ${s.label}`);
  });
}

const pendingOf = (meetingId) => all('SELECT * FROM motions WHERE meeting_id = ? ORDER BY seq', meetingId).filter(m => R.isPending(m.status));
const descendants = (meetingId, rootId) => {
  const ms = all('SELECT * FROM motions WHERE meeting_id = ?', meetingId); const out = [];
  const walk = (id) => ms.filter(m => m.parent_id === id).forEach(c => { out.push(c); walk(c.id); });
  walk(rootId); return out;
};
const rootOf = (mo) => { let cur = mo; const seen = new Set(); while (cur && cur.parent_id && !seen.has(cur.id)) { seen.add(cur.id); cur = one('SELECT * FROM motions WHERE id = ?', cur.parent_id); } return cur; };
const nextSeq = (meetingId) => one('SELECT COALESCE(MAX(seq), 0) s FROM motions WHERE meeting_id = ?', meetingId).s + 1;
const contentOf = (mo) => (mo.type === 'amend' ? mo.proposed_text : mo.text) || '';
const label = (mo) => (mo.type === 'amend' ? (mo.friendly ? 'Friendly amendment' : (mo.parent_type === 'amend' ? 'Secondary amendment' : 'Amendment')) : R.TYPES[mo.type].label);
function dispose(id, status, note) { run('UPDATE motions SET status = ?, result_note = COALESCE(?, result_note), disposed_at = CURRENT_TIMESTAMP WHERE id = ?', status, note || null, id); }

function createMotion(meeting, b, user) {
  const type = str(b.type, 40); const def = R.TYPES[type]; if (!def) bad('Unknown motion type');
  const pending = pendingOf(meeting.id); const top = pending[pending.length - 1];
  let parent = null, target = null;
  if (def.needsParent || type === 'amend') {
    parent = b.parent_id ? one('SELECT * FROM motions WHERE id = ? AND meeting_id = ?', +b.parent_id, meeting.id) : top;
    if (!parent || !R.isPending(parent.status)) bad('This motion must apply to a pending motion.');
  }
  if (def.needsTarget) {
    target = one('SELECT * FROM motions WHERE id = ? AND meeting_id IN (SELECT id FROM meetings WHERE board_id = ?)', +b.target_id, meeting.board_id);
    if (!target) bad('Choose the motion this applies to.');
    if (type === 'take_from_table' && target.status !== 'tabled') bad('Only a tabled motion can be taken from the table.');
  }
  if (type === 'main' && pending.length && !b.force) bad('A main motion can only be made when no other motion is pending.', { confirm: true });
  if (type === 'amend') {
    if (!R.TYPES[parent.type].amendable) bad(`${R.TYPES[parent.type].label} is not amendable.`);
    if (parent.type === 'amend') { const gp = one('SELECT type FROM motions WHERE id = ?', parent.parent_id); if (gp && gp.type === 'amend') bad('Amendments of the third degree are not allowed.'); }
    if (pending.some(p => p.type === 'amend' && p.parent_id === parent.id)) bad('An amendment to that motion is already pending. Dispose of it first.');
    if (!str(b.proposed_text, 20000)) bad('Resulting text is required for an amendment.');
  }
  if (!b.force && top && def.rank != null) {
    const topRank = R.TYPES[top.type].rank;
    if (topRank != null && def.rank <= topRank && !(type === 'amend' && parent && parent.id === top.id))
      bad(`${def.label} is out of order while “${label(top)}” is pending (lower precedence).`, { confirm: true });
  }
  const friendly = type === 'amend' && b.friendly ? 1 : 0;
  const status = friendly ? 'friendly_pending' : (def.second && !b.seconder ? 'pending_second' : 'debate');
  const seq = nextSeq(meeting.id);
  let threshold = R.THRESHOLDS[b.threshold] ? b.threshold : def.threshold;
  const text = str(b.text, 20000) || (type === 'amend' ? str(b.instruction, 2000) : def.label);
  const r = run(`INSERT INTO motions (meeting_id, parent_id, target_id, type, status, friendly, text, proposed_text, base_text, instruction, maker, seconder, threshold, agenda_item, seq)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    meeting.id, parent ? parent.id : null, target ? target.id : null, type, status, friendly, text,
    type === 'amend' ? str(b.proposed_text, 20000) : null, parent ? contentOf(parent) : (target ? contentOf(target) : null),
    str(b.instruction, 2000) || null, str(b.maker, 200) || null, str(b.seconder, 200) || null, threshold, meeting.agenda_item || null, seq);
  const id = Number(r.lastInsertRowid);
  logEvent(meeting.id, id, user, `${friendly ? 'Friendly amendment' : def.label} moved${b.maker ? ' by ' + str(b.maker) : ''}${b.seconder ? ', seconded by ' + str(b.seconder) : ''}`);
  return id;
}

function tallyFor(mo, meeting) {
  const votes = all('SELECT vote FROM votes WHERE motion_id = ?', mo.id);
  if (votes.length) {
    const c = { yes: 0, no: 0, abstain: 0, recuse: 0 }; votes.forEach(v => { if (c[v.vote] != null) c[v.vote]++; }); return c;
  }
  return { yes: mo.yes || 0, no: mo.no || 0, abstain: mo.abstain || 0, recuse: mo.recuse || 0 };
}

function applyAdoption(mo, meeting, user) {
  const parent = mo.parent_id ? one('SELECT * FROM motions WHERE id = ?', mo.parent_id) : null;
  const target = mo.target_id ? one('SELECT * FROM motions WHERE id = ?', mo.target_id) : null;
  const carry = (root, status) => { dispose(root.id, status); descendants(meeting.id, root.id).filter(d => R.isPending(d.status)).forEach(d => dispose(d.id, status)); };
  switch (mo.type) {
    case 'amend':
      if (parent.type === 'amend') run('UPDATE motions SET proposed_text = ? WHERE id = ?', mo.proposed_text, parent.id);
      else run('UPDATE motions SET text = ? WHERE id = ?', mo.proposed_text, parent.id);
      break;
    case 'previous_question': run("UPDATE motions SET status = 'voting' WHERE id = ?", parent.id); break;
    case 'lay_on_table': carry(rootOf(parent), 'tabled'); break;
    case 'postpone_definitely': carry(rootOf(parent), 'postponed'); break;
    case 'commit': carry(rootOf(parent), 'referred'); break;
    case 'postpone_indefinitely': carry(rootOf(parent), 'killed'); break;
    case 'take_from_table': case 'reconsider':
      if (target.meeting_id !== meeting.id) { // motion from an earlier meeting: bring a copy into this meeting
        run(`INSERT INTO motions (meeting_id, type, status, text, maker, seconder, threshold, agenda_item, seq, result_note)
          VALUES (?, ?, 'debate', ?, ?, ?, ?, ?, ?, ?)`, meeting.id, target.type, target.text, target.maker, target.seconder, target.threshold, target.agenda_item, nextSeq(meeting.id), `Brought back from an earlier meeting (motion #${target.id})`);
        run('UPDATE motions SET result_note = ? WHERE id = ?', `${mo.type === 'reconsider' ? 'Reconsidered' : 'Taken from the table'} at meeting #${meeting.id}`, target.id);
        break;
      }
      if (mo.type === 'reconsider') {
        run("UPDATE motions SET status = 'debate', disposed_at = NULL, yes = NULL, no = NULL, abstain = NULL, recuse = NULL, result_note = NULL, seq = ? WHERE id = ?", nextSeq(meeting.id), target.id);
        run('DELETE FROM votes WHERE motion_id = ?', target.id);
        break;
      }
      {
      run("UPDATE motions SET status = 'debate', disposed_at = NULL, seq = ? WHERE id = ?", nextSeq(meeting.id), target.id);
      descendants(target.meeting_id, target.id).filter(d => d.status === 'tabled').sort((x, y) => x.seq - y.seq).forEach(d => run("UPDATE motions SET status = 'debate', disposed_at = NULL, seq = ? WHERE id = ?", nextSeq(meeting.id), d.id));
      }
      break;
    case 'rescind': dispose(target.id, 'rescinded'); break;
    case 'recess': run("UPDATE meetings SET display_message = 'In Recess' WHERE id = ?", meeting.id); break;
    case 'adjourn':
      run("UPDATE meetings SET status = 'adjourned', ended_at = CURRENT_TIMESTAMP WHERE id = ?", meeting.id);
      pendingOf(meeting.id).forEach(p => { if (p.id !== mo.id) dispose(p.id, 'unfinished'); });
      break;
  }
}

function motionAction(mo, meeting, board, b, user) {
  const a = str(b.action, 40);
  const need = (...st) => { if (!st.includes(mo.status)) bad(`Not allowed while motion is “${R.STATUS[mo.status].label}”.`); };
  const name = label({ ...mo, parent_type: mo.parent_id ? (one('SELECT type FROM motions WHERE id = ?', mo.parent_id) || {}).type : null });
  switch (a) {
    case 'second': need('pending_second'); run("UPDATE motions SET status = 'debate', seconder = ? WHERE id = ?", str(b.seconder, 200) || mo.seconder, mo.id); logEvent(meeting.id, mo.id, user, `${name} seconded${b.seconder ? ' by ' + str(b.seconder) : ''}; question stated`); break;
    case 'no_second': need('pending_second'); dispose(mo.id, 'no_second'); logEvent(meeting.id, mo.id, user, `${name} died for lack of a second`); break;
    case 'accept_friendly': need('friendly_pending');
      dispose(mo.id, 'adopted_consent', 'Accepted by maker; no objection');
      applyAdoption({ ...mo }, meeting, user); logEvent(meeting.id, mo.id, user, 'Friendly amendment accepted without objection'); break;
    case 'object_friendly': need('friendly_pending');
      run("UPDATE motions SET friendly = 0, status = CASE WHEN seconder IS NULL OR seconder = '' THEN 'pending_second' ELSE 'debate' END WHERE id = ?", mo.id);
      logEvent(meeting.id, mo.id, user, 'Objection to friendly amendment — treated as a regular amendment'); break;
    case 'call_vote': need('debate'); run("UPDATE motions SET status = 'voting' WHERE id = ?", mo.id); logEvent(meeting.id, mo.id, user, `Vote called on ${name}`); break;
    case 'back_to_debate': need('voting'); run("UPDATE motions SET status = 'debate' WHERE id = ?", mo.id); run('DELETE FROM votes WHERE motion_id = ?', mo.id); logEvent(meeting.id, mo.id, user, `${name} returned to debate`); break;
    case 'tally': need('voting');
      run('UPDATE motions SET yes = ?, no = ?, abstain = ?, recuse = ? WHERE id = ?', Math.max(0, +b.yes || 0), Math.max(0, +b.no || 0), Math.max(0, +b.abstain || 0), Math.max(0, +b.recuse || 0), mo.id);
      return 'quiet';
    case 'vote': need('voting'); {
      const mem = one('SELECT id FROM members WHERE id = ? AND board_id = ?', +b.member_id, board.id); if (!mem) bad('Unknown member');
      if (!b.vote) run('DELETE FROM votes WHERE motion_id = ? AND member_id = ?', mo.id, mem.id);
      else { if (!['yes', 'no', 'abstain', 'recuse'].includes(b.vote)) bad('Bad vote'); run('INSERT INTO votes (motion_id, member_id, vote) VALUES (?,?,?) ON CONFLICT(motion_id, member_id) DO UPDATE SET vote = excluded.vote', mo.id, mem.id, b.vote); }
      return 'quiet';
    }
    case 'announce': case 'declare_adopted': case 'declare_failed': {
      need('voting');
      const t = tallyFor(mo, meeting);
      run('UPDATE motions SET yes = ?, no = ?, abstain = ?, recuse = ? WHERE id = ?', t.yes, t.no, t.abstain, t.recuse, mo.id);
      const present = one('SELECT COUNT(*) c FROM attendance WHERE meeting_id = ? AND present = 1', meeting.id).c;
      const d = R.decide(t, mo.threshold, board, present);
      let adopted = d.adopted, note = d.explanation;
      if (a === 'declare_adopted' && !adopted) { adopted = true; note = 'Declared adopted by the chair. ' + note; }
      if (a === 'declare_failed' && adopted) { adopted = false; note = 'Declared failed by the chair. ' + note; }
      dispose(mo.id, adopted ? 'adopted' : 'failed', note);
      logEvent(meeting.id, mo.id, user, `${name} ${adopted ? 'ADOPTED' : 'FAILED'} — ${t.yes} in favor, ${t.no} opposed, ${t.abstain} abstaining${t.recuse ? ', ' + t.recuse + ' recused' : ''}`);
      if (adopted) applyAdoption(mo, meeting, user);
      break;
    }
    case 'consent': need('debate', 'voting'); dispose(mo.id, 'adopted_consent', 'Adopted by unanimous consent (no objection)'); logEvent(meeting.id, mo.id, user, `${name} adopted by unanimous consent`); applyAdoption(mo, meeting, user); break;
    case 'withdraw': need('pending_second', 'debate', 'friendly_pending', 'voting'); dispose(mo.id, 'withdrawn'); descendants(meeting.id, mo.id).filter(d => R.isPending(d.status)).forEach(d => dispose(d.id, 'withdrawn')); logEvent(meeting.id, mo.id, user, `${name} withdrawn`); break;
    case 'out_of_order': need('pending_second', 'debate', 'friendly_pending'); dispose(mo.id, 'out_of_order', str(b.note, 500) || null); logEvent(meeting.id, mo.id, user, `${name} ruled out of order`); break;
    case 'edit': {
      if (!R.isPending(mo.status) && !b.force) bad('Only pending motions can be edited.');
      const fields = {}; ['text', 'proposed_text', 'instruction', 'maker', 'seconder'].forEach(k => { if (b[k] != null) fields[k] = str(b[k], 20000); });
      if (b.threshold && R.THRESHOLDS[b.threshold]) fields.threshold = b.threshold;
      const keys = Object.keys(fields); if (!keys.length) bad('Nothing to change');
      run(`UPDATE motions SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`, ...keys.map(k => fields[k]), mo.id);
      logEvent(meeting.id, mo.id, user, `${name}: ${keys.includes('text') || keys.includes('proposed_text') ? 'language revised' : 'details updated'}`);
      break;
    }
    default: bad('Unknown action');
  }
}

// ---------------------------------------------------------------- routing
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, opts });
};

// --- shared helpers for routes
function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  return `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host || 'localhost'}`;
}
function zoomFields(b) {
  const url = str(b.zoom_join_url, 500);
  if (url && !/^https:\/\/([a-z0-9-]+\.)*zoom(gov)?\.us\//i.test(url)) bad('Zoom link must be an https://…zoom.us/ address.');
  let id = zoom.meetingIdDigits(b.zoom_meeting_id);
  if (!id && url) id = zoom.meetingIdDigits((url.match(/\/j\/(\d+)/) || [])[1]);
  if (id && (id.length < 9 || id.length > 12)) bad('Zoom meeting ID should be 9–12 digits.');
  return { id: id || null, url: url || null };
}
// mode: 'in_person' | 'remote' | null (keep existing)
function setAttendance(meetingId, memberId, present, mode, source) {
  run(`INSERT INTO attendance (meeting_id, member_id, present, mode, source) VALUES (?,?,?,?,?)
    ON CONFLICT(meeting_id, member_id) DO UPDATE SET present = excluded.present, source = excluded.source${mode ? ', mode = excluded.mode' : ''}`,
    meetingId, memberId, present ? 1 : 0, mode || 'in_person', source);
}

// --- auth
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
route('POST', '/api/auth/signup', async (req, res, p, b) => {
  rateLimit(req.socket.remoteAddress);
  const boardName = str(b.boardName, 120), slug = str(b.slug, 40).toLowerCase(), name = str(b.name, 120), email = str(b.email, 200).toLowerCase(), pw = String(b.password || '');
  if (!boardName || !name) bad('Board name and your name are required.');
  if (!SLUG_RE.test(slug)) bad('Web address must be 3–40 lowercase letters, numbers or dashes.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad('Enter a valid email.');
  if (pw.length < 10) bad('Password must be at least 10 characters.');
  if (one('SELECT 1 FROM boards WHERE slug = ?', slug)) bad('That web address is taken.');
  if (one('SELECT 1 FROM users WHERE email = ?', email)) bad('An account with that email already exists.');
  const total = Math.min(Math.max(+b.totalMembers || 50, 1), 100);
  const uid = tx(() => {
    const bid = Number(run("INSERT INTO boards (slug, name, borough, district, total_members, vote_basis) VALUES (?,?,?,?,?, 'present')", slug, boardName, str(b.borough, 40), str(b.district, 20), total).lastInsertRowid);
    return Number(run("INSERT INTO users (board_id, email, name, pw_hash, role) VALUES (?,?,?,?, 'admin')", bid, email, name, hashPw(pw)).lastInsertRowid);
  });
  startSession(res, uid); send(res, 200, { ok: true });
});
route('POST', '/api/auth/login', async (req, res, p, b) => {
  rateLimit(req.socket.remoteAddress);
  const u = one('SELECT * FROM users WHERE email = ?', str(b.email, 200).toLowerCase());
  if (!u || !checkPw(String(b.password || ''), u.pw_hash)) throw new HttpError(401, 'Incorrect email or password.');
  startSession(res, u.id); send(res, 200, { ok: true });
});
route('POST', '/api/auth/logout', async (req, res) => {
  const tok = parseCookies(req).sid; if (tok) run('DELETE FROM sessions WHERE token_hash = ?', sha(tok));
  res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0'); send(res, 200, { ok: true });
});
route('GET', '/api/auth/me', async (req, res, p, b, user) => send(res, 200, { user: user ? { ...user, platform_admin: PLATFORM_ADMINS.includes(user.email) } : null }));
route('POST', '/api/auth/password', async (req, res, p, b, user) => {
  const u = one('SELECT * FROM users WHERE id = ?', user.id);
  if (!checkPw(String(b.current || ''), u.pw_hash)) bad('Current password is incorrect.');
  if (String(b.password || '').length < 10) bad('New password must be at least 10 characters.');
  run('UPDATE users SET pw_hash = ? WHERE id = ?', hashPw(String(b.password)), u.id); send(res, 200, { ok: true });
}, { auth: true });

// --- public
const RESET_TTL = 60 * 60e3; // emailed links: 1 hour
function createResetToken(userId, ttl) {
  const tok = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM password_resets WHERE expires_at < ? OR used = 1', Date.now());
  run('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?,?,?)', sha(tok), userId, Date.now() + ttl);
  return tok;
}
route('POST', '/api/auth/forgot', async (req, res, p, b) => {
  rateLimit('forgot:' + req.socket.remoteAddress, 5);
  const email = str(b.email, 200).toLowerCase();
  const generic = { ok: true, message: 'If that email has an account, a reset link is on its way. Check your inbox (and spam folder).' };
  const u = email && one('SELECT u.*, b.name board_name FROM users u JOIN boards b ON b.id = u.board_id WHERE u.email = ?', email);
  if (!u) return send(res, 200, generic); // don't reveal whether an account exists
  if (PRODUCTION && !PUBLIC_URL) { console.error('Password reset requested but PUBLIC_URL is not set'); return send(res, 200, generic); }
  try { rateLimit('forgot-user:' + u.id, 3); } catch { return send(res, 200, generic); } // same answer either way
  const tok = createResetToken(u.id, RESET_TTL);
  const link = `${baseUrl(req)}/reset?token=${tok}`;
  try {
    await mailer.sendMail({ to: u.email, subject: 'Reset your Motion Tracker password',
      text: `Hello ${u.name},\n\nSomeone (hopefully you) asked to reset the password for your ${u.board_name} account on the Community Board Motion Tracker.\n\nReset it here (link works once and expires in 1 hour):\n${link}\n\nIf you didn't ask for this, ignore this email; your password won't change.\n` });
  } catch (e) { console.error('Password reset email failed:', e.message); }
  send(res, 200, generic);
});
route('GET', '/api/auth/reset/:token', async (req, res, p) => {
  const r = one('SELECT r.*, u.email FROM password_resets r JOIN users u ON u.id = r.user_id WHERE token_hash = ?', sha(p.token));
  if (!r || r.used || r.expires_at < Date.now()) throw new HttpError(400, 'This reset link is invalid or has expired. Request a new one.');
  send(res, 200, { email: r.email });
});
route('POST', '/api/auth/reset', async (req, res, p, b) => {
  rateLimit('reset:' + req.socket.remoteAddress);
  const r = one('SELECT * FROM password_resets WHERE token_hash = ?', sha(String(b.token || '')));
  if (!r || r.used || r.expires_at < Date.now()) bad('This reset link is invalid or has expired. Request a new one.');
  if (String(b.password || '').length < 10) bad('Password must be at least 10 characters.');
  tx(() => {
    run('UPDATE password_resets SET used = 1 WHERE user_id = ?', r.user_id);
    run('UPDATE users SET pw_hash = ? WHERE id = ?', hashPw(String(b.password)), r.user_id);
    run('DELETE FROM sessions WHERE user_id = ?', r.user_id); // sign out everywhere
  });
  startSession(res, r.user_id); send(res, 200, { ok: true });
});

route('GET', '/api/public/boards', async (req, res, p, b, u, url) => {
  const s = '%' + str(url.searchParams.get('q'), 80) + '%';
  send(res, 200, all("SELECT b.slug, b.name, b.borough, b.district, b.verified, EXISTS(SELECT 1 FROM meetings m WHERE m.board_id = b.id AND m.status = 'live') live FROM boards b WHERE b.name LIKE ? OR b.slug LIKE ? ORDER BY b.verified DESC, b.name LIMIT 100", s, s));
});
route('GET', '/api/public/boards/:slug', async (req, res, p) => {
  const bd = one('SELECT * FROM boards WHERE slug = ?', p.slug); if (!bd) throw new HttpError(404, 'Board not found');
  send(res, 200, { board: boardPublic(bd), meetings: all('SELECT id, title, meeting_date, location, status, zoom_join_url FROM meetings WHERE board_id = ? ORDER BY COALESCE(meeting_date, created_at) DESC, id DESC LIMIT 200', bd.id) });
});
route('GET', '/api/public/boards/:slug/live', async (req, res, p) => {
  const bd = one('SELECT id FROM boards WHERE slug = ?', p.slug); if (!bd) throw new HttpError(404, 'Board not found');
  const m = one("SELECT id FROM meetings WHERE board_id = ? AND status = 'live' ORDER BY started_at DESC LIMIT 1", bd.id)
    || one('SELECT id FROM meetings WHERE board_id = ? ORDER BY COALESCE(started_at, created_at) DESC LIMIT 1', bd.id);
  send(res, 200, { meeting_id: m ? m.id : null });
});
route('GET', '/api/public/meetings/:id/state', async (req, res, p) => { const s = meetingState(+p.id); if (!s) throw new HttpError(404, 'Meeting not found'); send(res, 200, s); });
route('GET', '/api/public/meetings/:id/stream', async (req, res, p) => {
  const s = meetingState(+p.id); if (!s) throw new HttpError(404, 'Meeting not found');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(s)}\n\n`);
  const id = +p.id; if (!streams.has(id)) streams.set(id, new Set()); streams.get(id).add(res);
  req.on('close', () => streams.get(id).delete(res));
});

// --- admin: board, team, members
const requireAdmin = (u) => { if (u.role !== 'admin') throw new HttpError(403, 'Board admin role required.'); };
route('GET', '/api/admin/board', async (req, res, p, b, u) => {
  const bd = one('SELECT * FROM boards WHERE id = ?', u.board_id);
  send(res, 200, { board: boardPublic(bd), quorum_custom: bd.quorum, zoom_configured: !!bd.zoom_secret,
    zoom_webhook_url: `${baseUrl(req)}/api/zoom/webhook/${bd.slug}`, mail_configured: mailer.isConfigured() });
}, { auth: true });
route('PUT', '/api/admin/board', async (req, res, p, b, u) => {
  requireAdmin(u);
  const total = Math.min(Math.max(+b.total_members || 50, 1), 100);
  const quorum = b.quorum ? Math.min(Math.max(+b.quorum, 1), total) : null;
  run('UPDATE boards SET name = ?, borough = ?, district = ?, total_members = ?, quorum = ?, vote_basis = ?, remote_counts_quorum = ?, charter_majority = ? WHERE id = ?',
    str(b.name, 120) || u.board_name, str(b.borough, 40), str(b.district, 20), total, quorum, R.VOTE_BASIS[b.vote_basis] ? b.vote_basis : 'present',
    b.remote_counts_quorum ? 1 : 0, b.charter_majority ? 1 : 0, u.board_id);
  if (b.zoom_secret != null && b.zoom_secret !== '') run('UPDATE boards SET zoom_secret = ? WHERE id = ?', b.zoom_secret === '-' ? null : str(b.zoom_secret, 200), u.board_id);
  send(res, 200, { ok: true });
}, { auth: true });
route('GET', '/api/admin/users', async (req, res, p, b, u) => send(res, 200, all('SELECT id, name, email, role, created_at FROM users WHERE board_id = ? ORDER BY name', u.board_id)), { auth: true });
route('POST', '/api/admin/users', async (req, res, p, b, u) => {
  requireAdmin(u);
  const email = str(b.email, 200).toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) bad('Enter a valid email.');
  if (one('SELECT 1 FROM users WHERE email = ?', email)) bad('That email already has an account.');
  if (String(b.password || '').length < 10) bad('Temporary password must be at least 10 characters.');
  run('INSERT INTO users (board_id, email, name, pw_hash, role) VALUES (?,?,?,?,?)', u.board_id, email, str(b.name, 120) || email, hashPw(String(b.password)), b.role === 'admin' ? 'admin' : 'parliamentarian');
  send(res, 200, { ok: true });
}, { auth: true });
route('POST', '/api/admin/users/:id/reset-link', async (req, res, p, b, u) => {
  requireAdmin(u);
  const t = one('SELECT * FROM users WHERE id = ? AND board_id = ?', +p.id, u.board_id); if (!t) throw new HttpError(404, 'User not found');
  const tok = createResetToken(t.id, 24 * 60 * 60e3);
  const link = `${baseUrl(req)}/reset?token=${tok}`;
  let emailed = false;
  if (b.email && mailer.isConfigured()) {
    try { await mailer.sendMail({ to: t.email, subject: 'Set your Motion Tracker password', text: `Hello ${t.name},\n\n${u.name} sent you a link to set your password for ${u.board_name} on the Community Board Motion Tracker:\n${link}\n\nThe link works once and expires in 24 hours.\n` }); emailed = true; }
    catch (e) { console.error('Reset email failed:', e.message); }
  }
  send(res, 200, { link, emailed, expires_hours: 24 });
}, { auth: true });
route('DELETE', '/api/admin/users/:id', async (req, res, p, b, u) => {
  requireAdmin(u); if (+p.id === u.id) bad("You can't remove yourself.");
  run('DELETE FROM users WHERE id = ? AND board_id = ?', +p.id, u.board_id); send(res, 200, { ok: true });
}, { auth: true });
route('GET', '/api/admin/members', async (req, res, p, b, u) => send(res, 200, all('SELECT * FROM members WHERE board_id = ? ORDER BY active DESC, name', u.board_id)), { auth: true });
route('POST', '/api/admin/members', async (req, res, p, b, u) => {
  const names = String(b.names || b.name || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 100);
  if (!names.length) bad('Enter at least one name.');
  tx(() => names.forEach(n => {
    const [nm, title, email] = n.split('|').map(s => s.trim());
    run('INSERT INTO members (board_id, name, title, email) VALUES (?,?,?,?)', u.board_id, nm.slice(0, 120), (title || '').slice(0, 80) || null, (email || '').toLowerCase().slice(0, 200) || null);
  }));
  send(res, 200, { ok: true });
}, { auth: true });
route('PUT', '/api/admin/members/:id', async (req, res, p, b, u) => {
  run('UPDATE members SET name = ?, title = ?, email = ?, active = ? WHERE id = ? AND board_id = ?', str(b.name, 120), str(b.title, 80) || null, str(b.email, 200).toLowerCase() || null, b.active ? 1 : 0, +p.id, u.board_id); send(res, 200, { ok: true });
}, { auth: true });
route('DELETE', '/api/admin/members/:id', async (req, res, p, b, u) => { run('DELETE FROM members WHERE id = ? AND board_id = ?', +p.id, u.board_id); send(res, 200, { ok: true }); }, { auth: true });

// --- admin: meetings
const ownMeeting = (u, id) => { const m = one('SELECT * FROM meetings WHERE id = ? AND board_id = ?', +id, u.board_id); if (!m) throw new HttpError(404, 'Meeting not found'); return m; };
route('GET', '/api/admin/meetings', async (req, res, p, b, u) => send(res, 200, all('SELECT m.*, (SELECT COUNT(*) FROM motions WHERE meeting_id = m.id) motion_count FROM meetings m WHERE board_id = ? ORDER BY COALESCE(meeting_date, created_at) DESC, id DESC', u.board_id)), { auth: true });
route('POST', '/api/admin/meetings', async (req, res, p, b, u) => {
  const title = str(b.title, 200); if (!title) bad('Title is required.');
  const z = zoomFields(b);
  const id = Number(run('INSERT INTO meetings (board_id, title, meeting_date, location, zoom_meeting_id, zoom_join_url) VALUES (?,?,?,?,?,?)', u.board_id, title, str(b.meeting_date, 20) || null, str(b.location, 200) || null, z.id, z.url).lastInsertRowid);
  send(res, 200, { id });
}, { auth: true });
route('PUT', '/api/admin/meetings/:id', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id);
  const z = zoomFields(b);
  run('UPDATE meetings SET title = ?, meeting_date = ?, location = ?, zoom_meeting_id = ?, zoom_join_url = ? WHERE id = ?', str(b.title, 200) || m.title, str(b.meeting_date, 20) || null, str(b.location, 200) || null, z.id, z.url, m.id);
  broadcast(m.id); send(res, 200, { ok: true });
}, { auth: true });
route('DELETE', '/api/admin/meetings/:id', async (req, res, p, b, u) => { requireAdmin(u); const m = ownMeeting(u, p.id); run('DELETE FROM meetings WHERE id = ?', m.id); send(res, 200, { ok: true }); }, { auth: true });
route('GET', '/api/admin/meetings/:id/state', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id); const s = meetingState(m.id);
  s.can_undo = !!one('SELECT 1 FROM snapshots WHERE meeting_id = ?', m.id);
  s.undo_label = (one('SELECT label FROM snapshots WHERE meeting_id = ? ORDER BY id DESC LIMIT 1', m.id) || {}).label || null;
  s.board_motions = all("SELECT mo.id, mo.type, mo.status, mo.text, mo.meeting_id, mt.title meeting_title FROM motions mo JOIN meetings mt ON mt.id = mo.meeting_id WHERE mt.board_id = ? AND mo.type = 'main' AND mo.status IN ('adopted','adopted_consent','failed','tabled','postponed','referred') ORDER BY mo.id DESC LIMIT 100", u.board_id);
  send(res, 200, s);
}, { auth: true });
route('POST', '/api/admin/meetings/:id/status', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id); snapshot(m.id, 'meeting status change');
  if (b.status === 'live') { run("UPDATE meetings SET status = 'live', started_at = COALESCE(started_at, CURRENT_TIMESTAMP), ended_at = NULL WHERE id = ?", m.id); logEvent(m.id, null, u, 'Meeting called to order'); }
  else if (b.status === 'adjourned') { run("UPDATE meetings SET status = 'adjourned', ended_at = CURRENT_TIMESTAMP WHERE id = ?", m.id); logEvent(m.id, null, u, 'Meeting adjourned'); }
  else if (b.status === 'scheduled') run("UPDATE meetings SET status = 'scheduled' WHERE id = ?", m.id);
  else bad('Bad status');
  broadcast(m.id); send(res, 200, { ok: true });
}, { auth: true });
route('PUT', '/api/admin/meetings/:id/display', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id);
  if (b.agenda_item != null) run('UPDATE meetings SET agenda_item = ? WHERE id = ?', str(b.agenda_item, 500) || null, m.id);
  if (b.display_message != null) run('UPDATE meetings SET display_message = ? WHERE id = ?', str(b.display_message, 500) || null, m.id);
  broadcast(m.id); send(res, 200, { ok: true });
}, { auth: true });
route('PUT', '/api/admin/meetings/:id/attendance', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id);
  const list = Array.isArray(b.entries) ? b.entries : [{ member_id: b.member_id, present: b.present, mode: b.mode }];
  tx(() => list.forEach(e => {
    if (!one('SELECT 1 FROM members WHERE id = ? AND board_id = ?', +e.member_id, u.board_id)) return;
    setAttendance(m.id, +e.member_id, !!e.present, e.mode === 'remote' ? 'remote' : (e.mode === 'in_person' ? 'in_person' : null), 'manual');
  }));
  broadcast(m.id); send(res, 200, { ok: true });
}, { auth: true });
route('POST', '/api/admin/meetings/:id/motions', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id); if (m.status === 'adjourned') bad('This meeting is adjourned. Reopen it to continue.');
  const id = tx(() => { snapshot(m.id, 'new motion'); return createMotion(m, b, u); });
  broadcast(m.id); send(res, 200, { id });
}, { auth: true });
route('POST', '/api/admin/meetings/:id/undo', async (req, res, p, b, u) => { const m = ownMeeting(u, p.id); undo(m.id, u); broadcast(m.id); send(res, 200, { ok: true }); }, { auth: true });
route('POST', '/api/admin/motions/:id/action', async (req, res, p, b, u) => {
  const mo = one('SELECT mo.* FROM motions mo JOIN meetings mt ON mt.id = mo.meeting_id WHERE mo.id = ? AND mt.board_id = ?', +p.id, u.board_id);
  if (!mo) throw new HttpError(404, 'Motion not found');
  const m = one('SELECT * FROM meetings WHERE id = ?', mo.meeting_id), board = one('SELECT * FROM boards WHERE id = ?', u.board_id);
  tx(() => { if (!['tally', 'vote'].includes(b.action)) snapshot(m.id, `${b.action} on #${mo.seq}`); motionAction(mo, m, board, b, u); });
  broadcast(m.id); send(res, 200, { ok: true });
}, { auth: true });

// --- Zoom webhook: attendance sync. Authenticated by the board's Zoom secret token, not a session.
route('POST', '/api/zoom/webhook/:slug', async (req, res, p, b) => {
  const bd = one('SELECT * FROM boards WHERE slug = ?', p.slug);
  if (!bd || !bd.zoom_secret) throw new HttpError(404, 'Not found');
  if (!zoom.verify(bd.zoom_secret, req.headers, req.rawBody || '')) throw new HttpError(401, 'Bad signature');
  if (b.event === 'endpoint.url_validation') return send(res, 200, zoom.urlValidation(bd.zoom_secret, String(b.payload && b.payload.plainToken || '')));
  const obj = (b.payload && b.payload.object) || {}, part = obj.participant || {};
  const joined = b.event === 'meeting.participant_joined', left = b.event === 'meeting.participant_left';
  if (!joined && !left) return send(res, 200, { ok: true, ignored: b.event });
  const zid = zoom.meetingIdDigits(obj.id);
  const meetings = all("SELECT * FROM meetings WHERE board_id = ? AND zoom_meeting_id = ? AND status != 'adjourned'", bd.id, zid);
  const members = all('SELECT id, name, email FROM members WHERE board_id = ? AND active = 1', bd.id);
  const key = String(part.participant_user_id || part.user_id || part.id || part.email || part.user_name || '').slice(0, 200);
  const member = zoom.matchMember(members, part);
  for (const m of meetings) {
    run(`INSERT INTO zoom_participants (meeting_id, participant_key, name, email, member_id, in_meeting) VALUES (?,?,?,?,?,?)
      ON CONFLICT(meeting_id, participant_key) DO UPDATE SET name = excluded.name, email = excluded.email, member_id = excluded.member_id, in_meeting = excluded.in_meeting, updated_at = CURRENT_TIMESTAMP`,
      m.id, key, str(part.user_name, 200), str(part.email, 200), member ? member.id : null, joined ? 1 : 0);
    if (member) {
      const cur = one('SELECT * FROM attendance WHERE meeting_id = ? AND member_id = ?', m.id, member.id);
      if (joined && !(cur && cur.present && cur.mode === 'in_person')) { // never downgrade someone marked present in the room
        setAttendance(m.id, member.id, true, 'remote', 'zoom'); logEvent(m.id, null, null, `${member.name} joined remotely via Zoom`);
      }
      // only Zoom-sourced attendance is removed when they leave; and only if no other Zoom session for them remains
      if (left && cur && cur.source === 'zoom' && cur.mode === 'remote' && !one('SELECT 1 FROM zoom_participants WHERE meeting_id = ? AND member_id = ? AND in_meeting = 1', m.id, member.id)) {
        setAttendance(m.id, member.id, false, 'remote', 'zoom'); logEvent(m.id, null, null, `${member.name} left the Zoom meeting`);
      }
    }
    broadcast(m.id);
  }
  send(res, 200, { ok: true, matched: !!member, meetings: meetings.length });
});
route('GET', '/api/admin/meetings/:id/zoom', async (req, res, p, b, u) => {
  const m = ownMeeting(u, p.id);
  send(res, 200, all('SELECT z.name, z.email, z.in_meeting, z.member_id, mb.name member_name, z.updated_at FROM zoom_participants z LEFT JOIN members mb ON mb.id = z.member_id WHERE z.meeting_id = ? ORDER BY z.in_meeting DESC, z.name', m.id));
}, { auth: true });

// --- platform admin (verifies boards so the public can trust a listing)
route('GET', '/api/platform/boards', async (req, res, p, b, u) => {
  if (!PLATFORM_ADMINS.includes(u.email)) throw new HttpError(403, 'Forbidden');
  send(res, 200, all('SELECT b.*, (SELECT GROUP_CONCAT(email) FROM users WHERE board_id = b.id AND role = \'admin\') admins FROM boards b ORDER BY created_at DESC'));
}, { auth: true });
route('POST', '/api/platform/boards/:id/verify', async (req, res, p, b, u) => {
  if (!PLATFORM_ADMINS.includes(u.email)) throw new HttpError(403, 'Forbidden');
  run('UPDATE boards SET verified = ? WHERE id = ?', b.verified ? 1 : 0, +p.id); send(res, 200, { ok: true });
}, { auth: true });

// ---------------------------------------------------------------- pages & static
const PAGES = [
  [/^\/$/, 'index.html'], [/^\/signup$/, 'signup.html'], [/^\/login$/, 'login.html'], [/^\/forgot$/, 'forgot.html'], [/^\/reset$/, 'reset.html'],
  [/^\/admin$/, 'admin.html'], [/^\/admin\/meetings\/\d+$/, 'console.html'], [/^\/platform$/, 'platform.html'],
  [/^\/b\/[a-z0-9-]+$/, 'board.html'], [/^\/b\/[a-z0-9-]+\/live$/, 'display.html'],
  [/^\/b\/[a-z0-9-]+\/meetings\/\d+\/display$/, 'display.html'], [/^\/b\/[a-z0-9-]+\/meetings\/\d+$/, 'record.html'],
];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const PUBLIC = path.join(__dirname, 'public');
function serveFile(res, file) {
  const fp = path.join(PUBLIC, file);
  if (!fp.startsWith(PUBLIC + path.sep)) return send(res, 404, 'Not found');
  fs.readFile(fp, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...securityHeaders }); res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'Not found');
      const m = url.pathname.match(r.re); const params = {}; r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
      if (req.method !== 'GET' && !url.pathname.startsWith('/api/zoom/webhook/') && req.headers['x-requested-with'] !== 'cbm') throw new HttpError(403, 'Missing request header'); // CSRF guard
      const user = currentUser(req);
      if (r.opts.auth && !user) throw new HttpError(401, 'Please sign in.');
      const body = req.method === 'GET' ? {} : await readBody(req);
      return await r.handler(req, res, params, body, user, url);
    }
    const page = PAGES.find(([re]) => re.test(url.pathname));
    if (page) return serveFile(res, page[1]);
    if (/^\/(js|css)\/[\w.-]+$/.test(url.pathname) || url.pathname === '/favicon.svg') return serveFile(res, url.pathname.slice(1));
    if (/^\/docs\/[\w-]+\.md$/.test(url.pathname)) return fs.readFile(path.join(__dirname, url.pathname), (err, buf) => err ? send(res, 404, 'Not found') : send(res, 200, buf, { 'Content-Type': 'text/plain; charset=utf-8' }));
    send(res, 404, 'Not found');
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error', ...(e.extra || {}) });
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`Motion tracker running on http://localhost:${PORT}`));
module.exports = { server, db };
