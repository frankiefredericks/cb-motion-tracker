// All 59 NYC community boards, plus roster data (members, committees) where it has been filled in.
// Rosters change often: each board can edit its own lists in the app (saved on that laptop).
(function () {
  const BOROUGHS = [['BX', 'Bronx', 12], ['BK', 'Brooklyn', 18], ['MN', 'Manhattan', 12], ['QN', 'Queens', 14], ['SI', 'Staten Island', 3]];
  const BOARDS = [];
  BOROUGHS.forEach(([code, borough, n]) => {
    for (let i = 1; i <= n; i++) BOARDS.push({ id: `${code}${String(i).padStart(2, '0')}`, borough, number: i, name: `${borough} Community Board ${i}` });
  });

  // Committees most boards have, offered until a board's own list is filled in.
  const TYPICAL_COMMITTEES = [
    'Executive Committee', 'Land Use & Zoning', 'Transportation', 'Parks & Recreation', 'Housing',
    'Health & Human Services', 'Public Safety', 'Education & Youth Services', 'Economic Development',
    'Environment & Sanitation', 'Consumer Affairs / Licensing', 'Budget', 'Cultural Affairs',
  ];

  // Sourced rosters, keyed by board id. Each: { source, as_of, members: ['Name', ...], committees: ['Name', ...] }
  const ROSTERS = window.CBM_ROSTERS || {};

  window.BOARDS = { list: BOARDS, BOROUGHS: BOROUGHS.map(b => b[1]), TYPICAL_COMMITTEES, ROSTERS, byId: (id) => BOARDS.find(b => b.id === id) };
})();
