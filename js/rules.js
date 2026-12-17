// Motion definitions based on Robert's Rules of Order Newly Revised (RONR, 12th ed.).
// Shared by the server and the browser. Rank: higher number = higher precedence.
// Boards should confirm these against their own bylaws, which override RONR.
(function (root) {
  const TYPES = {
    // ---- Main motion
    main: { label: 'Main Motion', cls: 'main', rank: 1, second: true, debatable: true, amendable: true, threshold: 'majority',
      help: 'Brings business before the board.' },

    // ---- Subsidiary (apply to a pending motion), ranked lowest to highest
    postpone_indefinitely: { label: 'Postpone Indefinitely', cls: 'subsidiary', rank: 2, second: true, debatable: true, amendable: false, threshold: 'majority', needsParent: true,
      help: 'Kills the main motion without a direct vote on it.' },
    amend: { label: 'Amendment', cls: 'subsidiary', rank: 3, second: true, debatable: 'inherit', amendable: true, threshold: 'majority', needsParent: true,
      help: 'Changes the wording of a pending motion. Max two degrees (primary, secondary).' },
    commit: { label: 'Refer to Committee', cls: 'subsidiary', rank: 4, second: true, debatable: true, amendable: true, threshold: 'majority', needsParent: true,
      help: 'Sends the main motion (with pending amendments) to a committee.' },
    postpone_definitely: { label: 'Postpone to a Certain Time', cls: 'subsidiary', rank: 5, second: true, debatable: true, amendable: true, threshold: 'majority', needsParent: true,
      help: 'Delays the main motion to a specific meeting or time.' },
    limit_debate: { label: 'Limit / Extend Debate', cls: 'subsidiary', rank: 6, second: true, debatable: false, amendable: true, threshold: 'two_thirds', needsParent: true,
      help: 'Changes the limits on debate.' },
    previous_question: { label: 'Previous Question (Close Debate)', cls: 'subsidiary', rank: 7, second: true, debatable: false, amendable: false, threshold: 'two_thirds', needsParent: true,
      help: 'Ends debate and moves immediately to a vote.' },
    lay_on_table: { label: 'Lay on the Table', cls: 'subsidiary', rank: 8, second: true, debatable: false, amendable: false, threshold: 'majority', needsParent: true,
      help: 'Temporarily sets aside the main motion for something urgent.' },

    // ---- Privileged
    recess: { label: 'Recess', cls: 'privileged', rank: 11, second: true, debatable: false, amendable: true, threshold: 'majority',
      help: 'Short intermission.' },
    adjourn: { label: 'Adjourn', cls: 'privileged', rank: 12, second: true, debatable: false, amendable: false, threshold: 'majority',
      help: 'Ends the meeting.' },

    // ---- Incidental (no rank; decided as they arise)
    suspend_rules: { label: 'Suspend the Rules', cls: 'incidental', rank: null, second: true, debatable: false, amendable: false, threshold: 'two_thirds',
      help: 'Allows the board to do something its rules would otherwise prevent.' },
    appeal: { label: 'Appeal Ruling of the Chair', cls: 'incidental', rank: null, second: true, debatable: true, amendable: false, threshold: 'majority',
      help: 'Question: "Shall the decision of the chair be sustained?" A tie sustains the chair.' },

    // ---- Motions that bring a question back
    take_from_table: { label: 'Take from the Table', cls: 'bring_back', rank: null, second: true, debatable: false, amendable: false, threshold: 'majority', needsTarget: true,
      help: 'Resumes consideration of a tabled motion.' },
    reconsider: { label: 'Reconsider', cls: 'bring_back', rank: null, second: true, debatable: 'inherit_target', amendable: false, threshold: 'majority', needsTarget: true,
      help: 'Must be made by someone who voted on the prevailing side, same meeting.' },
    rescind: { label: 'Rescind / Amend Something Previously Adopted', cls: 'bring_back', rank: null, second: true, debatable: true, amendable: true, threshold: 'two_thirds', needsTarget: true,
      help: '2/3 without notice, or majority with previous notice (set threshold accordingly).' },
  };

  const CLASS_LABELS = { main: 'Main', subsidiary: 'Subsidiary', privileged: 'Privileged', incidental: 'Incidental', bring_back: 'Bring Back' };

  const STATUS = {
    pending_second: { label: 'Awaiting Second', pending: true },
    friendly_pending: { label: 'Friendly Amendment — Any Objection?', pending: true },
    debate: { label: 'Under Debate', pending: true },
    voting: { label: 'Voting', pending: true },
    adopted: { label: 'Adopted' },
    adopted_consent: { label: 'Adopted (Unanimous Consent)' },
    failed: { label: 'Failed' },
    withdrawn: { label: 'Withdrawn' },
    no_second: { label: 'Died for Lack of a Second' },
    out_of_order: { label: 'Ruled Out of Order' },
    tabled: { label: 'Laid on the Table' },
    postponed: { label: 'Postponed' },
    referred: { label: 'Referred to Committee' },
    killed: { label: 'Postponed Indefinitely' },
    rescinded: { label: 'Rescinded' },
    unfinished: { label: 'Unfinished Business' },
  };

  const THRESHOLDS = {
    majority: 'Majority',
    two_thirds: 'Two-Thirds',
    majority_entire: 'Majority of Entire Membership',
    unanimous: 'Unanimous',
  };

  const VOTE_BASIS = {
    cast: 'Votes cast (Robert\'s Rules default — abstentions not counted)',
    present: 'Members present and entitled to vote (NYC Charter §2801(b) — abstentions count against)',
    appointed: 'Total appointed members',
  };

  function isPending(status) { return !!(STATUS[status] && STATUS[status].pending); }

  // Decide a vote. Returns { adopted, needed, basis, explanation }.
  function decide({ yes, no, abstain, recuse }, threshold, board, presentCount) {
    yes = +yes || 0; no = +no || 0; abstain = +abstain || 0; recuse = +recuse || 0;
    const total = +board.total_members || 50;
    let basis = board.vote_basis || 'cast';
    let denom;
    if (threshold === 'majority_entire') { basis = 'appointed'; threshold = 'majority'; }
    // NYC Charter §2801(b): board decisions are by majority of members present and entitled to vote.
    // Boards that read this as overriding RONR's two-thirds rules can turn on charter_majority.
    if (board.charter_majority && threshold === 'two_thirds') threshold = 'majority';
    if (basis === 'cast') denom = yes + no;
    else if (basis === 'present') denom = Math.max((presentCount || (yes + no + abstain + recuse)) - recuse, yes + no + abstain); // recused members are not "entitled to vote" 
    else denom = total;
    let adopted, needed;
    if (threshold === 'unanimous') { adopted = no === 0 && yes > 0; needed = denom; }
    else if (threshold === 'two_thirds') { needed = Math.ceil((denom * 2) / 3); adopted = yes > 0 && yes * 3 >= denom * 2; }
    else { needed = Math.floor(denom / 2) + 1; adopted = yes >= needed && (basis !== 'cast' || yes > no); }
    const basisLabel = { cast: 'votes cast', present: 'members present', appointed: 'appointed members' }[basis];
    return { adopted, needed, denom, basis,
      explanation: `${THRESHOLDS[threshold] || 'Majority'} of ${basisLabel} (${denom}) requires ${needed}; received ${yes}.` };
  }

  // Apply an amendment action to a text, returning resulting text (or null if it can't).
  function applyAmendment(text, a) {
    text = text || '';
    const find = (s) => (s ? text.indexOf(s) : -1);
    switch (a.action) {
      case 'insert': {
        if (!a.insert) return null;
        if (a.position === 'beginning') return a.insert.trim() + ' ' + text;
        if (a.position === 'after' && a.anchor) { const i = find(a.anchor); if (i < 0) return null; const j = i + a.anchor.length; return text.slice(0, j) + ' ' + a.insert.trim() + text.slice(j); }
        if (a.position === 'before' && a.anchor) { const i = find(a.anchor); if (i < 0) return null; return text.slice(0, i) + a.insert.trim() + ' ' + text.slice(i); }
        { // add at the end, but before a closing period or semicolon
          const t = text.replace(/\s*$/, ''), m = t.match(/[.;]$/);
          return m ? t.slice(0, -1) + ' ' + a.insert.trim().replace(/[.;]$/, '') + m[0] : t + ' ' + a.insert.trim();
        }
      }
      case 'strike': { const i = find(a.strike); if (i < 0) return null; return (text.slice(0, i) + text.slice(i + a.strike.length)).replace(/ {2,}/g, ' ').trim(); }
      case 'strike_insert': { const i = find(a.strike); if (i < 0) return null; return text.slice(0, i) + (a.insert || '') + text.slice(i + a.strike.length); }
      case 'substitute': return a.insert || '';
      default: return null;
    }
  }

  function describeAmendment(a) {
    const q = (s) => `“${(s || '').trim()}”`;
    switch (a.action) {
      case 'insert':
        if (a.position === 'beginning') return `Insert ${q(a.insert)} at the beginning`;
        if (a.position === 'after') return `Insert ${q(a.insert)} after ${q(a.anchor)}`;
        if (a.position === 'before') return `Insert ${q(a.insert)} before ${q(a.anchor)}`;
        return `Add ${q(a.insert)} at the end`;
      case 'strike': return `Strike out ${q(a.strike)}`;
      case 'strike_insert': return `Strike out ${q(a.strike)} and insert ${q(a.insert)}`;
      case 'substitute': return 'Substitute the following text';
      default: return 'Amend the text';
    }
  }

  // Word-level diff (LCS) -> [{t:'same'|'del'|'ins', s}]
  function diffWords(a, b) {
    const A = (a || '').split(/(\s+)/), B = (b || '').split(/(\s+)/);
    const n = A.length, m = B.length;
    if (n * m > 4e6) return [{ t: 'del', s: a }, { t: 'ins', s: b }];
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const out = []; let i = 0, j = 0;
    const push = (t, s) => { const l = out[out.length - 1]; if (l && l.t === t) l.s += s; else out.push({ t, s }); };
    while (i < n && j < m) {
      if (A[i] === B[j]) { push('same', A[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) push('del', A[i++]);
      else push('ins', B[j++]);
    }
    while (i < n) push('del', A[i++]);
    while (j < m) push('ins', B[j++]);
    // Group changes: a run of edits separated only by whitespace becomes one deletion then one insertion.
    const grouped = []; let k = 0;
    while (k < out.length) {
      if (out[k].t === 'same') { grouped.push(out[k++]); continue; }
      let del = '', ins = '', end = k;
      for (let x = k; x < out.length; x++) {
        const seg = out[x];
        if (seg.t === 'same') { if (/^\s+$/.test(seg.s) && out[x + 1] && out[x + 1].t !== 'same') { del += seg.s; ins += seg.s; continue; } break; }
        if (seg.t === 'del') del += seg.s; else ins += seg.s; end = x;
      }
      const trimmed = (s) => s.replace(/^\s+|\s+$/g, '');
      if (trimmed(del)) grouped.push({ t: 'del', s: del.replace(/\s+$/, '') + (trimmed(ins) ? ' ' : '') });
      if (trimmed(ins)) grouped.push({ t: 'ins', s: ins.replace(/\s+$/, '') });
      const tail = (ins.match(/\s+$/) || [''])[0];
      if (tail) grouped.push({ t: 'same', s: tail });
      k = end + 1;
    }
    return grouped;
  }

  const api = { TYPES, CLASS_LABELS, STATUS, THRESHOLDS, VOTE_BASIS, isPending, decide, applyAmendment, describeAmendment, diffWords };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RULES = api;
})(typeof window !== 'undefined' ? window : globalThis);
