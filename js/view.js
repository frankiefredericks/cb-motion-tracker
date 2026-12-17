// Small shared helpers for both windows.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Text of a motion. An amendment shows tracked changes against the words it amends.
function motionTextHtml(m) {
  if (m.type !== 'amend') return esc(m.text || '');
  const p = STORE.byId(m.parent_id);
  const base = RULES.isPending(m.status) && p ? STORE.content(p) : (m.base_text || '');
  return RULES.diffWords(base, m.proposed_text || '').map(d => d.t === 'same' ? esc(d.s) : `<${d.t}>${esc(d.s)}</${d.t}>`).join('');
}
const STATUS_TEXT = { debate: 'On the Floor', voting: 'Voting Now', adopted_consent: 'Adopted (No Objection)' };
function statusLabel(s) { return STATUS_TEXT[s] || (RULES.STATUS[s] || { label: s }).label; }
function statusClass(s) {
  if (['adopted', 'adopted_consent'].includes(s)) return 'ok';
  if (['failed', 'no_second', 'out_of_order', 'killed', 'rescinded'].includes(s)) return 'bad';
  if (s === 'voting') return 'vote'; if (s === 'debate') return 'debate';
  if (['pending_second', 'friendly_pending'].includes(s)) return 'wait';
  return 'muted';
}
function fmtTime(ts) { return ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''; }
function fmtDate(d) { if (!d) return ''; const x = new Date(d + 'T12:00:00'); return isNaN(x) ? d : x.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); }
function depthOf(m) { let d = 0, c = m; while (c && c.parent_id && STORE.byId(c.parent_id)) { d++; c = STORE.byId(c.parent_id); } return Math.min(d, 3); }
function toast(msg, kind = 'info') {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.className = 'show ' + kind; clearTimeout(t._h); t._h = setTimeout(() => (t.className = ''), 3500);
}
