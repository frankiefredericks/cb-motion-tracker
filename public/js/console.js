// Parliamentarian console.
(async function () {
  const me = await api('GET', '/api/auth/me').then(r => r.user).catch(() => null);
  if (!me) return (location.href = '/login');
  const meetingId = +location.pathname.split('/').pop();
  let S = null, byId = {}, dirty = false, voteMode = {};
  $('#displayLink').href = `/b/${me.board_slug}/meetings/${meetingId}/display`;
  $('#recordLink').href = `/b/${me.board_slug}/meetings/${meetingId}`;

  // ---------- data
  async function refresh() {
    try { S = await api('GET', `/api/admin/meetings/${meetingId}/state`); } catch (e) { if (e.status === 401) location.href = '/login'; return toast(e.message, 'error'); }
    byId = Object.fromEntries(S.motions.map(m => [m.id, m]));
    render();
  }
  let rt; subscribe(meetingId, () => { clearTimeout(rt); rt = setTimeout(refresh, 120); });
  async function act(id, action, extra = {}) {
    try { await api('POST', `/api/admin/motions/${id}/action`, { action, ...extra }); } catch (e) { toast(e.message, 'error'); }
    await refresh();
  }
  const pending = () => S.motions.filter(m => RULES.isPending(m.status)).sort((a, b) => a.seq - b.seq);
  const depth = (m) => { let d = 0, c = m; while (c && c.parent_id && byId[c.parent_id]) { d++; c = byId[c.parent_id]; } return Math.min(d, 3); };
  const content = (m) => m.type === 'amend' ? m.proposed_text : m.text;

  // ---------- header controls
  const setStatus = async (status) => { await api('POST', `/api/admin/meetings/${meetingId}/status`, { status }).catch(e => toast(e.message, 'error')); refresh(); };
  $('#startBtn').onclick = () => setStatus('live');
  $('#endBtn').onclick = () => confirm('Mark the meeting adjourned? (Use the “Adjourn” motion if the board votes to adjourn.)') && setStatus('adjourned');
  $('#reopenBtn').onclick = () => setStatus('live');
  $('#undoBtn').onclick = async () => { try { await api('POST', `/api/admin/meetings/${meetingId}/undo`); toast('Undone'); } catch (e) { toast(e.message, 'error'); } refresh(); };
  const setDisplay = (body) => api('PUT', `/api/admin/meetings/${meetingId}/display`, body).then(() => toast('Screen updated')).catch(e => toast(e.message, 'error'));
  $('#setAgenda').onclick = () => setDisplay({ agenda_item: $('#agenda').value });
  $('#agenda').addEventListener('keydown', e => e.key === 'Enter' && $('#setAgenda').click());
  $('#setBanner').onclick = () => setDisplay({ display_message: $('#banner').value });
  $('#clearBanner').onclick = () => { $('#banner').value = ''; setDisplay({ display_message: '' }); };
  $$('[data-banner]').forEach(b => b.onclick = () => { $('#banner').value = b.dataset.banner; setDisplay({ display_message: b.dataset.banner }); });

  // ---------- attendance
  const setAtt = (entries) => api('PUT', `/api/admin/meetings/${meetingId}/attendance`, { entries }).then(refresh).catch(e => toast(e.message, 'error'));
  $('#attendance').addEventListener('change', e => { if (e.target.dataset.mid) { const mem = S.members.find(x => x.id === +e.target.dataset.mid); setAtt([{ member_id: mem.id, present: e.target.checked, mode: mem.mode }]); } });
  $('#attendance').addEventListener('click', e => {
    const id = e.target.dataset.modefor; if (!id) return;
    const mem = S.members.find(x => x.id === +id);
    setAtt([{ member_id: mem.id, present: true, mode: mem.mode === 'remote' ? 'in_person' : 'remote' }]);
  });
  // meeting details & Zoom
  $('#meetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('PUT', `/api/admin/meetings/${meetingId}`, Object.fromEntries(new FormData(e.target))); toast('Details saved'); refresh(); } catch (err) { toast(err.message, 'error'); }
  });
  async function loadZoom() {
    if (!S || !S.meeting.zoom_meeting_id) return ($('#zoomBox').hidden = true);
    try {
      const list = await api('GET', `/api/admin/meetings/${meetingId}/zoom`); $('#zoomBox').hidden = false;
      const on = list.filter(z => z.in_meeting);
      $('#zoomSummary').textContent = `${on.length} connected · ${on.filter(z => z.member_id).length} board members`;
      $('#zoomList').innerHTML = on.length ? on.map(z => `<div>${esc(z.name || z.email || 'Participant')} ${z.member_id ? `<span class="pill ok">member: ${esc(z.member_name)}</span>` : '<span class="muted">(public / unmatched)</span>'}</div>`).join('') : '<div class="muted">No one connected yet — or Zoom attendance isn’t set up in Board settings.</div>';
    } catch {}
  }
  $('#allPresent').onclick = () => setAtt(S.members.map(m => ({ member_id: m.id, present: true })));
  $('#nonePresent').onclick = () => confirm('Clear attendance?') && setAtt(S.members.map(m => ({ member_id: m.id, present: false })));

  // ---------- new motion form
  const f = $('#mf');
  const groups = {};
  Object.entries(RULES.TYPES).forEach(([k, t]) => (groups[t.cls] = groups[t.cls] || []).push([k, t]));
  $('#mtype').innerHTML = Object.entries(groups).map(([cls, items]) => `<optgroup label="${esc(RULES.CLASS_LABELS[cls])}">${items.map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</optgroup>`).join('');
  $('#thresholdSel').innerHTML = Object.entries(RULES.THRESHOLDS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  const PLACEHOLDER = {
    main: 'Resolved, that Community Board 1 Queens recommends…',
    commit: 'Refer to the ___ Committee, with instructions to report back at the ___ meeting',
    postpone_definitely: 'Postpone to the ___ meeting',
    limit_debate: 'Limit debate to ___ minutes, ___ minutes per speaker',
    recess: 'Recess for ___ minutes', suspend_rules: 'Suspend the rules to…', appeal: 'Appeal the ruling that…',
    rescind: 'Rescind the motion adopted on ___ that…',
  };
  function typeChanged() {
    const type = f.type.value, def = RULES.TYPES[type];
    $('#typeHelp').textContent = `${def.help} ${def.second ? 'Needs a second.' : 'No second.'} ${def.debatable === true ? 'Debatable.' : def.debatable ? '' : 'Not debatable.'} Requires ${RULES.THRESHOLDS[def.threshold].toLowerCase()} vote.`;
    f.threshold.value = def.threshold;
    $('#parentWrap').hidden = !(def.needsParent || type === 'amend');
    $('#targetWrap').hidden = !def.needsTarget;
    $('#amendWrap').hidden = type !== 'amend';
    $('#textWrap').hidden = type === 'amend' || ['previous_question', 'lay_on_table', 'postpone_indefinitely', 'adjourn', 'take_from_table', 'reconsider'].includes(type);
    $('#textLabel').textContent = type === 'main' ? 'Text of the motion' : 'Details';
    $('#mtext').placeholder = PLACEHOLDER[type] || '';
    fillParents(); amendChanged();
  }
  function fillParents() {
    if (!S) return;
    const type = f.type.value, p = pending();
    const opts = type === 'amend' ? p.filter(m => RULES.TYPES[m.type].amendable && !(m.type === 'amend' && byId[m.parent_id] && byId[m.parent_id].type === 'amend')) : p;
    const prev = f.parent_id.value;
    f.parent_id.innerHTML = opts.slice().reverse().map(m => `<option value="${m.id}">#${m.seq} ${esc(motionName(m, byId))}: ${esc((content(m) || '').slice(0, 70))}</option>`).join('') || '<option value="">— no pending motion —</option>';
    if (opts.some(m => String(m.id) === prev)) f.parent_id.value = prev;
    const disposed = S.motions.filter(m => !RULES.isPending(m.status) && ['main', 'amend'].includes(m.type));
    const others = (S.board_motions || []).filter(m => m.meeting_id !== meetingId);
    const prevT = f.target_id.value;
    f.target_id.innerHTML = '<option value="">Choose…</option>' +
      (disposed.length ? `<optgroup label="This meeting">${disposed.map(m => `<option value="${m.id}">#${m.seq} [${esc(statusLabel(m.status))}] ${esc((content(m) || '').slice(0, 70))}</option>`).join('')}</optgroup>` : '') +
      (others.length ? `<optgroup label="Earlier meetings">${others.map(m => `<option value="${m.id}">${esc(m.meeting_title)} [${esc(statusLabel(m.status))}] ${esc((m.text || '').slice(0, 60))}</option>`).join('')}</optgroup>` : '');
    f.target_id.value = prevT;
  }
  let manualResult = false;
  function amendChanged() {
    if (f.type.value !== 'amend') return;
    const a = $('#aAction').value;
    $('#aStrikeW').hidden = !['strike', 'strike_insert'].includes(a);
    $('#aInsertW').hidden = !['insert', 'strike_insert', 'substitute'].includes(a);
    $('#aPosW').hidden = a !== 'insert';
    $('#aAnchor').hidden = !['after', 'before'].includes($('#aPos').value);
    const parent = byId[f.parent_id.value]; const base = parent ? content(parent) || '' : '';
    if (a === 'manual') { if (!manualResult) { $('#aResult').value = base; manualResult = true; } }
    else {
      manualResult = false;
      const r = RULES.applyAmendment(base, { action: a, insert: $('#aInsert').value, strike: $('#aStrike').value, position: $('#aPos').value, anchor: $('#aAnchor').value });
      $('#aResult').value = r == null ? '' : r;
      $('#mferr').textContent = r == null && ($('#aStrike').value || $('#aAnchor').value) ? 'Those words were not found in the motion — copy them exactly.' : '';
    }
    preview();
  }
  function preview() {
    const parent = byId[f.parent_id.value]; const base = parent ? content(parent) || '' : '';
    $('#aPreview').innerHTML = RULES.diffWords(base, $('#aResult').value).map(d => d.t === 'same' ? esc(d.s) : `<${d.t}>${esc(d.s)}</${d.t}>`).join('') || '<span class="muted">Preview</span>';
  }
  f.type.addEventListener('change', typeChanged);
  f.parent_id.addEventListener('change', amendChanged);
  ['#aAction', '#aStrike', '#aInsert', '#aPos', '#aAnchor'].forEach(s => $(s).addEventListener('input', amendChanged));
  $('#aResult').addEventListener('input', preview);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); $('#mferr').textContent = '';
    const b = Object.fromEntries(new FormData(f)); b.friendly = $('#friendly').checked;
    if (b.type === 'amend') {
      const a = $('#aAction').value;
      b.instruction = a === 'manual' ? 'Amend to read as shown' : RULES.describeAmendment({ action: a, insert: $('#aInsert').value, strike: $('#aStrike').value, position: $('#aPos').value, anchor: $('#aAnchor').value });
      if (!b.proposed_text.trim()) return ($('#mferr').textContent = 'Enter the amendment.');
    }
    if (b.type === 'main' && !b.text.trim()) return ($('#mferr').textContent = 'Enter the text of the motion.');
    const send = async (force) => {
      try { await api('POST', `/api/admin/meetings/${meetingId}/motions`, { ...b, force }); f.reset(); typeChanged(); manualResult = false; toast('Motion on the floor'); refresh(); }
      catch (err) { if (err.data && err.data.confirm && !force) { if (confirm(err.message + '\n\nThe chair may allow it anyway. Proceed?')) return send(true); } else $('#mferr').textContent = err.message; }
    };
    send(false);
  });
  typeChanged();

  // ---------- rendering
  function render() {
    const m = S.meeting;
    document.title = 'Console — ' + m.title;
    $('#mtitle').textContent = m.title;
    $('#mstatus').innerHTML = m.status === 'live' ? '<span class="pill live">● Live</span>' : `<span class="pill">${esc(m.status)}</span>`;
    $('#quorumPill').innerHTML = S.members.length ? `<span class="pill ${S.quorum_met ? 'ok' : 'bad'}">${S.present} present${S.remote ? ` (${S.remote} remote)` : ''} · quorum ${S.quorum_met ? 'met' : 'NOT met'} ${S.quorum_count}/${S.board.quorum}</span>` : '';
    $('#startBtn').hidden = m.status !== 'scheduled'; $('#endBtn').hidden = m.status !== 'live'; $('#reopenBtn').hidden = m.status !== 'adjourned';
    $('#undoBtn').disabled = !S.can_undo; $('#undoBtn').title = S.undo_label ? 'Undo: ' + S.undo_label : 'Nothing to undo';
    if (document.activeElement !== $('#agenda')) $('#agenda').value = m.agenda_item || '';
    if (document.activeElement !== $('#banner')) $('#banner').value = m.display_message || '';
    $('#memberList').innerHTML = S.members.map(x => `<option value="${esc(x.name)}">`).join('');
    $('#attendance').innerHTML = S.members.length ? S.members.map(x => `<div class="att"><label><input type="checkbox" data-mid="${x.id}" ${x.present ? 'checked' : ''}>${esc(x.name)}</label>${x.present ? `<button type="button" class="mode ${x.mode}" data-modefor="${x.id}" title="${x.source === 'zoom' ? 'Marked by Zoom. ' : ''}Click to switch">${x.mode === 'remote' ? (x.source === 'zoom' ? 'Zoom' : 'Remote') : 'Room'}</button>` : ''}</div>`).join('') : '<div class="muted">No roster yet. <a href="/admin#members">Add board members</a> to track attendance, quorum and roll-call votes.</div>';
    $('#attSummary').textContent = S.members.length ? `${S.in_person} in room${S.remote ? ' + ' + S.remote + ' remote' : ''} · quorum ${S.quorum_count}/${S.board.quorum}${S.remote && !S.board.remote_counts_quorum ? ' (room only)' : ''}` : '';
    const mf = $('#meetForm'); if (!mf.contains(document.activeElement)) ['title', 'meeting_date', 'location', 'zoom_join_url', 'zoom_meeting_id'].forEach(k => mf[k].value = m[k] || '');
    loadZoom();
    $('#log').innerHTML = S.events.map(e => `<div><span class="muted">${esc(fmtTime(e.ts))}</span> ${esc(e.message)}</div>`).join('') || '<div class="muted">Nothing yet.</div>';
    fillParents();
    const ae = document.activeElement;
    if (ae && $('#stack').contains(ae) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName)) { dirty = true; return; }
    renderStack();
  }
  $('#stack').addEventListener('focusout', () => setTimeout(() => { if (dirty && !$('#stack').contains(document.activeElement)) { dirty = false; renderStack(); } }, 50));

  function renderStack() {
    const p = pending(); const top = p[p.length - 1];
    $('#stack').innerHTML = p.length ? p.slice().reverse().map(m => card(m, m === top)).join('') : `<div class="card empty">No motion pending. ${S.meeting.status === 'scheduled' ? 'Call the meeting to order, then' : ''} use “New motion” to put a motion on the floor.</div>`;
    const d = S.motions.filter(m => !RULES.isPending(m.status)).sort((a, b) => b.seq - a.seq);
    $('#done').innerHTML = d.length ? d.map(m => `<div class="mcard"><div class="head"><span class="kind">#${m.seq} ${esc(motionName(m, byId))}</span><span class="pill ${statusClass(m.status)}">${esc(statusLabel(m.status))}</span></div>
      ${m.type === 'amend' && m.instruction ? `<div><i>${esc(m.instruction)}</i></div>` : ''}<div class="motion-text">${motionTextHtml(m, byId)}</div>
      <div class="meta">${[m.maker && 'Moved: ' + m.maker, m.seconder && 'Seconded: ' + m.seconder, tallyText(m), m.result_note].filter(Boolean).map(esc).join(' · ')}</div></div>`).join('') : '<div class="muted">None yet.</div>';
  }

  function card(m, isTop) {
    const def = RULES.TYPES[m.type];
    const btn = (action, label, cls = 'btn-ghost', extra = '') => `<button class="btn-sm ${cls}" data-act="${action}" data-id="${m.id}" ${extra}>${label}</button>`;
    let actions = '';
    if (m.status === 'pending_second') actions = `<input class="sec" data-id="${m.id}" placeholder="Seconder" list="memberList" style="max-width:180px">${btn('second', 'Seconded', 'btn-ok')}${btn('no_second', 'No second')}${btn('withdraw', 'Withdraw')}${btn('out_of_order', 'Out of order')}`;
    if (m.status === 'friendly_pending') actions = `${btn('accept_friendly', 'No objection — adopt', 'btn-ok')}${btn('object_friendly', 'Objection — treat as amendment', 'btn-wait')}${btn('withdraw', 'Withdraw')}`;
    if (m.status === 'debate') actions = `${btn('call_vote', 'Put the question (vote)', 'btn-vote')}${btn('consent', 'Adopt by unanimous consent')}${btn('edit', 'Edit language')}${btn('withdraw', 'Withdraw')}${btn('out_of_order', 'Out of order')}`;
    if (m.status === 'voting') actions = votingUI(m);
    if (m.status === 'pending_second' || m.status === 'friendly_pending') actions += btn('edit', 'Edit language');
    return `<div class="mcard indent${depth(m)} ${isTop ? 'top' : ''}" id="m${m.id}">
      <div class="head"><span class="kind">#${m.seq} ${esc(motionName(m, byId))}${isTop ? ' <span class="pill wait">Immediately pending</span>' : ''}</span><span class="pill ${statusClass(m.status)}">${esc(statusLabel(m.status))}</span></div>
      ${m.type === 'amend' && m.instruction ? `<div><i>${esc(m.instruction)}</i></div>` : ''}
      ${m.target_id && byId[m.target_id] ? `<div class="meta">Regarding #${byId[m.target_id].seq}: ${esc((content(byId[m.target_id]) || '').slice(0, 120))}</div>` : ''}
      <div class="motion-text">${motionTextHtml(m, byId)}</div>
      <div class="meta">${[m.maker && 'Moved: ' + m.maker, m.seconder && 'Seconded: ' + m.seconder, 'Requires ' + (RULES.THRESHOLDS[m.threshold] || '').toLowerCase(), def.debatable === false ? 'Not debatable' : ''].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="editor" id="ed${m.id}" hidden></div>
      <div class="actions">${isTop || m.status === 'voting' ? actions : `<span class="hint">Waiting on the motion(s) above. </span>${btn('edit', 'Edit language')}${btn('withdraw', 'Withdraw')}`}</div>
    </div>`;
  }

  function votingUI(m) {
    const mode = voteMode[m.id] || (m.votes.length ? 'roll' : 'tally');
    const members = S.members.filter(x => x.present).length ? S.members.filter(x => x.present) : S.members;
    const vmap = Object.fromEntries(m.votes.map(v => [v.member_id, v.vote]));
    const t = m.votes.length ? m.votes.reduce((c, v) => (c[v.vote]++, c), { yes: 0, no: 0, abstain: 0, recuse: 0 }) : { yes: m.yes || 0, no: m.no || 0, abstain: m.abstain || 0, recuse: m.recuse || 0 };
    const d = RULES.decide(t, m.threshold, S.board, S.present);
    let ui = `<div style="width:100%"><div class="row"><b>Record the vote:</b>
      <button class="btn-sm ${mode === 'tally' ? '' : 'btn-ghost'}" data-mode="tally" data-id="${m.id}">Hand count</button>
      <button class="btn-sm ${mode === 'roll' ? '' : 'btn-ghost'}" data-mode="roll" data-id="${m.id}" ${S.members.length ? '' : 'disabled title="Add a roster first"'}>Roll call</button></div>`;
    if (mode === 'tally') ui += `<div class="tally">${['yes', 'no', 'abstain', 'recuse'].map(k => `<div><label>${{ yes: 'In favor', no: 'Opposed', abstain: 'Abstain', recuse: 'Recused' }[k]}</label><input type="number" min="0" class="tin" data-k="${k}" data-id="${m.id}" value="${t[k]}" ${m.votes.length ? 'disabled' : ''}></div>`).join('')}</div>${m.votes.length ? '<div class="hint">Roll-call votes are recorded; counts come from the roll call.</div>' : ''}`;
    else ui += `<div class="row" style="margin-top:.4rem"><button class="btn-sm btn-ghost" data-fill="yes" data-id="${m.id}">Unmarked → In favor</button><button class="btn-sm btn-ghost" data-fill="clear" data-id="${m.id}">Clear roll call</button></div>
      <div class="rollcall">${members.map(x => `<div class="r"><span>${esc(x.name)}</span><span class="vbtns">${['yes', 'no', 'abstain', 'recuse'].map(v => `<button class="${vmap[x.id] === v ? 'on ' + v : ''}" data-vote="${v}" data-mem="${x.id}" data-id="${m.id}">${{ yes: 'Yes', no: 'No', abstain: 'Abs', recuse: 'Rec' }[v]}</button>`).join('')}</span></div>`).join('')}</div>`;
    ui += `<div class="preview" style="margin-top:.5rem"><b>${t.yes}–${t.no}–${t.abstain}${t.recuse ? '–' + t.recuse : ''}</b> · ${esc(d.explanation)} → <b style="color:${d.adopted ? 'var(--ok)' : 'var(--bad)'}">${d.adopted ? 'ADOPTED' : 'FAILS'}</b></div>
      <div class="actions"><button class="btn-sm btn-vote" data-act="announce" data-id="${m.id}">Announce result</button><button class="btn-sm btn-ghost" data-act="back_to_debate" data-id="${m.id}">Back to debate</button>
      <button class="btn-sm btn-ghost" data-act="declare_adopted" data-id="${m.id}" title="Chair declares result regardless of count (e.g. voice vote)">Chair: adopted</button><button class="btn-sm btn-ghost" data-act="declare_failed" data-id="${m.id}">Chair: failed</button></div></div>`;
    return ui;
  }

  function editor(m) {
    const el = $('#ed' + m.id); el.hidden = false;
    const isAm = m.type === 'amend';
    el.innerHTML = `<div class="preview"><label>${isAm ? 'Motion would read' : 'Text'}</label><textarea data-e="${isAm ? 'proposed_text' : 'text'}" rows="5">${esc(content(m) || '')}</textarea>
      ${isAm ? `<label>Instruction</label><input data-e="instruction" value="${esc(m.instruction || '')}">` : ''}
      <div class="grid2"><div><label>Moved by</label><input data-e="maker" list="memberList" value="${esc(m.maker || '')}"></div><div><label>Seconded by</label><input data-e="seconder" list="memberList" value="${esc(m.seconder || '')}"></div></div>
      <label>Vote required</label><select data-e="threshold">${Object.entries(RULES.THRESHOLDS).map(([k, v]) => `<option value="${k}" ${k === m.threshold ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
      <div class="row" style="margin-top:.5rem"><button class="btn-sm btn-ok" data-save="${m.id}">Save changes</button><button class="btn-sm btn-ghost" data-cancel="${m.id}">Cancel</button></div>
      <div class="hint">Wording changes are logged. Substantive changes to a pending motion should normally go through an amendment (or the maker&#39;s request with no objection).</div></div>`;
    $('textarea', el).focus();
  }

  // ---------- stack interactions
  const tallyTimers = {};
  $('#stack').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const id = +b.dataset.id, m = byId[id];
    if (b.dataset.act) {
      const a = b.dataset.act;
      if (a === 'edit') return editor(m);
      if (a === 'second') return act(id, 'second', { seconder: ($(`.sec[data-id="${id}"]`) || {}).value || '' });
      if (a === 'out_of_order') { const note = prompt('Reason for ruling (optional):', ''); if (note === null) return; return act(id, a, { note }); }
      if (a === 'withdraw' && !confirm('Withdraw this motion? (Once stated by the chair, withdrawal needs the maker’s request and no objection.)')) return;
      if (a === 'announce') { await flushTally(id); }
      return act(id, a);
    }
    if (b.dataset.mode) { voteMode[id] = b.dataset.mode; return renderStack(); }
    if (b.dataset.vote) {
      const cur = (m.votes.find(v => v.member_id === +b.dataset.mem) || {}).vote;
      return act(id, 'vote', { member_id: +b.dataset.mem, vote: cur === b.dataset.vote ? '' : b.dataset.vote });
    }
    if (b.dataset.fill) {
      const members = S.members.filter(x => x.present).length ? S.members.filter(x => x.present) : S.members;
      const voted = new Set(m.votes.map(v => v.member_id));
      const list = b.dataset.fill === 'yes' ? members.filter(x => !voted.has(x.id)).map(x => ({ member_id: x.id, vote: 'yes' })) : m.votes.map(v => ({ member_id: v.member_id, vote: '' }));
      for (const v of list) await api('POST', `/api/admin/motions/${id}/action`, { action: 'vote', ...v }).catch(err => toast(err.message, 'error'));
      return refresh();
    }
    if (b.dataset.save) {
      const ed = $('#ed' + b.dataset.save); const body = {};
      $$('[data-e]', ed).forEach(x => body[x.dataset.e] = x.value);
      return act(+b.dataset.save, 'edit', body);
    }
    if (b.dataset.cancel) { $('#ed' + b.dataset.cancel).hidden = true; }
  });
  $('#stack').addEventListener('input', (e) => {
    if (!e.target.classList.contains('tin')) return;
    const id = +e.target.dataset.id; clearTimeout(tallyTimers[id]); tallyTimers[id] = setTimeout(() => flushTally(id), 400);
  });
  async function flushTally(id) {
    clearTimeout(tallyTimers[id]);
    const ins = $$(`.tin[data-id="${id}"]`); if (!ins.length || ins[0].disabled) return;
    const body = { action: 'tally' }; ins.forEach(i => body[i.dataset.k] = +i.value || 0);
    await api('POST', `/api/admin/motions/${id}/action`, body).catch(e => toast(e.message, 'error'));
    if (!$('#stack').contains(document.activeElement)) await refresh();
  }
  $('#stack').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.classList.contains('sec')) act(+e.target.dataset.id, 'second', { seconder: e.target.value }); });

  await refresh();
  typeChanged();
})();
