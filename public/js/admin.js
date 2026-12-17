(async function () {
  const me = await api('GET', '/api/auth/me').then(r => r.user).catch(() => null);
  if (!me) return (location.href = '/login');
  $('#bn').textContent = me.board_name; $('#who').textContent = `${me.name} (${me.role})`;
  $('#publicLink').href = `/b/${me.board_slug}`; $('#platformLink').hidden = !me.platform_admin;
  $('#logout').onclick = async () => { await api('POST', '/api/auth/logout'); location.href = '/'; };
  if (me.role !== 'admin') $$('[data-tab=team],[data-tab=settings]').forEach(b => b.hidden = true);

  const show = (tab) => { $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab)); $$('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== tab); loaders[tab] && loaders[tab](); history.replaceState(null, '', '#' + tab); };
  $('#tabs').addEventListener('click', e => e.target.dataset.tab && show(e.target.dataset.tab));
  const form = (sel, fn) => $(sel).addEventListener('submit', async e => { e.preventDefault(); try { await fn(Object.fromEntries(new FormData(e.target)), e.target); } catch (err) { toast(err.message, 'error'); } });
  const pill = (s) => s === 'live' ? '<span class="pill live">● Live</span>' : s === 'adjourned' ? '<span class="pill">Adjourned</span>' : '<span class="pill">Scheduled</span>';

  const loaders = {
    async meetings() {
      const rows = await api('GET', '/api/admin/meetings');
      $('#meetingRows').innerHTML = rows.length ? rows.map(m => `<tr><td>${esc(fmtDate(m.meeting_date))}</td><td><b>${esc(m.title)}</b><div class="hint">${esc(m.location || '')}</div></td><td>${pill(m.status)}</td><td>${m.motion_count}</td>
        <td class="row"><a class="btn btn-sm" href="/admin/meetings/${m.id}">Run meeting</a><a class="btn btn-sm btn-ghost" target="_blank" href="/b/${me.board_slug}/meetings/${m.id}/display">Display ↗</a>${me.role === 'admin' ? `<button class="btn-sm btn-ghost" data-del="${m.id}">Delete</button>` : ''}</td></tr>`).join('') : '<tr><td colspan="5" class="empty">No meetings yet. Create one above.</td></tr>';
    },
    async members() {
      const rows = await api('GET', '/api/admin/members');
      $('#memberRows').innerHTML = rows.length ? rows.map(m => `<tr data-id="${m.id}"><td><input data-f="name" value="${esc(m.name)}"></td><td><input data-f="title" value="${esc(m.title || '')}"></td><td><input data-f="email" type="email" value="${esc(m.email || '')}"></td><td><input type="checkbox" data-f="active" ${m.active ? 'checked' : ''} style="width:auto"></td><td class="row"><button class="btn-sm" data-save>Save</button><button class="btn-sm btn-ghost" data-rm>Remove</button></td></tr>`).join('') : '<tr><td colspan="5" class="empty">No members yet.</td></tr>';
    },
    async team() {
      const rows = await api('GET', '/api/admin/users');
      $('#userRows').innerHTML = rows.map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td class="row">${u.id !== me.id ? `<button class="btn-sm btn-ghost" data-resetuser="${u.id}" data-name="${esc(u.name)}">Reset password</button><button class="btn-sm btn-ghost" data-rmuser="${u.id}">Remove</button>` : '<span class="muted">you</span>'}</td></tr>`).join('');
    },
    async settings() {
      const { board, quorum_custom, zoom_configured, zoom_webhook_url, mail_configured } = await api('GET', '/api/admin/board'); const f = $('#settings');
      mailConfigured = mail_configured;
      $('#zoomUrl').value = zoom_webhook_url; $('#zoomState').textContent = zoom_configured ? '— a token is saved' : '— not set up';
      f.charter_majority.checked = board.charter_majority; f.remote_counts_quorum.checked = board.remote_counts_quorum; f.zoom_secret.value = '';
      $('#voteBasis').innerHTML = Object.entries(RULES.VOTE_BASIS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
      ['name', 'borough', 'district', 'total_members', 'vote_basis'].forEach(k => f[k].value = board[k] || ''); f.quorum.value = quorum_custom || '';
    },
  };

  form('#newMeeting', async (b) => { const { id } = await api('POST', '/api/admin/meetings', b); location.href = `/admin/meetings/${id}`; });
  $('#meetingRows').addEventListener('click', async e => { const id = e.target.dataset.del; if (id && confirm('Delete this meeting and all of its motions? This cannot be undone.')) { await api('DELETE', `/api/admin/meetings/${id}`); loaders.meetings(); } });
  form('#addMembers', async (b, f) => { await api('POST', '/api/admin/members', b); f.reset(); toast('Members added'); loaders.members(); });
  $('#memberRows').addEventListener('click', async e => {
    const tr = e.target.closest('tr'); if (!tr) return; const id = tr.dataset.id;
    try {
      if (e.target.matches('[data-save]')) { await api('PUT', `/api/admin/members/${id}`, { name: $('[data-f=name]', tr).value, title: $('[data-f=title]', tr).value, email: $('[data-f=email]', tr).value, active: $('[data-f=active]', tr).checked }); toast('Saved'); }
      if (e.target.matches('[data-rm]') && confirm('Remove this member? Their past roll-call votes will show as “—”. Consider marking them inactive instead.')) { await api('DELETE', `/api/admin/members/${id}`); loaders.members(); }
    } catch (err) { toast(err.message, 'error'); }
  });
  form('#addUser', async (b, f) => { await api('POST', '/api/admin/users', b); f.reset(); toast('Login added'); loaders.team(); });
  $('#userRows').addEventListener('click', async e => { const id = e.target.dataset.rmuser; if (id && confirm('Remove this login?')) { await api('DELETE', `/api/admin/users/${id}`); loaders.team(); } });
  form('#settings', async (b, f) => { b.charter_majority = f.charter_majority.checked; b.remote_counts_quorum = f.remote_counts_quorum.checked; await api('PUT', '/api/admin/board', b); toast('Settings saved'); loaders.settings(); });
  let mailConfigured = false;
  $('#userRows').addEventListener('click', async e => {
    const id = e.target.dataset.resetuser; if (!id) return;
    if (mailConfigured === false) { try { mailConfigured = (await api('GET', '/api/admin/board')).mail_configured; } catch {} }
    const byEmail = mailConfigured && confirm(`Email ${e.target.dataset.name} a link to set a new password?\n\nOK = send by email. Cancel = just show me the link to share privately.`);
    try {
      const r = await api('POST', `/api/admin/users/${id}/reset-link`, { email: byEmail });
      if (r.emailed) toast('Reset link emailed');
      else prompt(`Share this link privately with ${e.target.dataset.name}. It works once and expires in ${r.expires_hours} hours:`, r.link);
    } catch (err) { toast(err.message, 'error'); }
  });
  form('#pw', async (b, f) => { await api('POST', '/api/auth/password', b); f.reset(); toast('Password changed'); });

  show((location.hash || '#meetings').slice(1));
})();
