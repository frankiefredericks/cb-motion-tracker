// Control panel for the person running the screen.
(function () {
  let dirty = false;
  const S = () => STORE.get();

  // ---------- top bar
  let displayWin = null;
  $('#openDisplay').onclick = () => { displayWin = window.open('display.html', 'cbm-display', 'width=1280,height=720'); if (!displayWin) toast('Your browser blocked the window. Allow pop-ups for this site.', 'error'); };
  $('#undoBtn').onclick = () => { const l = STORE.undo(); toast(l ? 'Undone: ' + l : 'Nothing to undo'); };
  $('#printBtn').onclick = () => { renderPrint(); window.print(); };
  $('#newBtn').onclick = () => {
    if (S().motions.length && !confirm('Start a new meeting? This clears the current motions from this browser.\n\nTip: Cancel and use “Print record” first to keep a copy (you can print to PDF).')) return;
    STORE.newMeeting({ title: 'Board Meeting', date: new Date().toISOString().slice(0, 10) }); toast('New meeting started');
  };
  // Is the projector window open in this same browser?
  STORE.heartbeat('cbm.ping.panel');
  const screenState = () => { const on = STORE.isAlive('cbm.ping.screen'); const el = $('#screenState'); el.textContent = on ? '● Screen connected' : '○ Screen not open'; el.className = 'screen-state ' + (on ? 'on' : 'off'); };
  screenState(); setInterval(screenState, 2000);
  if (!localStorage.getItem('cbm.howto')) $('#howto').hidden = false;
  $('#hideHow').onclick = () => { localStorage.setItem('cbm.howto', '1'); $('#howto').hidden = true; };

  // ---------- on-screen text
  $('#setAgenda').onclick = () => {
    const agendaCommittee = $('#agendaCommittee').value, agendaItem = $('#agenda').value.trim();
    const agenda = [agendaCommittee, agendaItem].filter(Boolean).join(' — ');
    STORE.setMeeting({ agenda, agendaCommittee, agendaItem }); toast(agenda ? 'Shown on screen' : 'Agenda item cleared');
  };
  $('#agendaCommittee').addEventListener('change', () => $('#setAgenda').click());
  $('#agenda').addEventListener('keydown', e => e.key === 'Enter' && $('#setAgenda').click());
  $('#setBanner').onclick = () => STORE.setMeeting({ banner: $('#banner').value.trim() });
  $('#banner').addEventListener('keydown', e => e.key === 'Enter' && $('#setBanner').click());
  $('#clearBanner').onclick = () => { $('#banner').value = ''; STORE.setMeeting({ banner: '' }); };
  $$('[data-banner]').forEach(b => b.onclick = () => { $('#banner').value = b.dataset.banner; STORE.setMeeting({ banner: b.dataset.banner }); });
  // Community board picker (all 59 boards, grouped by borough)
  $('#boardSel').innerHTML = '<option value="">Choose your community board…</option>' + BOARDS.BOROUGHS.map(bo =>
    `<optgroup label="${esc(bo)}">${BOARDS.list.filter(b => b.borough === bo).map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</optgroup>`).join('');
  const saveMeeting = () => { const b = Object.fromEntries(new FormData($('#meetForm'))); const bd = BOARDS.byId(b.boardId); STORE.setMeeting({ ...b, board: bd ? bd.name : '' }); };
  $('#meetForm').addEventListener('submit', e => { e.preventDefault(); saveMeeting(); toast('Saved'); });
  $('#boardSel').addEventListener('change', () => { saveMeeting(); toast('Board set'); });
  // Roster editor for the drop-downs
  $('#saveRoster').onclick = () => {
    if (!S().boardId) return toast('Choose your community board first', 'error');
    const lines = (id) => $(id).value.split('\n').map(x => x.trim()).filter(Boolean);
    STORE.saveRoster(S().boardId, lines('#rosterMembers'), lines('#rosterCommittees')); toast('Lists saved');
  };
  $('#resetRoster').onclick = () => { if (confirm('Discard your edits and go back to the published list?')) STORE.resetRoster(S().boardId); };
  function renderRoster() {
    const r = STORE.roster();
    $('#memberList').innerHTML = r.members.map(n => `<option value="${esc(n)}">`).join('');
    const cur = $('#agendaCommittee').value;
    $('#agendaCommittee').innerHTML = '<option value="">Committee / section (optional)…</option>' +
      ['Public Session', 'Chair’s Report', 'District Manager’s Report', 'Old Business', 'New Business'].concat(r.committees.map(c => /committee/i.test(c) ? c : c + ' Committee')).map(c => `<option>${esc(c)}</option>`).join('');
    $('#agendaCommittee').value = document.activeElement === $('#agendaCommittee') ? cur : (S().agendaCommittee || '');
    if (!$('#rosterBox').contains(document.activeElement)) { $('#rosterMembers').value = r.members.join('\n'); $('#rosterCommittees').value = r.committees.join('\n'); }
    $('#rosterSource').innerHTML = !S().boardId ? 'Choose your community board above first.'
      : r.origin === 'local' ? 'Using the lists saved on this laptop.'
      : r.origin === 'published' ? `Published list${r.as_of ? ' as of ' + esc(r.as_of) : ''}${r.source ? ` — <a href="${esc(r.source)}" target="_blank" rel="noopener">source</a>` : ''}. Check it’s current.`
      : 'No published member list for this board yet. Paste the names from your board’s website' + (r.typicalCommittees ? '; committees shown are typical ones — edit to match.' : '.');
  }

  // ---------- new motion form
  const f = $('#mf');
  const groups = {};
  Object.entries(RULES.TYPES).forEach(([k, t]) => (groups[t.cls] = groups[t.cls] || []).push([k, t]));
  f.type.innerHTML = Object.entries(groups).map(([cls, items]) => `<optgroup label="${esc(RULES.CLASS_LABELS[cls])}">${items.map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</optgroup>`).join('');
  const PLACEHOLDER = {
    main: 'Resolved, that the board…', commit: 'Refer to the ___ Committee', postpone_definitely: 'Postpone to the ___ meeting',
    limit_debate: 'Limit debate to ___ minutes', recess: 'Recess for ___ minutes', suspend_rules: 'Suspend the rules to…', appeal: 'Appeal the ruling that…', rescind: 'Rescind the motion that…',
  };
  const NO_TEXT = ['previous_question', 'lay_on_table', 'postpone_indefinitely', 'adjourn', 'take_from_table', 'reconsider'];
  function typeChanged() {
    const type = f.type.value, def = RULES.TYPES[type];
    $('#typeHelp').textContent = `${def.help} ${def.second ? 'Needs a second.' : ''}`;
    $('#parentWrap').hidden = !(def.needsParent || type === 'amend');
    $('#targetWrap').hidden = !def.needsTarget;
    $('#amendWrap').hidden = type !== 'amend';
    $('#textWrap').hidden = type === 'amend' || NO_TEXT.includes(type);
    $('#textLabel').textContent = type === 'main' ? 'Text of the motion' : 'Details';
    $('#mtext').placeholder = PLACEHOLDER[type] || '';
    $('#mferr').textContent = '';
    fillSelects(); amendChanged();
  }
  function fillSelects() {
    const type = f.type.value, p = STORE.pending();
    const opts = type === 'amend' ? p.filter(m => RULES.TYPES[m.type].amendable && !(m.type === 'amend' && STORE.byId(m.parent_id) && STORE.byId(m.parent_id).type === 'amend')) : p;
    const prev = f.parent_id.value;
    f.parent_id.innerHTML = opts.slice().reverse().map(m => `<option value="${m.id}">#${m.seq} ${esc(STORE.name(m))}: ${esc(STORE.content(m).slice(0, 70))}</option>`).join('') || '<option value="">— no pending motion —</option>';
    if (opts.some(m => String(m.id) === prev)) f.parent_id.value = prev;
    const prevT = f.target_id.value;
    const done = S().motions.filter(m => !RULES.isPending(m.status) && ['main', 'amend'].includes(m.type));
    f.target_id.innerHTML = '<option value="">Choose…</option>' + done.map(m => `<option value="${m.id}">#${m.seq} [${esc(statusLabel(m.status))}] ${esc(STORE.content(m).slice(0, 70))}</option>`).join('');
    f.target_id.value = prevT;
  }
  let manual = false;
  function amendChanged() {
    if (f.type.value !== 'amend') return;
    const a = $('#aAction').value;
    $('#aStrikeW').hidden = !['strike', 'strike_insert'].includes(a);
    $('#aInsertW').hidden = !['insert', 'strike_insert', 'substitute'].includes(a);
    $('#aPosW').hidden = a !== 'insert';
    $('#aAnchor').hidden = !['after', 'before'].includes($('#aPos').value);
    const parent = STORE.byId(f.parent_id.value), base = parent ? STORE.content(parent) : '';
    if (a === 'manual') { if (!manual) { $('#aResult').value = base; manual = true; } }
    else {
      manual = false;
      const r = RULES.applyAmendment(base, { action: a, insert: $('#aInsert').value, strike: $('#aStrike').value, position: $('#aPos').value, anchor: $('#aAnchor').value });
      $('#aResult').value = r == null ? '' : r;
      $('#mferr').textContent = r == null && ($('#aStrike').value || $('#aAnchor').value) ? 'Those words aren’t in the motion. Copy them exactly.' : '';
    }
    preview();
  }
  function preview() {
    const parent = STORE.byId(f.parent_id.value), base = parent ? STORE.content(parent) : '';
    $('#aPreview').innerHTML = RULES.diffWords(base, $('#aResult').value).map(d => d.t === 'same' ? esc(d.s) : `<${d.t}>${esc(d.s)}</${d.t}>`).join('') || '<span class="muted">Preview</span>';
  }
  f.type.addEventListener('change', typeChanged);
  f.parent_id.addEventListener('change', amendChanged);
  ['#aAction', '#aStrike', '#aInsert', '#aPos', '#aAnchor'].forEach(s => $(s).addEventListener('input', amendChanged));
  $('#aResult').addEventListener('input', preview);
  f.addEventListener('submit', (e) => {
    e.preventDefault(); $('#mferr').textContent = '';
    const b = Object.fromEntries(new FormData(f)); b.friendly = $('#friendly').checked;
    if (b.type === 'amend') {
      const a = $('#aAction').value;
      b.instruction = a === 'manual' ? 'Amend the wording as shown' : RULES.describeAmendment({ action: a, insert: $('#aInsert').value, strike: $('#aStrike').value, position: $('#aPos').value, anchor: $('#aAnchor').value });
    }
    if (b.type === 'main' && !String(b.text).trim()) return ($('#mferr').textContent = 'Enter the text of the motion.');
    const go = (force) => {
      try { STORE.addMotion({ ...b, force }); f.reset(); manual = false; typeChanged(); toast('On the floor'); }
      catch (err) {
        if (err.canOverride && !force && confirm(err.message + '\n\nThe chair can allow it anyway. Continue?')) return go(true);
        if (!err.canOverride) $('#mferr').textContent = err.message;
      }
    };
    go(false);
  });
  typeChanged();

  // ---------- render
  function render() {
    const s = S();
    $('#hdr').textContent = [s.board, s.title].filter(Boolean).join(' — ');
    $('#undoBtn').title = STORE.undoLabel() ? 'Undo: ' + STORE.undoLabel() : 'Nothing to undo';
    if (document.activeElement !== $('#agenda')) $('#agenda').value = s.agendaItem != null ? s.agendaItem : (s.agenda || '');
    if (document.activeElement !== $('#banner')) $('#banner').value = s.banner || '';
    const mf = $('#meetForm'); if (!mf.contains(document.activeElement)) ['boardId', 'title', 'date'].forEach(k => mf[k].value = s[k] || '');
    renderRoster();
    $('#log').innerHTML = s.events.map(e => `<div><span class="muted">${esc(fmtTime(e.ts))}</span> ${esc(e.message)}</div>`).join('') || '<div class="muted">Nothing yet.</div>';
    fillSelects();
    const ae = document.activeElement;
    if (ae && $('#stack').contains(ae) && ['INPUT', 'TEXTAREA'].includes(ae.tagName)) { dirty = true; return; }
    renderStack();
  }
  $('#stack').addEventListener('focusout', () => setTimeout(() => { if (dirty && !$('#stack').contains(document.activeElement)) { dirty = false; renderStack(); } }, 50));

  const meta = (m) => [m.maker && 'Moved: ' + m.maker, m.seconder && 'Seconded: ' + m.seconder, m.note].filter(Boolean).map(esc).join(' · ');
  function renderStack() {
    const p = STORE.pending(), top = p[p.length - 1];
    $('#stack').innerHTML = p.length ? p.slice().reverse().map(m => card(m, m === top)).join('') : '<div class="card empty">No motion on the floor. Use <b>New motion</b> to put one up.</div>';
    const d = S().motions.filter(m => !RULES.isPending(m.status)).sort((a, b) => b.seq - a.seq);
    $('#done').innerHTML = d.length ? d.map(m => `<div class="mcard"><div class="head"><span class="kind">#${m.seq} ${esc(STORE.name(m))}</span><span class="pill ${statusClass(m.status)}">${esc(statusLabel(m.status))}</span></div>
      ${m.type === 'amend' && m.instruction ? `<div><i>${esc(m.instruction)}</i></div>` : ''}<div class="motion-text">${motionTextHtml(m)}</div><div class="meta">${meta(m)}</div></div>`).join('') : '<div class="muted">Nothing yet.</div>';
  }
  function card(m, isTop) {
    const btn = (a, label, cls = 'btn-ghost') => `<button class="btn-sm ${cls}" data-act="${a}" data-id="${m.id}">${label}</button>`;
    let actions;
    if (!isTop) actions = `<span class="hint">Waiting until the motion above is decided. </span>${btn('edit', 'Edit wording')}${btn('withdraw', 'Withdraw')}`;
    else if (m.status === 'pending_second') actions = `<input class="sec" data-id="${m.id}" placeholder="Seconder (optional)" style="max-width:190px">${btn('second', 'Seconded', 'btn-ok')}${btn('no_second', 'No second')}${btn('edit', 'Edit wording')}${btn('withdraw', 'Withdraw')}${btn('out_of_order', 'Out of order')}`;
    else if (m.status === 'friendly_pending') actions = `${btn('accept_friendly', 'No objection — adopt it', 'btn-ok')}${btn('object_friendly', 'Objection — treat as regular amendment', 'btn-wait')}${btn('edit', 'Edit wording')}${btn('withdraw', 'Withdraw')}`;
    else if (m.status === 'debate') actions = `${btn('call_vote', 'Vote now', 'btn-vote')}${btn('adopted', 'Adopted', 'btn-ok')}${btn('failed', 'Failed', 'btn-bad')}${btn('consent', 'No objection — adopt')}${btn('edit', 'Edit wording')}${btn('withdraw', 'Withdraw')}${btn('out_of_order', 'Out of order')}`;
    else actions = `${btn('adopted', 'Adopted', 'btn-ok')}${btn('failed', 'Failed', 'btn-bad')}${btn('back_to_debate', 'Back to discussion')}`;
    const target = STORE.byId(m.target_id);
    return `<div class="mcard indent${depthOf(m)} ${isTop ? 'top' : ''}">
      <div class="head"><span class="kind">#${m.seq} ${esc(STORE.name(m))}${isTop ? ' <span class="pill wait">On screen now</span>' : ''}</span><span class="pill ${statusClass(m.status)}">${esc(statusLabel(m.status))}</span></div>
      ${m.type === 'amend' && m.instruction ? `<div><i>${esc(m.instruction)}</i></div>` : ''}
      ${target ? `<div class="meta">Regarding #${target.seq}: ${esc(STORE.content(target).slice(0, 120))}</div>` : ''}
      <div class="motion-text">${motionTextHtml(m)}</div>
      <div class="meta">${meta(m)}</div>
      <div id="ed${m.id}" hidden></div>
      <div class="actions">${actions}</div></div>`;
  }
  function editor(m) {
    const el = $('#ed' + m.id); el.hidden = false; const isAm = m.type === 'amend';
    el.innerHTML = `<div class="preview"><label>${isAm ? 'Motion would read' : 'Text'}</label><textarea data-e="${isAm ? 'proposed_text' : 'text'}" rows="5">${esc(STORE.content(m))}</textarea>
      ${isAm ? `<label>Description</label><input data-e="instruction" value="${esc(m.instruction || '')}">` : ''}
      <div class="grid2"><div><label>Moved by</label><input data-e="maker" value="${esc(m.maker || '')}"></div><div><label>Seconded by</label><input data-e="seconder" value="${esc(m.seconder || '')}"></div></div>
      <div class="row" style="margin-top:.5rem"><button class="btn-sm btn-ok" data-save="${m.id}">Save</button><button class="btn-sm btn-ghost" data-cancel="${m.id}">Cancel</button></div></div>`;
    $('textarea', el).focus();
  }
  $('#stack').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.save) { const body = {}; $$('[data-e]', $('#ed' + b.dataset.save)).forEach(x => body[x.dataset.e] = x.value); $('#ed' + b.dataset.save).hidden = true; return STORE.act(+b.dataset.save, 'edit', body); }
    if (b.dataset.cancel) { $('#ed' + b.dataset.cancel).hidden = true; dirty = false; return renderStack(); }
    const id = +b.dataset.id, a = b.dataset.act; if (!a) return;
    if (a === 'edit') return editor(STORE.byId(id));
    if (a === 'second') return STORE.act(id, 'second', { seconder: ($(`.sec[data-id="${id}"]`) || {}).value || '' });
    if (a === 'out_of_order') { const note = prompt('Reason (optional):', ''); if (note === null) return; return STORE.act(id, a, { note }); }
    if (a === 'withdraw' && !confirm('Withdraw this motion?')) return;
    STORE.act(id, a);
  });
  $('#stack').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('sec')) STORE.act(+e.target.dataset.id, 'second', { seconder: e.target.value }); });

  // Keyboard: Ctrl/Cmd+Z undoes when not typing.
  document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) { e.preventDefault(); $('#undoBtn').click(); } });

  function renderPrint() {
    const s = S(); const all = s.motions.slice().sort((a, b) => a.seq - b.seq);
    $('#printArea').innerHTML = `<h1>${esc(s.board)}</h1><h2>${esc(s.title)} — ${esc(fmtDate(s.date))}</h2>
      <p class="muted">Running record from the motion tracker. Not the official minutes.</p>
      ${all.map(m => `<div class="mcard indent${depthOf(m)}"><div class="head"><span class="kind">#${m.seq} ${esc(STORE.name(m))}</span><span class="pill ${statusClass(m.status)}">${esc(statusLabel(m.status))}</span></div>
        ${m.agenda_item ? `<div class="meta">${esc(m.agenda_item)}</div>` : ''}${m.type === 'amend' && m.instruction ? `<div><i>${esc(m.instruction)}</i></div>` : ''}
        <div class="motion-text">${motionTextHtml(m)}</div><div class="meta">${meta(m)}${m.disposed_at ? ' · ' + esc(fmtTime(m.disposed_at)) : ''}</div></div>`).join('') || '<p>No motions.</p>'}`;
  }
  STORE.subscribe(render);
})();
