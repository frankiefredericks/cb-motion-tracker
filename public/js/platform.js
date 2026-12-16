(async function () {
  const load = async () => {
    try {
      const rows = await api('GET', '/api/platform/boards');
      $('#rows').innerHTML = rows.map(b => `<tr><td>${esc(b.name)}</td><td><a href="/b/${esc(b.slug)}">/b/${esc(b.slug)}</a></td><td>${esc(b.admins || '')}</td><td>${esc(b.created_at)}</td><td><button class="btn-sm ${b.verified ? 'btn-ghost' : 'btn-ok'}" data-id="${b.id}" data-v="${b.verified ? 0 : 1}">${b.verified ? 'Unverify' : 'Verify'}</button></td></tr>`).join('');
    } catch (e) { $('#rows').innerHTML = `<tr><td colspan="5" class="error">${esc(e.message)}</td></tr>`; }
  };
  $('#rows').addEventListener('click', async (e) => { const b = e.target.closest('button'); if (!b) return; await api('POST', `/api/platform/boards/${b.dataset.id}/verify`, { verified: b.dataset.v === '1' }); load(); });
  load();
})();
