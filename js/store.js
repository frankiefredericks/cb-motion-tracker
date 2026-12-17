// Meeting state, kept in this browser (localStorage) and shared live between the
// control panel and the projector window (same browser, same site).
(function () {
  const KEY = 'cbm.meeting.v1', UNDO_KEY = 'cbm.undo.v1';
  const R = window.RULES;
  const listeners = [];
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('cbm') : null;

  const blank = () => ({ boardId: '', board: '', title: 'Board Meeting', date: new Date().toISOString().slice(0, 10), agenda: '', banner: '', motions: [], events: [], nextId: 1, savedAt: Date.now() });
  let state = load();

  function load() { try { return Object.assign(blank(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch { return blank(); } }
  function undoStack() { try { return JSON.parse(localStorage.getItem(UNDO_KEY)) || []; } catch { return []; } }
  function emit() { listeners.forEach(fn => fn(state)); }
  function persist() {
    state.savedAt = Date.now();
    localStorage.setItem(KEY, JSON.stringify(state));
    localStorage.setItem('cbm.rev', String(state.savedAt));
    if (channel) channel.postMessage('changed');
    emit();
  }
  // Another window changed the meeting: reload and redraw.
  const reload = () => { state = load(); emit(); };
  window.addEventListener('storage', (e) => { if (e.key === KEY) reload(); });
  if (channel) channel.onmessage = reload;
  // Safety net if a browser misses the change events: re-check every second.
  setInterval(() => { const rev = localStorage.getItem('cbm.rev'); if (rev && rev !== String(state.savedAt)) reload(); }, 1000);

  // Heartbeats so each window can tell whether the other one is really connected.
  // (Hidden windows are throttled by the browser, so allow a generous gap.)
  const HEARTBEAT_MS = 2000, STALE_MS = 75000;
  function heartbeat(myKey) {
    const beat = () => { try { localStorage.setItem(myKey, String(Date.now())); } catch {} };
    beat(); setInterval(beat, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', beat);
    window.addEventListener('pagehide', () => localStorage.removeItem(myKey));
  }
  const isAlive = (otherKey) => Date.now() - (+localStorage.getItem(otherKey) || 0) < STALE_MS;

  // Every change goes through here so it can be undone.
  function change(label, fn) {
    const before = JSON.stringify(state);
    fn();
    const stack = undoStack(); stack.push({ label, data: before }); while (stack.length > 60) stack.shift();
    try { localStorage.setItem(UNDO_KEY, JSON.stringify(stack)); } catch {}
    persist();
  }
  function undo() {
    const stack = undoStack(); const last = stack.pop(); if (!last) return null;
    localStorage.setItem(UNDO_KEY, JSON.stringify(stack));
    state = JSON.parse(last.data); persist(); return last.label;
  }

  // ---- helpers
  const byId = (id) => state.motions.find(m => m.id === +id);
  const pending = () => state.motions.filter(m => R.isPending(m.status)).sort((a, b) => a.seq - b.seq);
  const nextSeq = () => state.motions.reduce((x, m) => Math.max(x, m.seq), 0) + 1;
  const content = (m) => (m.type === 'amend' ? m.proposed_text : m.text) || '';
  const now = () => new Date().toISOString();
  const name = (m) => {
    if (m.type === 'amend') { if (m.friendly) return 'Friendly Amendment'; const p = byId(m.parent_id); return p && p.type === 'amend' ? 'Secondary Amendment' : 'Primary Amendment'; }
    return R.TYPES[m.type].label;
  };
  const log = (motionId, message) => { state.events.unshift({ id: Date.now() + Math.random(), ts: now(), motion_id: motionId, message }); state.events.length = Math.min(state.events.length, 200); };
  const dispose = (m, status, note) => { m.status = status; m.disposed_at = now(); if (note) m.note = note; };
  const descendants = (id) => { const out = []; const walk = (pid) => state.motions.filter(m => m.parent_id === pid).forEach(c => { out.push(c); walk(c.id); }); walk(id); return out; };
  const rootOf = (m) => { let c = m; while (c && c.parent_id && byId(c.parent_id)) c = byId(c.parent_id); return c; };
  class RuleError extends Error { constructor(msg, canOverride) { super(msg); this.canOverride = canOverride; } }

  // ---- making a motion
  function addMotion(b) {
    const def = R.TYPES[b.type]; if (!def) throw new RuleError('Choose a motion type.');
    const p = pending(), top = p[p.length - 1];
    let parent = null, target = null;
    if (def.needsParent || b.type === 'amend') {
      parent = b.parent_id ? byId(b.parent_id) : top;
      if (!parent || !R.isPending(parent.status)) throw new RuleError('This motion applies to a pending motion, and none is pending.');
    }
    if (def.needsTarget) { target = byId(b.target_id); if (!target) throw new RuleError('Choose the motion this applies to.'); }
    if (b.type === 'take_from_table' && target.status !== 'tabled') throw new RuleError('Only a tabled motion can be taken from the table.');
    if (b.type === 'amend') {
      if (!R.TYPES[parent.type].amendable) throw new RuleError(`${R.TYPES[parent.type].label} can't be amended.`);
      if (parent.type === 'amend' && byId(parent.parent_id) && byId(parent.parent_id).type === 'amend') throw new RuleError('An amendment to a secondary amendment is not allowed (no third degree).');
      if (p.some(x => x.type === 'amend' && x.parent_id === parent.id)) throw new RuleError('An amendment to that motion is already pending. Finish it first.');
      if (!String(b.proposed_text || '').trim()) throw new RuleError('Enter the amendment.');
    }
    if (!b.force) {
      if (b.type === 'main' && p.length) throw new RuleError('A new main motion is normally out of order while another motion is pending.', true);
      if (top && def.rank != null) {
        const topRank = R.TYPES[top.type].rank;
        if (topRank != null && def.rank <= topRank && !(b.type === 'amend' && parent && parent.id === top.id))
          throw new RuleError(`${def.label} is normally out of order while “${name(top)}” is pending (it ranks lower).`, true);
      }
    }
    let id;
    change('new motion', () => {
      id = state.nextId++;
      const friendly = b.type === 'amend' && !!b.friendly;
      const m = {
        id, seq: nextSeq(), type: b.type, parent_id: parent ? parent.id : null, target_id: target ? target.id : null, friendly,
        status: friendly ? 'friendly_pending' : (def.second && !String(b.seconder || '').trim() ? 'pending_second' : 'debate'),
        text: String(b.text || '').trim() || (b.type === 'amend' ? '' : def.label), proposed_text: b.type === 'amend' ? String(b.proposed_text).trim() : null,
        base_text: parent ? content(parent) : null, instruction: String(b.instruction || '').trim() || null,
        maker: String(b.maker || '').trim(), seconder: String(b.seconder || '').trim(), agenda_item: state.agenda || '', created_at: now(), disposed_at: null,
      };
      state.motions.push(m);
      log(id, `${name(m)} moved${m.maker ? ' by ' + m.maker : ''}${m.seconder ? ', seconded by ' + m.seconder : ''}`);
    });
    return id;
  }

  // What happens when a motion is adopted.
  function applyAdoption(m) {
    const parent = byId(m.parent_id), target = byId(m.target_id);
    const carry = (root, status) => { dispose(root, status); descendants(root.id).filter(d => R.isPending(d.status)).forEach(d => dispose(d, status)); };
    switch (m.type) {
      case 'amend': if (parent.type === 'amend') parent.proposed_text = m.proposed_text; else parent.text = m.proposed_text; break;
      case 'previous_question': parent.status = 'voting'; break;
      case 'lay_on_table': carry(rootOf(parent), 'tabled'); break;
      case 'postpone_definitely': carry(rootOf(parent), 'postponed'); break;
      case 'commit': carry(rootOf(parent), 'referred'); break;
      case 'postpone_indefinitely': carry(rootOf(parent), 'killed'); break;
      case 'take_from_table': case 'reconsider': {
        const back = [target, ...descendants(target.id).filter(d => d.status === 'tabled')];
        back.forEach(d => { d.status = 'debate'; d.disposed_at = null; d.note = null; d.seq = nextSeq(); });
        break;
      }
      case 'rescind': dispose(target, 'rescinded'); break;
      case 'recess': state.banner = 'In Recess'; break;
      case 'adjourn': state.banner = 'Meeting Adjourned'; pending().forEach(x => { if (x.id !== m.id) dispose(x, 'unfinished'); }); break;
    }
  }

  function act(id, action, extra = {}) {
    const m = byId(id); if (!m) return;
    const n = name(m);
    change(`${action.replace(/_/g, ' ')}: ${n}`, () => {
      switch (action) {
        case 'second': m.status = 'debate'; if (extra.seconder) m.seconder = extra.seconder; log(id, `${n} seconded${m.seconder ? ' by ' + m.seconder : ''}`); break;
        case 'no_second': dispose(m, 'no_second'); log(id, `${n} died for lack of a second`); break;
        case 'accept_friendly': dispose(m, 'adopted_consent', 'Accepted by the maker with no objection'); applyAdoption(m); log(id, 'Friendly amendment accepted with no objection'); break;
        case 'object_friendly': m.friendly = false; m.status = m.seconder ? 'debate' : 'pending_second'; log(id, 'Objection to the friendly amendment — it becomes a regular amendment'); break;
        case 'call_vote': m.status = 'voting'; log(id, `Vote on ${n}`); break;
        case 'back_to_debate': m.status = 'debate'; log(id, `${n} back to discussion`); break;
        case 'adopted': dispose(m, 'adopted'); log(id, `${n} ADOPTED`); applyAdoption(m); break;
        case 'consent': dispose(m, 'adopted_consent', 'No objection'); log(id, `${n} adopted with no objection`); applyAdoption(m); break;
        case 'failed': dispose(m, 'failed'); log(id, `${n} FAILED`); break;
        case 'withdraw': dispose(m, 'withdrawn'); descendants(id).filter(d => R.isPending(d.status)).forEach(d => dispose(d, 'withdrawn')); log(id, `${n} withdrawn`); break;
        case 'out_of_order': dispose(m, 'out_of_order', extra.note); log(id, `${n} ruled out of order`); break;
        case 'edit':
          ['text', 'proposed_text', 'instruction', 'maker', 'seconder'].forEach(k => { if (extra[k] != null) m[k] = String(extra[k]).trim(); });
          log(id, `${n}: wording updated`); break;
      }
    });
  }

  function setMeeting(fields) { change('meeting details', () => Object.assign(state, fields)); }
  function newMeeting(fields) { change('new meeting', () => { state = Object.assign(blank(), { board: state.board, boardId: state.boardId }, fields); }); }

  // Roster for the drop-downs: this laptop's edits, else the published list, else typical committees.
  const ROSTER_KEY = (id) => 'cbm.roster.' + (id || 'none');
  function roster(id = state.boardId) {
    let local = null; try { local = JSON.parse(localStorage.getItem(ROSTER_KEY(id))); } catch {}
    const pub = (window.BOARDS && BOARDS.ROSTERS[id]) || null;
    const src = local || pub;
    return {
      members: (src && src.members) || [], committees: (src && src.committees && src.committees.length ? src.committees : BOARDS.TYPICAL_COMMITTEES),
      origin: local ? 'local' : (pub ? 'published' : 'none'), source: pub && pub.source, as_of: pub && pub.as_of, typicalCommittees: !(src && src.committees && src.committees.length),
    };
  }
  function saveRoster(id, members, committees) { localStorage.setItem(ROSTER_KEY(id), JSON.stringify({ members, committees })); emit(); }
  function resetRoster(id) { localStorage.removeItem(ROSTER_KEY(id)); emit(); }

  window.STORE = {
    roster, saveRoster, resetRoster, heartbeat, isAlive,
    get: () => state, subscribe: (fn) => { listeners.push(fn); fn(state); }, undo, undoLabel: () => (undoStack().slice(-1)[0] || {}).label,
    addMotion, act, setMeeting, newMeeting, byId, pending, content, name, RuleError,
  };
})();
