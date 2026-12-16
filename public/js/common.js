// Shared browser helpers.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cbm' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let data = null; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error((data && data.error) || `Request failed (${r.status})`); e.status = r.status; e.data = data; throw e; }
  return data;
}

function toast(msg, kind = 'info') {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.className = 'show ' + kind; clearTimeout(t._h); t._h = setTimeout(() => (t.className = ''), 4000);
}

function motionName(m, byId) {
  if (m.type === 'amend') {
    if (m.friendly) return 'Friendly Amendment';
    const p = byId[m.parent_id]; return p && p.type === 'amend' ? 'Secondary Amendment' : 'Primary Amendment';
  }
  return RULES.TYPES[m.type] ? RULES.TYPES[m.type].label : m.type;
}

// Text of a motion as HTML. Amendments show a tracked-changes diff against the text they amend.
function motionTextHtml(m, byId) {
  if (m.type === 'amend') {
    const p = byId[m.parent_id];
    const live = R.isPending(m.status);
    const base = live && p ? (p.type === 'amend' ? p.proposed_text : p.text) : (m.base_text || '');
    return RULES.diffWords(base, m.proposed_text || '').map(d => d.t === 'same' ? esc(d.s) : d.t === 'del' ? `<del>${esc(d.s)}</del>` : `<ins>${esc(d.s)}</ins>`).join('');
  }
  return esc(m.text || '');
}
const R = window.RULES;

function statusLabel(s) { return (RULES.STATUS[s] || { label: s }).label; }
function statusClass(s) {
  if (['adopted', 'adopted_consent'].includes(s)) return 'ok';
  if (['failed', 'no_second', 'out_of_order', 'killed', 'rescinded'].includes(s)) return 'bad';
  if (s === 'voting') return 'vote'; if (s === 'debate') return 'debate';
  if (['pending_second', 'friendly_pending'].includes(s)) return 'wait';
  return 'muted';
}
function fmtTime(ts) { if (!ts) return ''; const d = new Date(ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z'); return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
function fmtDate(d) { if (!d) return ''; const x = new Date(d + 'T12:00:00'); return isNaN(x) ? d : x.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); }
function tallyText(m) { if (m.yes == null && m.no == null) return ''; return `${m.yes || 0} in favor · ${m.no || 0} opposed · ${m.abstain || 0} abstaining${m.recuse ? ' · ' + m.recuse + ' recused' : ''}`; }

// Live meeting state via Server-Sent Events, falling back to polling.
function subscribe(meetingId, onState) {
  let es, poll;
  const start = () => {
    es = new EventSource(`/api/public/meetings/${meetingId}/stream`);
    es.addEventListener('state', e => onState(JSON.parse(e.data)));
    es.onerror = () => { if (!poll) poll = setInterval(async () => { try { onState(await api('GET', `/api/public/meetings/${meetingId}/state`)); } catch {} }, 5000); };
    es.onopen = () => { clearInterval(poll); poll = null; };
  };
  start();
  return () => { es && es.close(); clearInterval(poll); };
}
