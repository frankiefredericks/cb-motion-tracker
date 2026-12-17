// Big-screen display. Reads only public data; updates live.
(function () {
  const parts = location.pathname.split('/'); // /b/:slug/live  or  /b/:slug/meetings/:id/display
  const slug = parts[2];
  const fixedId = parts[3] === 'meetings' ? +parts[4] : null;
  const RESULT_SECONDS = 30;
  let state = null, meetingId = null, unsub = null, resultTimer = null;
  let scale = +localStorage.getItem('cbm.scale') || 1;
  if (localStorage.getItem('cbm.theme') === 'light') document.body.classList.add('light');

  $('#bigger').onclick = () => { scale = Math.min(scale + 0.1, 1.8); localStorage.setItem('cbm.scale', scale); render(); };
  $('#smaller').onclick = () => { scale = Math.max(scale - 0.1, 0.6); localStorage.setItem('cbm.scale', scale); render(); };
  $('#theme').onclick = () => { document.body.classList.toggle('light'); localStorage.setItem('cbm.theme', document.body.classList.contains('light') ? 'light' : 'dark'); };
  $('#fs').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  const tick = () => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  tick(); setInterval(tick, 1000);

  async function connect() {
    let id = fixedId;
    if (!id) { try { id = (await api('GET', `/api/public/boards/${slug}/live`)).meeting_id; } catch (e) { return showError(e.message); } }
    if (!id) { const b = await api('GET', `/api/public/boards/${slug}`).catch(() => null); return idle(b ? b.board.name : 'Community Board', 'No meetings yet', ''); }
    if (id === meetingId) return;
    meetingId = id; if (unsub) unsub();
    unsub = subscribe(id, (s) => { state = s; $('#conn').textContent = ''; render(); });
  }
  connect();
  if (!fixedId) setInterval(connect, 30000); // follow the board to its next live meeting

  function idle(board, big, sub) {
    $('#boardName').textContent = board; document.title = board + ' — Live';
    $('#main').style.gridTemplateColumns = '1fr';
    $('#main').innerHTML = `<div class="idle"><div class="big">${esc(big)}</div><div class="sub">${esc(sub)}</div></div>`;
  }
  function showError(msg) { idle('Community Board', 'Display unavailable', msg); }

  function render() {
    if (!state) return;
    const { board, meeting, motions, events } = state;
    const byId = Object.fromEntries(motions.map(m => [m.id, m]));
    document.title = `${board.name} — Live`;
    $('#boardName').innerHTML = esc(board.name) + (board.verified ? '' : ' <span style="font-size:.5em;color:var(--muted)">(unverified account)</span>');
    $('#meetingTitle').innerHTML = (meeting.status === 'live' ? '<span class="live-dot"></span>' : '') + esc(meeting.title) + (meeting.meeting_date ? ' · ' + esc(fmtDate(meeting.meeting_date)) : '');
    const qEl = $('#quorum');
    if (state.members.length && meeting.status === 'live') { qEl.hidden = false; qEl.className = 'quorum ' + (state.quorum_met ? 'met' : 'not'); qEl.textContent = state.remote
      ? `${state.in_person} in room + ${state.remote} remote · quorum ${board.quorum}${board.remote_counts_quorum ? '' : ' in room'} ${state.quorum_met ? '✓' : '✗ not met'}`
      : `${state.present} present · quorum ${board.quorum} ${state.quorum_met ? '✓' : '✗ not met'}`; }
    else qEl.hidden = true;
    $('#footLeft').textContent = `Follow along: ${location.host}/b/${board.slug}` + (meeting.zoom_meeting_id ? `   ·   Zoom meeting ID ${meeting.zoom_meeting_id.replace(/(\d{3})(\d{3,4})(\d{4})$/, '$1 $2 $3')}` : '');
    $('#footRight').textContent = `Vote basis: ${{ cast: 'majority of votes cast', present: 'majority of members present', appointed: 'majority of appointed members' }[board.vote_basis]} · Robert's Rules of Order`;

    if (meeting.status === 'scheduled') return idle(board.name, meeting.title, meeting.meeting_date ? fmtDate(meeting.meeting_date) + ' — the meeting will begin shortly' : 'The meeting will begin shortly');
    if (meeting.status === 'adjourned' && !recentResult(events, byId)) return idle(board.name, 'Meeting Adjourned', meeting.ended_at ? 'Adjourned at ' + fmtTime(meeting.ended_at) : '');

    $('#main').style.gridTemplateColumns = '';
    const pending = motions.filter(m => RULES.isPending(m.status)).sort((a, b) => a.seq - b.seq);
    const top = pending[pending.length - 1];
    const result = recentResult(events, byId);
    const disposed = motions.filter(m => !RULES.isPending(m.status)).sort((a, b) => (b.disposed_at || '').localeCompare(a.disposed_at || '') || b.id - a.id).slice(0, 6);
    const depth = (m) => { let d = 0, c = m; while (c && c.parent_id && byId[c.parent_id]) { d++; c = byId[c.parent_id]; } return d; };

    let q = '';
    if (meeting.display_message) q += `<div class="banner">${esc(meeting.display_message)}</div>`;
    q += `<section class="question" id="question">`;
    if (top) {
      const def = RULES.TYPES[top.type];
      const agenda = top.agenda_item || meeting.agenda_item;
      q += (agenda ? `<div class="agenda">${esc(agenda)}</div>` : '') +
        `<div class="eyebrow">${pending.length > 1 ? 'Immediately pending question' : 'The question before the board'}</div>
         <div class="kind">${esc(motionName(top, byId))}</div>
         ${top.type === 'amend' && top.instruction ? `<div class="instr">${esc(top.instruction)}</div>` : ''}
         ${top.target_id && byId[top.target_id] ? `<div class="instr">Regarding: ${esc(byId[top.target_id].text)}</div>` : ''}
         <div class="text" id="qtext">${motionTextHtml(top, byId)}</div>
         <div class="foot">
           <span class="status ${statusClass(top.status)}">${esc(statusLabel(top.status))}</span>
           ${top.maker ? `<span>Moved by <b>${esc(top.maker)}</b></span>` : ''}
           ${top.seconder ? `<span>Seconded by <b>${esc(top.seconder)}</b></span>` : ''}
           <span>Requires <b>${esc(RULES.THRESHOLDS[top.threshold] || 'Majority')}</b></span>
           <span>${debatable(top, byId) ? 'Debatable' : '<b>Not debatable</b>'}</span>
         </div>`;
    } else {
      q += `<div class="idle"><div class="sub">${esc(meeting.agenda_item || '')}</div><div class="big">No motion pending</div><div class="sub">The board is not currently considering a motion.</div></div>`;
    }
    if (result) {
      const m = result, ok = ['adopted', 'adopted_consent'].includes(m.status), cls = statusClass(m.status);
      const word = { adopted: 'Adopted', adopted_consent: 'Adopted', failed: 'Failed', withdrawn: 'Withdrawn', no_second: 'No Second', out_of_order: 'Out of Order', tabled: 'Tabled', postponed: 'Postponed', referred: 'Referred', killed: 'Postponed Indefinitely' }[m.status] || statusLabel(m.status);
      q += `<div class="result ${cls === 'ok' || cls === 'bad' ? cls : 'muted'}">
        <div class="what">${esc(motionName(m, byId))}${m.type === 'main' || m.type === 'amend' ? '' : ''}</div>
        <div class="word">${esc(word)}</div>
        ${m.yes != null && m.status !== 'adopted_consent' && ['adopted', 'failed'].includes(m.status) ? `<div class="nums"><div><b>${m.yes}</b>In favor</div><div><b>${m.no}</b>Opposed</div><div><b>${m.abstain}</b>Abstain</div>${m.recuse ? `<div><b>${m.recuse}</b>Recused</div>` : ''}</div>` : ''}
        ${m.status === 'adopted_consent' ? '<div class="what">By unanimous consent</div>' : ''}
        <div class="what clamp">${esc(m.type === 'amend' ? (m.instruction || m.proposed_text) : m.text || '')}</div>
      </div>`;
      clearTimeout(resultTimer); resultTimer = setTimeout(render, 1000);
    }
    q += `</section>`;

    const stack = pending.length > 1 ? `<div class="panel stack"><h3>Pending motions</h3>${pending.slice().reverse().map(m => `<div class="s ${m === top ? 'top' : ''}" style="margin-left:${depth(m) * 0.8}vw">${esc(motionName(m, byId))}<small>${esc(statusLabel(m.status))}${m.maker ? ' · ' + esc(m.maker) : ''}</small></div>`).join('')}</div>` : '';
    const recent = `<div class="panel recent"><h3>Recent actions</h3>${disposed.length ? disposed.map(m => `<div class="r"><span class="tag ${statusClass(m.status) === 'ok' || statusClass(m.status) === 'bad' ? statusClass(m.status) : 'muted'}">${esc(statusLabel(m.status).replace(' (Unanimous Consent)', ''))}</span><span class="t">${esc(motionName(m, byId))}: ${esc(m.type === 'amend' ? (m.instruction || '') : m.text)}</span></div>`).join('') : '<div class="r"><span class="t" style="color:var(--muted)">None yet</span></div>'}</div>`;

    $('#main').innerHTML = `<div style="display:flex;flex-direction:column;gap:2vh;min-height:0">${q}</div><aside>${stack}${recent}</aside>`;
    fit();
  }

  function debatable(m, byId) {
    const d = RULES.TYPES[m.type].debatable;
    if (d === 'inherit') { const p = byId[m.parent_id]; return p ? debatable(p, byId) : true; }
    if (d === 'inherit_target') { const t = byId[m.target_id]; return t ? debatable(t, byId) : true; }
    return !!d;
  }

  // Most recent event that disposed a motion, if it is the latest event and recent.
  function recentResult(events, byId) {
    const e = events[0]; if (!e || !e.motion_id) return null;
    const m = byId[e.motion_id]; if (!m || RULES.isPending(m.status) || !m.disposed_at) return null;
    const age = (new Date(state.server_time) - new Date(m.disposed_at.replace(' ', 'T') + 'Z')) / 1000 + (Date.now() - renderedAt(state)) / 1000;
    return age < RESULT_SECONDS ? m : null;
  }
  function renderedAt(s) { if (!s._recv) s._recv = Date.now(); return s._recv; }

  // Shrink motion text until it fits the panel.
  function fit() {
    const el = $('#qtext'); if (!el) return;
    if (matchMedia('(max-aspect-ratio: 1/1)').matches) { el.style.removeProperty('--fs'); return; }
    let fs = 2.6 * scale; el.style.setProperty('--fs', fs + 'vw');
    while (el.scrollHeight > el.clientHeight + 2 && fs > 1.1) { fs -= 0.1; el.style.setProperty('--fs', fs + 'vw'); }
  }
  window.addEventListener('resize', fit);
})();
