/* NSReco: bank reconciliation from two files, with no NSBiz books needed. Pure, no screen: bank-reco.niveshsahayak.in (brfiles.js)
   and Node tests (scripts/test_brecofile.js) use it.

   1. The bank statement: rows of the bank's Excel / CSV / PDF, read by NSBank.statement (bankcore.js) -> lines { i, date, desc, ref, dr, cr, bal }
      (dr = withdrawal, money out of the bank; cr = deposit, money in).
   2. The bank account in the books, from any software:
      - ledgerRows(rows): a ledger exported to Excel / CSV (Tally "Ledger Account", Busy ledger, a cash book's bank column, any sheet), the
        columns found by NSTpl.layoutOf('bankbook') (tplcore.js); Debit / Receipt = money into the bank;
      - ledgerTally(M, name): Tally XML (Day Book / Transactions + Masters) collected by NSTallyIn.collect (tallyin.js);
      - ledgerBusy(B, name): Busy's XML data export, combined by NSBusy.combine (busycore.js).
      Each gives { lines: [{ id, date, party, vtype, vno, ref, narr, inn, out, bal }], opening, skipped: [{ row, why }] }.
   3. match(bank, book, opts): pairs by amount (within opts.tol rupees), the bank date from opts.before days before to opts.days days after
      the book date, cheque / UTR / reference numbers first (they may be up to 100 days apart: a cheque can be presented late); then one bank
      line against several book entries (a paying-in slip with three cheques) and one book entry against several bank lines, where the
      totals agree. opts.keep / opts.no hold what the user matched or unmatched by hand.
   4. brs(): the bank reconciliation statement on the last day: balance as per books, add cheques issued not presented, less amounts
      deposited not credited, add credits only in the bank, less debits only in the bank, the differences of pairs matched within the
      tolerance, = balance as per bank (worked out), against the statement's own closing balance.
   Designed & Developed by: Nivesh Sahayak (https://www.niveshsahayak.in/) */
