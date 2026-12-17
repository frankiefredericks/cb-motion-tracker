// Public pages: landing, signup, login, board page, meeting record.
(async function () {
  const page = document.body.dataset.page;
  const me = await api('GET', '/api/auth/me').then(r => r.user).catch(() => null);
  $('#nav').innerHTML = me ? `<a href="/admin">${esc(me.board_name)} — Dashboard</a>` : `<a href="/login">Sign in</a>`;
  const pill = (s) => s === 'live' ? '<span class="pill live">● Live</span>' : s === 'adjourned' ? '<span class="pill">Adjourned</span>' : '<span class="pill">Scheduled</span>';

  async function authForm(url, dest) {
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#err').textContent = '';
      const body = Object.fromEntries(new FormData(e.target));
      try { await api('POST', url, body); location.href = dest; } catch (err) { $('#err').textContent = err.message; }
    });
  }

  if (page === 'index') {
    const load = async () => {
      const list = await api('GET', '/api/public/boards?q=' + encodeURIComponent($('#q').value));
      $('#boards').innerHTML = list.length ? list.map(b => `<tr><td><a href="/b/${esc(b.slug)}"><b>${esc(b.name)}</b></a> ${b.verified ? '<span class="pill verified">Verified</span>' : '<span class="pill unverified">Unverified</span>'}</td><td>${esc(b.borough || '')}</td><td>${b.live ? `<a class="btn btn-sm" href="/b/${esc(b.slug)}/live">● Watch live</a>` : ''}</td></tr>`).join('') : '<tr><td colspan="3" class="empty">No boards found.</td></tr>';
    };
    let t; $('#q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 200); }); load();
  }
  if (page === 'signup') {
    $('#host').textContent = location.host + '/b/';
    const f = $('#f'); let touched = false;
    f.slug.addEventListener('input', () => (touched = true));
    f.boardName.addEventListener('input', () => {
      if (touched) return;
      const m = f.boardName.value.match(/(bronx|brooklyn|manhattan|queens|staten island).*?(\d+)/i);
      f.slug.value = m ? `${m[1].toLowerCase().replace(' ', '')}-cb${m[2]}` : f.boardName.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    });
    authForm('/api/auth/signup', '/admin');
  }
  if (page === 'login') authForm('/api/auth/login', '/admin');
  if (page === 'forgot') {
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#err').textContent = '';
      try { const r = await api('POST', '/api/auth/forgot', Object.fromEntries(new FormData(e.target))); e.target.hidden = true; $('#done').hidden = false; $('#done').textContent = r.message; }
      catch (err) { $('#err').textContent = err.message; }
    });
  }
  if (page === 'reset') {
    const token = new URLSearchParams(location.search).get('token') || '';
    history.replaceState(null, '', '/reset'); // keep the token out of the address bar / history
    try { const r = await api('GET', '/api/auth/reset/' + encodeURIComponent(token)); $('#who').textContent = 'For ' + r.email; }
    catch (err) { $('#f').hidden = true; $('#who').innerHTML = esc(err.message) + ' <a href="/forgot">Request a new link</a>.'; }
    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault(); $('#err').textContent = '';
      const b = Object.fromEntries(new FormData(e.target));
      if (b.password !== b.confirm) return ($('#err').textContent = 'Passwords do not match.');
      try { await api('POST', '/api/auth/reset', { token, password: b.password }); location.href = '/admin'; } catch (err) { $('#err').textContent = err.message; }
    });
  }

  if (page === 'board') {
    const slug = location.pathname.split('/')[2];
    try {
      const { board, meetings } = await api('GET', `/api/public/boards/${slug}`);
      document.title = board.name; $('#bname').textContent = board.name;
      $('#bmeta').innerHTML = `${esc(board.borough || '')}${board.district ? ' · District ' + esc(board.district) : ''} · ${board.verified ? '<span class="pill verified">Verified</span>' : '<span class="pill unverified">Unverified account</span>'}`;
      $('#liveLink').href = `/b/${slug}/live`;
      $('#meetings').innerHTML = meetings.length ? meetings.map(m => `<tr><td>${esc(fmtDate(m.meeting_date))}</td><td><a href="/b/${slug}/meetings/${m.id}">${esc(m.title)}</a>${m.zoom_join_url && m.status !== 'adjourned' ? ` · <a href="${esc(m.zoom_join_url)}" target="_blank" rel="noopener">Join on Zoom ↗</a>` : ''}</td><td>${pill(m.status)}</td><td><a href="/b/${slug}/meetings/${m.id}/display">Display</a></td></tr>`).join('') : '<tr><td colspan="4" class="empty">No meetings yet.</td></tr>';
    } catch (e) { $('#bname').textContent = e.message; }
  }

  if (page === 'record') {
    const [, , slug, , id] = location.pathname.split('/');
    $('#dispLink').href = `/b/${slug}/meetings/${id}/display`;
    $('#printBtn').onclick = () => window.print();
    subscribe(+id, (s) => {
      const byId = Object.fromEntries(s.motions.map(m => [m.id, m]));
      const names = Object.fromEntries(s.members.map(m => [m.id, m.name]));
      document.title = s.meeting.title;
      $('#rboard').innerHTML = `<a href="/b/${esc(s.board.slug)}">${esc(s.board.name)}</a>`;
      $('#rtitle').textContent = s.meeting.title;
      if (s.meeting.zoom_join_url && s.meeting.status !== 'adjourned' && !$('#zoomJoin')) $('#dispLink').insertAdjacentHTML('afterend', `<a class="btn btn-ghost" id="zoomJoin" target="_blank" rel="noopener" href="${esc(s.meeting.zoom_join_url)}">Join on Zoom ↗</a>`);
      $('#rmeta').innerHTML = [fmtDate(s.meeting.meeting_date), s.meeting.location, s.meeting.started_at && 'Called to order ' + fmtTime(s.meeting.started_at), s.meeting.ended_at && 'Adjourned ' + fmtTime(s.meeting.ended_at)].filter(Boolean).map(esc).join(' · ') + ' ' + pill(s.meeting.status);
      const depth = (m) => { let d = 0, c = m; while (c && c.parent_id && byId[c.parent_id]) { d++; c = byId[c.parent_id]; } return Math.min(d, 3); };
      const order = s.motions.slice().sort((a, b) => a.id - b.id);
      $('#rmotions').innerHTML = order.length ? order.map(m => {
        const roll = m.votes.length ? ['yes', 'no', 'abstain', 'recuse'].map(v => { const n = m.votes.filter(x => x.vote === v).map(x => names[x.member_id] || '—'); return n.length ? `<div><b>${{ yes: 'In favor', no: 'Opposed', abstain: 'Abstained', recuse: 'Recused' }[v]}:</b> ${n.map(esc).join(', ')}</div>` : ''; }).join('') : '';
        return `<div class="mcard indent${depth(m)}"><div class="head"><span class="kind">${esc(motionName(m, byId))}</span><span class="pill ${statusClass(m.status)}">${esc(statusLabel(m.status))}</span></div>
          ${m.agenda_item ? `<div class="meta">${esc(m.agenda_item)}</div>` : ''}
          ${m.type === 'amend' && m.instruction ? `<div><i>${esc(m.instruction)}</i></div>` : ''}
          <div class="motion-text">${motionTextHtml(m, byId)}</div>
          <div class="meta">${[m.maker && 'Moved: ' + m.maker, m.seconder && 'Seconded: ' + m.seconder, tallyText(m), m.result_note].filter(Boolean).map(esc).join(' · ')}</div>
          ${roll ? `<details class="meta"><summary>Roll call</summary>${roll}</details>` : ''}</div>`;
      }).join('') : '<div class="empty">No motions yet.</div>';
      const pres = s.members.filter(m => m.present).map(m => m.name);
      const remote = s.members.filter(m => m.present && m.mode === 'remote').map(m => m.name);
      $('#ratt').innerHTML = s.members.length ? `<b>${pres.length}</b> of ${s.board.total_members} members present (quorum ${s.board.quorum})${remote.length ? `, ${remote.length} attending remotely` : ''}.<br>${s.members.filter(m => m.present).map(m => esc(m.name) + (m.mode === 'remote' ? ' (remote)' : '')).join(', ')}` : 'Attendance not recorded.';
    });
  }
})();
