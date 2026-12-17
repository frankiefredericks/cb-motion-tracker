// Projector window. Read-only; redraws whenever the control panel changes the meeting.
(function () {
  const RESULT_SECONDS = 10;
  let scale = +localStorage.getItem('cbm.scale') || 1, timer = null;
  if (localStorage.getItem('cbm.theme') === 'light') document.body.classList.add('light');
  $('#bigger').onclick = () => { scale = Math.min(scale + 0.1, 1.8); localStorage.setItem('cbm.scale', scale); render(); };
  $('#smaller').onclick = () => { scale = Math.max(scale - 0.1, 0.6); localStorage.setItem('cbm.scale', scale); render(); };
  $('#theme').onclick = () => { document.body.classList.toggle('light'); localStorage.setItem('cbm.theme', document.body.classList.contains('light') ? 'light' : 'dark'); };
  $('#fs').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  const tick = () => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  tick(); setInterval(tick, 1000);
  STORE.subscribe(render);
  // Warn on screen if no control panel is running in this browser.
  STORE.heartbeat('cbm.ping.screen');
  const linkState = () => { $('#nolink').hidden = STORE.isAlive('cbm.ping.panel'); };
  linkState(); setInterval(linkState, 2000);
  window.addEventListener('resize', fit);

  const WORD = { adopted: 'Adopted', adopted_consent: 'Adopted', failed: 'Failed', withdrawn: 'Withdrawn', no_second: 'No Second', out_of_order: 'Out of Order', tabled: 'Tabled', postponed: 'Postponed', referred: 'Referred', killed: 'Postponed Indefinitely' };

  function render() {
    const S = STORE.get();
    document.title = (S.board || 'Board') + ' — Motion Display';
    $('#boardName').textContent = S.board || 'Community Board';
    $('#meetingTitle').textContent = [S.title, fmtDate(S.date)].filter(Boolean).join(' · ');
    const p = STORE.pending(), top = p[p.length - 1];
    const disposed = S.motions.filter(m => !RULES.isPending(m.status)).sort((a, b) => (b.disposed_at || '').localeCompare(a.disposed_at || '')).slice(0, 6);

    // Show a big result card for a few seconds after a motion is decided.
    const e = S.events[0], last = e && STORE.byId(e.motion_id);
    const result = last && !RULES.isPending(last.status) && last.disposed_at && (Date.now() - new Date(last.disposed_at)) / 1000 < RESULT_SECONDS ? last : null;
    // Redraw once when the pop-up should go away (not every second, which made it flash).
    clearTimeout(timer); if (result) timer = setTimeout(render, RESULT_SECONDS * 1000 - (Date.now() - new Date(result.disposed_at)) + 50);

    let q = S.banner ? `<div class="banner">${esc(S.banner)}</div>` : '';
    q += '<section class="question">';
    if (top) {
      const agenda = top.agenda_item || S.agenda;
      const parent = STORE.byId(top.parent_id);
      q += (agenda ? `<div class="agenda">${esc(agenda)}</div>` : '') +
        `<div class="eyebrow">${p.length > 1 ? 'Now discussing' : 'The question before the board'}</div>
         <div class="kind">${esc(STORE.name(top))}</div>
         ${top.type === 'amend' && top.instruction ? `<div class="instr">${esc(top.instruction)}</div>` : ''}
         ${parent && top.type !== 'amend' ? `<div class="instr">Applies to: ${esc(STORE.name(parent))}</div>` : ''}
         ${top.target_id && STORE.byId(top.target_id) ? `<div class="instr">Regarding: ${esc(STORE.content(STORE.byId(top.target_id)))}</div>` : ''}
         <div class="text" id="qtext">${motionTextHtml(top)}</div>
         <div class="foot">
           <span class="status ${statusClass(top.status)}">${esc(statusLabel(top.status))}</span>
           ${top.maker ? `<span>Moved by <b>${esc(top.maker)}</b></span>` : ''}
           ${top.seconder ? `<span>Seconded by <b>${esc(top.seconder)}</b></span>` : ''}
         </div>`;
    } else {
      q += `<div class="idle"><div class="sub">${esc(S.agenda || '')}</div><div class="big">No motion on the floor</div></div>`;
    }
    q += '</section>';
    let popup = '';
    if (result) {
      const cls = statusClass(result.status);
      popup = `<div class="popup ${cls === 'ok' || cls === 'bad' ? cls : 'muted'}" role="status">
        <span class="pword">${esc(WORD[result.status] || statusLabel(result.status))}</span>
        <span class="pwhat">${esc(STORE.name(result))}${result.status === 'adopted_consent' ? ' — no objection' : ''}</span></div>`;
    }

    const stack = p.length > 1 ? `<div class="panel stack"><h3>Where we are</h3>${p.slice().reverse().map(m => `<div class="s ${m === top ? 'top' : ''}" style="margin-left:${depthOf(m) * 0.9}vw">${m === top ? '▶ ' : ''}${esc(STORE.name(m))}<small>${esc(statusLabel(m.status))}${m === top ? ' — being discussed now' : ' — waiting'}</small></div>`).join('')}</div>` : '';
    const recent = `<div class="panel recent"><h3>Decided so far</h3>${disposed.length ? disposed.map(m => { const c = statusClass(m.status); return `<div class="r"><span class="tag ${c === 'ok' || c === 'bad' ? c : 'muted'}">${esc(WORD[m.status] || statusLabel(m.status))}</span><span class="t">${esc(STORE.name(m))}: ${esc(m.type === 'amend' ? (m.instruction || '') : m.text)}</span></div>`; }).join('') : '<div class="r"><span class="t" style="color:var(--muted)">Nothing yet</span></div>'}</div>`;
    $('#main').innerHTML = `<div style="display:flex;flex-direction:column;gap:2vh;min-height:0">${q}</div><aside>${stack}${recent}</aside>${popup}`;
    fit();
  }

  // Shrink the motion text until it fits on screen.
  function fit() {
    const el = $('#qtext'); if (!el) return;
    let fs = 2.6 * scale; el.style.setProperty('--fs', fs + 'vw');
    while (el.scrollHeight > el.clientHeight + 2 && fs > 1.1) { fs -= 0.1; el.style.setProperty('--fs', fs + 'vw'); }
  }
})();