(function (G) {
  'use strict';
  var T = G.NSTpl || (typeof require === 'function' ? require('./tplcore.js') : null);
  function r2(n) { return Math.round((+n + Number.EPSILON) * 100) / 100; }
  function s(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
  function key(v) { return s(v).toLowerCase(); }
  function tnum(v) { return T.amt(v).v; }
  function dn(iso) { return Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5); }

  /* cheque, UTR and reference numbers in a text: runs of 5 or more digits (leading zeros dropped), and long letter-and-digit codes
     (UTR such as HDFCR52026112812345, N332261234567890) as they are */
  function refKeys(text) {
    var out = {}, t = String(text || '').toUpperCase();
    (t.match(/\d{5,}/g) || []).forEach(function (x) { var y = x.replace(/^0+/, ''); if (y.length >= 3) out[y] = 1; if (x.length > 8) out[x.slice(-6).replace(/^0+/, '')] = 1; });
    (t.match(/[A-Z0-9]{10,24}/g) || []).forEach(function (x) { if (/[A-Z]/.test(x) && (x.match(/\d/g) || []).length >= 6) out[x] = 1; });
    return Object.keys(out);
  }

  /* ---------- the books' side from a sheet ---------- */
  var SKIPWORD = /^(closing balance|grand total|total|sub ?total|carried over|carried forward|brought forward|c\/f|b\/f|current total)\b/i;
  function ledgerRows(rows, opts) {
    opts = opts || {};
    rows = (rows || []).map(function (r) { return (r || []).map(function (c) { return c == null ? '' : c; }); });
    var L = opts.map ? { row: opts.row == null ? -1 : opts.row, map: opts.map } : T.layoutOf('bankbook', rows, opts.layouts);
    if (!L) return { lines: [], opening: null, skipped: [], map: null, header: -1 };
    var M = L.map, lines = [], skipped = [], opening = null, closing = null, last = null, swap = !!opts.swap;
    function cell(r, k) { return M[k] == null ? '' : r[M[k]]; }
    function amtOf(r) {
      var inn = 0, out = 0;
      if (M.dr != null || M.cr != null) { inn = Math.abs(tnum(cell(r, 'dr'))); out = Math.abs(tnum(cell(r, 'cr'))); }
      else if (M.amt != null) {
        var a = T.amt(cell(r, 'amt')), side = key(cell(r, 'drcr'));
        if (/^(dr|d|debit|receipt|in|deposit)/.test(side) || !side && a.side === 'dr') inn = Math.abs(a.v);
        else if (/^(cr|c|credit|payment|out|withdraw)/.test(side) || !side && a.side === 'cr') out = Math.abs(a.v);
        else if (a.v < 0) out = -a.v; else inn = a.v;
      }
      if (swap) { var x = inn; inn = out; out = x; }
      return { inn: r2(inn), out: r2(out) };
    }
    function balOf(r) {
      if (M.bal == null || s(cell(r, 'bal')) === '') return null;
      var b = T.amt(cell(r, 'bal')), v = b.side === 'cr' ? -Math.abs(b.v) : b.side === 'dr' ? Math.abs(b.v) : b.v;
      return r2(swap ? -v : v);
    }
    for (var i = L.row + 1; i < rows.length; i++) {
      var r = rows[i], txt = s(cell(r, 'party')) || s(cell(r, 'narr')), d = T.date(cell(r, 'date')), a = amtOf(r), row = i + 1;
      var all = r.map(s).join(' ');
      if (!all) continue;
      if (/opening balance/i.test(txt) || /^opening balance/i.test(all)) { opening = a.inn || a.out ? r2(a.inn - a.out) : balOf(r); continue; }
      if (SKIPWORD.test(txt) || !d && SKIPWORD.test(all)) { if (/closing/i.test(all)) closing = a.inn || a.out ? r2(a.out - a.inn) : balOf(r);   /* Tally and Busy print the closing balance on the other side, to balance the ledger */ continue; }
      if (!d) {
        if (!a.inn && !a.out && last && txt) { last.narr = s(last.narr + ' ' + txt); continue; }   /* Tally prints the narration on the line below */
        if (a.inn || a.out) skipped.push({ row: row, why: 'nodate', text: txt.slice(0, 60) });
        continue;
      }
      if (!a.inn && !a.out) { skipped.push({ row: row, why: 'noamt', text: txt.slice(0, 60) }); last = null; continue; }
      if (a.inn && a.out) { var net = r2(a.inn - a.out); a = net >= 0 ? { inn: net, out: 0 } : { inn: 0, out: -net }; }
      last = { id: 'r' + row, row: row, date: d, party: s(cell(r, 'party')).replace(/^(to|by)\s+/i, ''), vtype: s(cell(r, 'vtype')), vno: s(cell(r, 'vno')),
        ref: s(cell(r, 'ref')), narr: s(cell(r, 'narr')), inn: a.inn, out: a.out, bal: balOf(r) };
      lines.push(last);
    }
    return { lines: lines, opening: opening, closing: closing, skipped: skipped, map: M, header: L.row, sig: L.sig, remembered: !!L.remembered };
  }

  /* ---------- the books' side from Tally XML ---------- */
  var BANKGRP = /^(bank accounts?|bank o\/?d a\/?c|bank od a\/?c|bank overdraft( a\/?c)?|bank occ a\/?c)$/i;
  function tallyBanks(M) {
    var count = {}, out = [];
    (M.vouchers || []).forEach(function (v) { v.lines.forEach(function (l) { if (!l.alloc) count[key(l.name)] = (count[key(l.name)] || 0) + 1; }); });
    function isBank(k) {
      var L = M.ledgers[k], g = L && L.parent, seen = {};
      while (g && !seen[key(g)]) { if (BANKGRP.test(s(g))) return true; seen[key(g)] = 1; g = M.groups[key(g)] && M.groups[key(g)].parent; }
      return false;
    }
    var have = Object.keys(M.ledgers || {}).length;
    Object.keys(count).forEach(function (k) {
      var L = M.ledgers[k], nm = L ? L.name : null;
      if (!nm) (M.vouchers || []).some(function (v) { return v.lines.some(function (l) { if (key(l.name) === k) { nm = l.name; return true; } }); });
      if (have ? isBank(k) : /\bbank\b|\bbk\b|a\/c no|\bod\b|\bcc\b/i.test(nm)) out.push({ name: nm, n: count[k], opening: L ? r2(-tnum(L.opening || 0)) : null });
    });
    return out.sort(function (a, b) { return b.n - a.n; });
  }
  function ledgerTally(M, name) {
    var k = key(name), lines = [], skipped = [], n = 0;
    (M.vouchers || []).forEach(function (v) {
      var f = v.f, gone = /^yes$/i.test(f.ISCANCELLED || '') || /^yes$/i.test(f.ISOPTIONAL || '') || /^yes$/i.test(f.ISDELETED || '');
      var mine = v.lines.filter(function (l) { return !l.alloc && key(l.name) === k; }); if (!mine.length) return;
      var d = f.DATE && /^\d{8}$/.test(f.DATE) ? f.DATE.slice(0, 4) + '-' + f.DATE.slice(4, 6) + '-' + f.DATE.slice(6) : '';
      n++;
      if (gone) { skipped.push({ row: n, why: 'cancel', text: (f.VOUCHERTYPENAME || '') + ' ' + (f.VOUCHERNUMBER || '') }); return; }
      if (!d) { skipped.push({ row: n, why: 'nodate', text: (f.VOUCHERTYPENAME || '') + ' ' + (f.VOUCHERNUMBER || '') }); return; }
      var amt = r2(mine.reduce(function (a, l) { return a + l.amt; }, 0)), chq = mine.map(function (l) { return l.chq || ''; }).filter(Boolean).join(' ');
      var bd = mine.map(function (l) { return l.bdate || ''; }).filter(Boolean)[0] || '';
      if (!amt) { skipped.push({ row: n, why: 'noamt', text: (f.VOUCHERTYPENAME || '') + ' ' + (f.VOUCHERNUMBER || '') }); return; }
      var other = v.lines.filter(function (l) { return !l.alloc && key(l.name) !== k; }).map(function (l) { return l.name; });
      lines.push({ id: 't' + (f.GUID || n), row: n, date: d, party: s(f.PARTYLEDGERNAME || other[0] || ''), vtype: s(f.VOUCHERTYPENAME || v.a.VCHTYPE), vno: s(f.VOUCHERNUMBER),
        ref: s(chq || f.REFERENCE), narr: s(f.NARRATION), inn: amt > 0 ? amt : 0, out: amt < 0 ? -amt : 0, bal: null, bdate: bd });
    });
    lines.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    var L = M.ledgers && M.ledgers[k];
    return { lines: lines, opening: L ? r2(-tnum(L.opening || 0)) : null, skipped: skipped, map: null, header: -1 };   /* a ledger in the masters with no opening balance starts at 0 */
  }

  /* ---------- the books' side from Busy's XML export ---------- */
  function busyBanks(B, NSBusy) {
    var A = NSBusy.accountsMap(B, {}).map, count = {};
    B.vouchers.forEach(function (v) { v.acc.forEach(function (a) { count[key(a.name)] = (count[key(a.name)] || 0) + 1; }); });
    return Object.keys(A).filter(function (k) { return A[k].bank && count[k]; }).map(function (k) { return { name: B.accounts[k].Name, n: count[k], opening: null }; }).sort(function (a, b) { return b.n - a.n; });
  }
  function ledgerBusy(B, name, NSBusy) {
    var k = key(name), sign = NSBusy.signer(NSBusy.calibrate(B)), lines = [], n = 0;
    B.vouchers.forEach(function (v) {
      var mine = v.acc.filter(function (a) { return key(a.name) === k; }); if (!mine.length) return;
      n++;
      var amt = r2(mine.reduce(function (x, a) { return x + sign(a); }, 0)); if (!amt || !v.date) return;
      var other = v.acc.filter(function (a) { return key(a.name) !== k; }).map(function (a) { return a.name; });
      lines.push({ id: 'b' + n, row: n, date: v.date, party: s(v.party && key(v.party) !== k ? v.party : other[0] || ''), vtype: s(v.vt), vno: s(v.no), ref: s(mine.map(function (a) { return a.narr; }).join(' ')),
        narr: s(v.narr), inn: amt > 0 ? amt : 0, out: amt < 0 ? -amt : 0, bal: null });
    });
    return { lines: lines, opening: null, skipped: [], map: null, header: -1 };
  }

  /* balance as per books at the end of a day: the running balance of the last line on or before it, else opening + money in - money out */
  function bookBalance(R, to) {
    var bal = R.opening == null ? 0 : R.opening, withBal = null;
    R.lines.forEach(function (l) { if (to && l.date > to) return; bal += l.inn - l.out; if (l.bal != null) withBal = l.bal; });
    var last = null; R.lines.forEach(function (l) { if (!to || l.date <= to) last = l; });
    return r2(last && last.bal != null ? last.bal : bal);
  }

  /* ---------- matching ---------- */
  function match(bank, book, o) {
    o = o || {};
    var win = o.days == null ? 10 : +o.days, before = o.before == null ? 3 : +o.before, tol = Math.max(0, +o.tol || 0), REFWIN = 100;
    var B = bank.map(function (l) { return { l: l, d: dn(l.date), side: l.cr ? 'i' : 'o', amt: l.cr || l.dr, keys: refKeys(l.ref + ' ' + l.desc), used: false }; });
    var K = book.map(function (b) { return { b: b, d: dn(b.date), side: b.inn ? 'i' : 'o', amt: b.inn || b.out, keys: refKeys(b.ref + ' ' + b.narr + ' ' + (b.vno && /\d{5,}/.test(b.vno) ? b.vno : '')), used: false }; });
    var byId = {}; K.forEach(function (k, j) { byId[k.b.id] = j; });
    var byI = {}; B.forEach(function (x, j) { byI[x.l.i] = j; });
    var no = {}; (o.no || []).forEach(function (p) { no[p[0] + '|' + p[1]] = 1; });
    var pairs = [];
    function take(bi, kj, how) {
      var bs = bi.map(function (j) { return B[j]; }), ks = kj.map(function (j) { return K[j]; });
      bs.forEach(function (x) { x.used = true; }); ks.forEach(function (x) { x.used = true; });
      var bn = bs.reduce(function (a, x) { return a + (x.side === 'i' ? x.amt : -x.amt); }, 0), kn = ks.reduce(function (a, x) { return a + (x.side === 'i' ? x.amt : -x.amt); }, 0);
      pairs.push({ bank: bs.map(function (x) { return x.l.i; }), book: ks.map(function (x) { return x.b.id; }), how: how, diff: r2(bn - kn) });
    }
    /* what the user matched by hand */
    (o.keep || []).forEach(function (p) {
      var bi = [].concat(p[0]).map(function (i) { return byI[i]; }), kj = [].concat(p[1]).map(function (id) { return byId[id]; });
      if (bi.some(function (j) { return j == null || B[j].used; }) || kj.some(function (j) { return j == null || K[j].used; })) return;
      take(bi, kj, 'hand');
    });
    /* index the books by side and whole rupees, each list in date order; and by reference number */
    var idx = {}, rix = {};
    K.forEach(function (k, j) { var b = k.side + Math.round(k.amt); (idx[b] = idx[b] || []).push(j); k.keys.forEach(function (x) { (rix[x] = rix[x] || []).push(j); }); });
    Object.keys(idx).forEach(function (b) { idx[b].sort(function (a, c) { return K[a].d - K[c].d; }); });
    var cand = [], span = Math.min(Math.ceil(tol) + 1, 5000);
    B.forEach(function (x, bj) {
      if (x.used) return;
      var seen = {}, lo = x.d - win, hi = x.d + before;
      function test(kj, refHit) {
        if (seen[kj]) return; seen[kj] = 1;
        var k = K[kj]; if (k.used || k.side !== x.side || no[x.l.i + '|' + k.b.id]) return;
        var da = Math.abs(k.amt - x.amt); if (da > tol + 0.005) return;
        var gap = x.d - k.d, same = refHit || x.keys.some(function (q) { return k.keys.indexOf(q) >= 0; });
        if (gap < -before || gap > (same ? REFWIN : win)) return;
        cand.push({ b: bj, k: kj, s: (same ? 0 : 1e9) + Math.round(da * 100) * 1e3 + Math.abs(gap), ref: same });
      }
      for (var r = Math.round(x.amt) - span; r <= Math.round(x.amt) + span; r++) {
        var list = idx[x.side + r]; if (!list) continue;
        var a = 0, z = list.length;   /* first book entry on or after lo */
        while (a < z) { var m = (a + z) >> 1; if (K[list[m]].d < lo) a = m + 1; else z = m; }
        for (var q = a; q < list.length && K[list[q]].d <= hi; q++) test(list[q], false);
      }
      x.keys.forEach(function (kk) { (rix[kk] || []).forEach(function (kj) { test(kj, true); }); });
    });
    cand.sort(function (a, b) { return a.s - b.s; }).forEach(function (c) { if (!B[c.b].used && !K[c.k].used) take([c.b], [c.k], c.ref ? 'ref' : 'amt'); });

    /* several against one, where the totals agree (paying-in slips, a payment the bank split) */
    if (o.group !== false) {
      var MAXN = o.maxGroup || 6, BUDGET = 6000;
      var bad = function (bj, kj) { return no[B[bj].l.i + '|' + K[kj].b.id]; };
      function subset(pool, amtOf, target, forbid) {
        pool.sort(function (a, b) { return amtOf(b) - amtOf(a); });
        var suf = [], acc = 0; for (var i = pool.length - 1; i >= 0; i--) { acc += amtOf(pool[i]); suf[i] = acc; }
        var steps = 0, pick = [], best = null;
        (function dfs(i, sum) {
          if (best || ++steps > BUDGET) return;
          if (pick.length >= 2 && Math.abs(sum - target) <= tol + 0.005) { best = pick.slice(); return; }
          if (pick.length >= MAXN || i >= pool.length || sum + suf[i] < target - tol - 0.005) return;
          for (var j = i; j < pool.length && !best; j++) {
            var v = amtOf(pool[j]); if (sum + v > target + tol + 0.005) continue;
            if (forbid(pool[j])) continue;
            pick.push(pool[j]); dfs(j + 1, sum + v); pick.pop();
          }
        })(0, 0);
        return best;
      }
      B.forEach(function (x, bj) {
        if (x.used) return;
        var pool = []; K.forEach(function (k, kj) { if (!k.used && k.side === x.side && k.amt < x.amt + tol && x.d - k.d <= win && x.d - k.d >= -before) pool.push(kj); });
        if (pool.length < 2) return;
        pool.sort(function (a, b) { return Math.abs(x.d - K[a].d) - Math.abs(x.d - K[b].d); }); pool = pool.slice(0, 18);
        var got = subset(pool, function (kj) { return K[kj].amt; }, x.amt, function (kj) { return bad(bj, kj); });
        if (got) take([bj], got, 'group');
      });
      K.forEach(function (k, kj) {
        if (k.used) return;
        var pool = []; B.forEach(function (x, bj) { if (!x.used && x.side === k.side && x.amt < k.amt + tol && x.d - k.d <= win && x.d - k.d >= -before) pool.push(bj); });
        if (pool.length < 2) return;
        pool.sort(function (a, b) { return Math.abs(B[a].d - k.d) - Math.abs(B[b].d - k.d); }); pool = pool.slice(0, 18);
        var got = subset(pool, function (bj) { return B[bj].amt; }, k.amt, function (bj) { return bad(bj, kj); });
        if (got) take(got, [kj], 'group');
      });
    }
    var inPair = {}; pairs.forEach(function (p, n) { p.bank.forEach(function (i) { inPair['b' + i] = n; }); p.book.forEach(function (id) { inPair['k' + id] = n; }); });
    return { pairs: pairs, of: inPair,
      onlyBank: B.filter(function (x) { return !x.used; }).map(function (x) { return x.l; }),
      onlyBook: K.filter(function (k) { return !k.used; }).map(function (k) { return k.b; }) };
  }

  /* ---------- the statement ---------- */
  function brs(bookBal, M, bankBal, outBook) {
    function sum(a, f) { return r2(a.reduce(function (x, y) { return x + f(y); }, 0)); }
    var ob = outBook || M.onlyBook;
    var issued = sum(ob, function (b) { return b.out; }), deposited = sum(ob, function (b) { return b.inn; });
    var credits = sum(M.onlyBank, function (l) { return l.cr; }), debits = sum(M.onlyBank, function (l) { return l.dr; });
    var adj = sum(M.pairs, function (p) { return p.diff; });
    var shouldBe = r2(bookBal + issued - deposited + credits - debits + adj), has = bankBal != null && bankBal !== '' && isFinite(+bankBal);
    return { book: r2(bookBal), issued: issued, deposited: deposited, credits: credits, debits: debits, adj: adj, shouldBe: shouldBe,
      bank: has ? r2(+bankBal) : null, diff: has ? r2(+bankBal - shouldBe) : null };
  }

  /* ---------- sample files (made up): a month of a small trader's current account ---------- */
  function sample() {
    var bank = [['Sample Bank Ltd (SAMPLE, made-up data)'], ['Statement of account: Sharma Traders (sample), A/c XXXX1234'], ['Period: 01-04-2026 to 30-04-2026'], [],
      ['Txn Date', 'Narration', 'Chq./Ref.No.', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
      ['01-04-2026', 'OPENING BALANCE', '', '', '', '2,50,000.00'],
      ['03-04-2026', 'CHQ PAID 000451 GUPTA SUPPLIERS', '000451', '45,000.00', '', '2,05,000.00'],
      ['05-04-2026', 'NEFT CR N095260001234 VERMA AND SONS', 'N095260001234', '', '1,18,000.00', '3,23,000.00'],
      ['08-04-2026', 'CLG CHQ DEP SLIP 2231', '2231', '', '60,500.00', '3,83,500.00'],
      ['10-04-2026', 'UPI/612345678901/RENT APRIL/KAPOOR', '612345678901', '25,000.00', '', '3,58,500.00'],
      ['12-04-2026', 'CHQ PAID 000452 SINGH TRANSPORT', '000452', '12,400.00', '', '3,46,100.00'],
      ['15-04-2026', 'NEFT DR HDFCR52026041512345 PUNJAB STEEL', 'HDFCR52026041512345', '2,36,000.00', '', '1,10,100.00'],
      ['18-04-2026', 'IMPS CR 610812345678 ARORA STORES', '610812345678', '', '35,400.00', '1,45,500.00'],
      ['20-04-2026', 'NEFT CR N110260009876 MEHTA ENTERPRISES PART 1', 'N110260009876', '', '50,000.00', '1,95,500.00'],
      ['21-04-2026', 'NEFT CR N111260001111 MEHTA ENTERPRISES PART 2', 'N111260001111', '', '30,000.00', '2,25,500.00'],
      ['25-04-2026', 'GST PMT CPIN 26040300012345', '26040300012345', '18,600.00', '', '2,06,900.00'],
      ['28-04-2026', 'CHQ RETURN CHARGES', '', '590.00', '', '2,06,310.00'],
      ['30-04-2026', 'SMS ALERT CHARGES Q4', '', '17.70', '', '2,06,292.30'],
      ['30-04-2026', 'INT.PD:01-04-2026 TO 30-04-2026', '', '', '1,245.00', '2,07,537.30'],
      [], ['Closing balance as on 30-04-2026: 2,07,537.30']];
    var book = [['Sharma Traders (SAMPLE, made-up data)'], ['Sample Bank A/c'], ['Ledger Account'], ['1-Apr-2026 to 30-Apr-2026'],
      ['Date', '', 'Particulars', 'Vch Type', 'Vch No.', 'Debit', 'Credit'],
      ['', 'To', 'Opening Balance', '', '', '2,50,000.00', ''],
      ['2-Apr-2026', 'By', 'Gupta Suppliers', 'Payment', '41', '', '45,000.00'], ['', '', 'Chq no 000451 for bill GS/88', '', '', '', ''],
      ['4-Apr-2026', 'To', 'Verma and Sons', 'Receipt', '12', '1,18,000.00', ''],
      ['6-Apr-2026', 'To', 'Bansal Hardware', 'Receipt', '13', '40,000.00', ''], ['', '', 'Chq 110233 deposited, slip 2231', '', '', '', ''],
      ['6-Apr-2026', 'To', 'Garg Brothers', 'Receipt', '14', '20,500.00', ''], ['', '', 'Chq 554120 deposited, slip 2231', '', '', '', ''],
      ['10-Apr-2026', 'By', 'Rent', 'Payment', '42', '', '25,000.00'],
      ['11-Apr-2026', 'By', 'Singh Transport', 'Payment', '43', '', '12,400.00'], ['', '', 'Chq no 000452', '', '', '', ''],
      ['15-Apr-2026', 'By', 'Punjab Steel Works', 'Payment', '44', '', '2,36,000.00'],
      ['18-Apr-2026', 'To', 'Arora Stores', 'Receipt', '15', '34,500.00', ''],
      ['20-Apr-2026', 'To', 'Mehta Enterprises', 'Receipt', '16', '80,000.00', ''],
      ['25-Apr-2026', 'By', 'GST Payable', 'Payment', '45', '', '18,600.00'],
      ['27-Apr-2026', 'By', 'Kumar Packaging', 'Payment', '46', '', '9,440.00'], ['', '', 'Chq no 000453, not yet presented', '', '', '', ''],
      ['29-Apr-2026', 'To', 'Cash', 'Contra', '3', '15,000.00', ''], ['', '', 'Cash deposited on 29 Apr', '', '', '', ''],
      ['', '', 'Closing Balance', '', '', '', '2,11,560.00']];
    return { bank: bank, book: book };
  }

  var API = { refKeys: refKeys, ledgerRows: ledgerRows, tallyBanks: tallyBanks, ledgerTally: ledgerTally, busyBanks: busyBanks, ledgerBusy: ledgerBusy, bookBalance: bookBalance, match: match, brs: brs, sample: sample };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else G.NSReco = API;
})(this);
