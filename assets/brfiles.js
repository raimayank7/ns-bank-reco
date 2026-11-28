/* bank-reco.niveshsahayak.in, "From two files": the bank statement and the bank account in your books, both dropped here, matched and
   turned into a bank reconciliation statement. No NSBiz business is needed and nothing is saved: both files are read in this browser
   only (NSBank / NSBankPdf for the statement, NSReco + NSTpl / NSTallyIn / NSBusy for the books), the result is printed, saved as PDF
   or downloaded as Excel. bankreco.js shows this screen at #files (and on the home page when no business is saved).
   Designed & Developed by: Nivesh Sahayak (https://www.niveshsahayak.in/) */
(function () {
  'use strict';
  var $ = NS.$, $$ = NS.$$, esc = NS.esc, money = NS.money, R = window.NSReco, K = window.NSBank;
  function t(k, v) { return NS.t(k, v); }
  var XL = '/assets/vendor/xlsx-0.20.3.full.min.js', PAGE = 100, LKEY = 'ns-reco-layouts';
  var BCOLS = ['date', 'desc', 'ref', 'dr', 'cr', 'amt', 'type', 'bal'], LCOLS = ['date', 'party', 'vtype', 'vno', 'ref', 'narr', 'dr', 'cr', 'amt', 'drcr', 'bal'];
  /* F: the bank statement (bank), the books (book), the period and settings, what was matched or unmatched by hand */
  var F = fresh(), RES = null, busy = '', pane = null;
  function fresh() { return { bank: null, book: null, from: '', to: '', bal: null, opening: null, days: 10, tol: 0, group: true, keep: [], no: [], old: {}, pg: {} }; }

  /* ---------- reading the files ---------- */
  function sheetRows(file) {
    return NS.loadJs(XL, '').then(function () { return file.arrayBuffer(); }).then(function (buf) {
      var wb = window.XLSX.read(buf, { type: 'array', cellDates: false });
      return wb.SheetNames.map(function (n) { return { name: n, rows: window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' }) }; });
    });
  }
  function clean(rows) { return (rows || []).filter(function (r) { return r && r.some(function (c) { return String(c == null ? '' : c).trim(); }); }); }
  function readBank(file) {
    setBusy(t('rf.reading', { f: file.name }));
    var get = /\.pdf$/i.test(file.name) ? NSBankPdf.rows(file, { page: function (n, tot) { setBusy(t('rf.pdfpage', { a: n, b: tot })); } })
      : /\.xlsx?$/i.test(file.name) ? sheetRows(file).then(function (S) { return S[0] ? S[0].rows : []; }) : file.text().then(K.csvRows);
    return get.then(function (rows) { bankSet(clean(rows), file.name); }).catch(function (e) {
      setBusy('');
      if (e && e.message === 'cancel') return;
      NS.toast(t(/\.pdf$/i.test(file.name) ? 'rf.pdffail' : 'rf.readfail', { f: file.name }), 'bad');
    });
  }
  function bankSet(rows, name, map, header) {
    var S = K.statement(rows, map, header);
    /* the closing balance: the last row of the file, or the first when the bank lists the newest line first */
    var withBal = S.lines.filter(function (l) { return l.bal != null; }), rev = withBal.length > 1 && withBal[0].date > withBal[withBal.length - 1].date;
    var close = withBal.length ? (rev ? withBal[0] : withBal[withBal.length - 1]).bal : null;
    var lines = S.lines.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i; });
    lines.forEach(function (l, i) { l.i = i; });
    F.bank = { name: name, rows: rows, map: S.map || {}, header: S.header == null ? -1 : S.header, lines: lines };
    if (lines.length) {
      F.from = lines[0].date; F.to = lines[lines.length - 1].date; F.bal = close;
    }
    F.keep = []; F.no = []; F.old = {};
    recalc();
  }
  /* the books: one sheet, or Tally XML files (masters + day book), or Busy XML files; several files at once */
  function readBook(files) {
    files = Array.prototype.slice.call(files || []);
    if (!files.length) return;
    var xmlish = files.filter(function (f) { return /\.(xml|dat)$/i.test(f.name); });
    if (!xmlish.length) {
      var f = files[0]; setBusy(t('rf.reading', { f: f.name }));
      var get = /\.xlsx?$/i.test(f.name) ? sheetRows(f) : f.text().then(function (txt) { return [{ name: f.name, rows: K.csvRows(txt) }]; });
      return get.then(function (S) {
        var saved = layouts(), best = null;
        S.forEach(function (sh) { var rows = clean(sh.rows), L = NSTpl.layoutOf('bankbook', rows, saved); if (L && (!best || L.n > best.L.n || L.remembered)) best = { rows: rows, L: L, name: sh.name }; });
        if (!best) best = { rows: clean(S[0] && S[0].rows), L: null, name: S[0] && S[0].name };
        bookSheet(best.rows, f.name, best.L ? best.L.map : null, best.L ? best.L.row : 0, false);
      }).catch(function () { setBusy(''); NS.toast(t('rf.readfail', { f: f.name }), 'bad'); });
    }
    setBusy(t('rf.reading', { f: xmlish.map(function (x) { return x.name; }).join(', ') }));
    return Promise.all(xmlish.map(function (x) { return x.slice(0, 4000).arrayBuffer(); })).then(function (heads) {
      var kinds = heads.map(function (b) { var s = NSTallyIn.decode(b); return /<BusyData/i.test(s) ? 'busy' : /<ENVELOPE|<TALLYMESSAGE|<VOUCHER/i.test(s) ? 'tally' : ''; });
      if (kinds.indexOf('busy') >= 0) return readBusy(xmlish.filter(function (x, i) { return kinds[i] === 'busy'; }));
      if (kinds.indexOf('tally') >= 0) return readTally(xmlish.filter(function (x, i) { return kinds[i] === 'tally'; }));
      setBusy(''); NS.toast(t('rf.xmlunknown'), 'bad');
    });
  }
  /* Tally's day book can be hundreds of MB: read in parts, with a breath between parts */
  function readTally(files) {
    var c = NSTallyIn.collector(), CH = 4 << 20;
    function one(fi) {
      if (fi >= files.length) return Promise.resolve();
      var f = files[fi], at = 0;
      function part() {
        if (at >= f.size) { c.end(); return one(fi + 1); }
        return f.slice(at, at + CH).arrayBuffer().then(function (b) {
          c.feed(new Uint8Array(b)); at += CH; setBusy(t('rf.readpart', { f: f.name, p: Math.min(100, Math.round(at / f.size * 100)) }));
          return new Promise(function (r) { setTimeout(r, 0); }).then(part);
        });
      }
      return part();
    }
    return one(0).then(function () {
      var M = c.M, banks = R.tallyBanks(M);
      if (!banks.length) { setBusy(''); NS.toast(t('rf.nobank'), 'bad'); return; }
      F.book = { kind: 'tally', name: files.map(function (f) { return f.name; }).join(', '), M: M, banks: banks, pick: banks[0].name, co: M.company };
      bookPick();
    }).catch(function () { setBusy(''); NS.toast(t('rf.readfail', { f: files[0].name }), 'bad'); });
  }
  function readBusy(files) {
    return Promise.all(files.map(function (f) { return f.arrayBuffer(); })).then(function (bufs) {
      var B = NSBusy.combine(bufs.map(function (b) { return NSBusy.read(new Uint8Array(b)); })), banks = R.busyBanks(B, NSBusy);
      if (!banks.length) { setBusy(''); NS.toast(t('rf.nobank'), 'bad'); return; }
      F.book = { kind: 'busy', name: files.map(function (f) { return f.name; }).join(', '), B: B, banks: banks, pick: banks[0].name };
      bookPick();
    }).catch(function () { setBusy(''); NS.toast(t('rf.readfail', { f: files[0].name }), 'bad'); });
  }
  function bookPick() {
    var b = F.book, L = b.kind === 'tally' ? R.ledgerTally(b.M, b.pick) : R.ledgerBusy(b.B, b.pick, NSBusy);
    b.R = L; F.opening = null; F.keep = []; F.no = []; F.old = {};
    recalc();
  }
  function bookSheet(rows, name, map, header, swap) {
    var L = R.ledgerRows(rows, map ? { map: map, row: header, swap: swap } : { swap: swap, layouts: layouts() });
    F.book = { kind: 'sheet', name: name, rows: rows, map: L.map || map || {}, header: L.map ? L.header : header || 0, swap: swap, R: L, sig: L.sig || NSTpl.sig((rows[header || 0]) || []) };
    F.opening = null; F.keep = []; F.no = []; F.old = {};
    recalc();
  }
  function layouts() { try { return JSON.parse(localStorage.getItem(LKEY) || '{}'); } catch (e) { return {}; } }
  function remember() {
    var b = F.book; if (!b || b.kind !== 'sheet' || !b.rows[b.header]) return;
    var s = NSTpl.sig(b.rows[b.header]); if (!s) return;
    try { var L = layouts(); L[s] = { kind: 'bankbook', map: b.map }; localStorage.setItem(LKEY, JSON.stringify(L)); } catch (e) {}
  }

  /* ---------- the work ---------- */
  function opening() { return F.opening != null ? F.opening : F.book && F.book.R ? F.book.R.opening : null; }
  function recalc() {
    RES = null;
    if (!F.bank || !F.book || !F.bank.lines.length || !F.book.R) { setBusy(''); draw(); return; }
    var big = F.bank.lines.length + F.book.R.lines.length > 1500;
    if (big) setBusy(t('rf.matching', { n: F.bank.lines.length + F.book.R.lines.length }));
    setTimeout(function () { RES = work(); setBusy(''); draw(); }, big ? 30 : 0);
  }
  function work() {
    var from = F.from, to = F.to, look = from ? new Date(Date.parse(from + 'T00:00:00Z') - Math.max(F.days, 3) * 864e5).toISOString().slice(0, 10) : '';
    var bank = F.bank.lines.filter(function (l) { return (!from || l.date >= from) && (!to || l.date <= to); });
    var book = F.book.R.lines.filter(function (b) { return (!to || b.date <= to) && (!look || b.date >= look); });
    var M = R.match(bank, book, { days: F.days, tol: F.tol, group: F.group, keep: F.keep, no: F.no });
    var old = M.onlyBook.filter(function (b) { return from && b.date < from; }), out = M.onlyBook.filter(function (b) { return !from || b.date >= from || F.old[b.id]; });
    var op = opening(), bookBal = R.bookBalance({ opening: op, lines: F.book.R.lines }, to);
    var noOpen = op == null && !F.book.R.lines.some(function (l) { return l.bal != null; });
    return { bank: bank, book: book, M: M, old: old, out: out, R: R.brs(bookBal, M, F.bal, out), noOpen: noOpen,
      bankOf: index(bank, 'i'), bookOf: index(book, 'id') };
  }
  function index(a, k) { var o = {}; a.forEach(function (x) { o[x[k]] = x; }); return o; }

  /* ---------- screen ---------- */
  function setBusy(s) { busy = s; var b = pane && $('[data-rf-busy]', pane); if (b) { b.textContent = s; b.hidden = !s; } }
  function html() {
    return '<div class="pane-hd"><h2>' + esc(t('rf.title')) + '</h2><div class="quick"><button type="button" class="btn" data-rf-sample>' + esc(t('rf.sample')) + '</button>' +
      '<button type="button" class="btn" data-rf-dl>' + esc(t('rf.dlsample')) + '</button>' + (F.bank || F.book ? '<button type="button" class="btn danger" data-rf-reset>' + esc(t('rf.reset')) + '</button>' : '') + '</div></div>' +
      '<p class="sb-note">' + esc(t('rf.privacy')) + '</p>' +
      '<p class="rf-busy" role="status" data-rf-busy' + (busy ? '' : ' hidden') + '>' + esc(busy) + '</p>' +
      '<div class="rf-drops">' + bankBox() + bookBox() + '</div>' + (RES ? result() : F.bank && F.book ? '' : steps());
  }
  function steps() { return '<ol class="br-steps rf-steps"><li>' + esc(t('rf.s1')) + '</li><li>' + esc(t('rf.s2')) + '</li><li>' + esc(t('rf.s3')) + '</li></ol>'; }
  function drop(kind, title, hint, accept, multi, body) {
    return '<section class="rf-drop' + (body ? ' has' : '') + '" data-drop="' + kind + '"><h3>' + esc(title) + '</h3><p class="hint">' + esc(hint) + '</p>' +
      '<p><label class="btn' + (body ? '' : ' primary') + '" for="rf-' + kind + '">' + esc(t(body ? 'rf.other' : 'rf.choose')) + '</label> <span class="soft rf-or">' + esc(t('rf.ordrop')) + '</span>' +
      '<input type="file" id="rf-' + kind + '" class="sr" accept="' + accept + '"' + (multi ? ' multiple' : '') + '></p>' + (body || '') + '</section>';
  }
  function bankBox() {
    var B = F.bank, body = '';
    if (B) {
      body = '<p class="rf-ok"><b>' + esc(B.name) + '</b><br>' + (B.lines.length ? esc(t('rf.bankread', { n: B.lines.length, a: NS.fmtDate(B.lines[0].date), b: NS.fmtDate(B.lines[B.lines.length - 1].date) })) : '<span class="bad">' + esc(t('rf.nolines')) + '</span>') + '</p>' +
        (B.rows ? '<details class="rf-cols"' + (B.lines.length ? '' : ' open') + '><summary>' + esc(t('rf.cols')) + '</summary>' + cols('b', BCOLS, B.map, B.rows, B.header, 'br.c_') + '</details>' : '');
    }
    return drop('bank', t('rf.box1'), t('rf.box1h'), '.pdf,.csv,.txt,.xls,.xlsx,application/pdf,text/csv', false, body);
  }
  function bookBox() {
    var B = F.book, body = '';
    if (B && B.R) {
      var L = B.R, op = opening();
      body = '<p class="rf-ok"><b>' + esc(B.name) + '</b><br>' + (L.lines.length ? esc(t('rf.bookread', { n: L.lines.length, a: NS.fmtDate(L.lines[0].date), b: NS.fmtDate(L.lines[L.lines.length - 1].date) })) : '<span class="bad">' + esc(t('rf.nolines')) + '</span>') + '</p>' +
        (B.banks && B.banks.length > 1 ? '<div class="f"><label for="rf-pick">' + esc(t('rf.whichbank')) + '</label><select id="rf-pick">' + B.banks.map(function (x) { return '<option' + (x.name === B.pick ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select></div>' :
          B.banks ? '<p class="hint">' + esc(t('rf.bankacct', { b: B.pick })) + '</p>' : '') +
        '<div class="f"><label for="rf-open">' + esc(t('rf.opening')) + '</label><input id="rf-open" inputmode="decimal" value="' + esc(op == null ? '' : op) + '" placeholder="' + esc(t('rf.openph')) + '"></div>' +
        (L.skipped.length ? '<details class="rf-skip"><summary>' + esc(t('rf.skipped', { n: L.skipped.length })) + '</summary><ul>' + L.skipped.slice(0, 200).map(function (x) { return '<li>' + esc(t('rf.row', { r: x.row })) + ': ' + esc(t('rf.why_' + x.why)) + (x.text ? ' <span class="soft">' + esc(x.text) + '</span>' : '') + '</li>'; }).join('') + '</ul></details>' : '') +
        (B.kind === 'sheet' ? '<details class="rf-cols"' + (L.lines.length ? '' : ' open') + '><summary>' + esc(t('rf.cols')) + '</summary>' + cols('l', LCOLS, B.map, B.rows, B.header, 'rf.l_') +
          '<label class="chk"><input type="checkbox" data-rf-swap' + (B.swap ? ' checked' : '') + '> ' + esc(t('rf.swap')) + '</label></details>' : '');
    } else if (B) body = '<p class="soft">' + esc(B.name) + '</p>';
    return drop('book', t('rf.box2'), t('rf.box2h'), '.xls,.xlsx,.csv,.txt,.xml,.dat', true, body);
  }
  function cols(p, list, M, rows, header, lab) {
    var n = Math.max.apply(null, [1].concat(rows.slice(0, 60).map(function (r) { return r.length; }))), hdr = rows[header] || [];
    var opt = function (k) { return '<option value="">—</option>' + Array.apply(null, Array(n)).map(function (_, i) { return '<option value="' + i + '"' + (M[k] === i ? ' selected' : '') + '>' + esc((i + 1) + (hdr[i] ? ': ' + String(hdr[i]).slice(0, 24) : '')) + '</option>'; }).join(''); };
    return '<p class="hint">' + esc(t('rf.colsh')) + '</p><div class="fg br-map"><div class="f"><label for="rf-' + p + '-hdr">' + esc(t('rf.hdrrow')) + '</label><input type="number" min="1" id="rf-' + p + '-hdr" data-hdr="' + p + '" value="' + (header + 1) + '"></div>' +
      list.map(function (k) { return '<div class="f"><label for="rf-' + p + '-' + k + '">' + esc(t(lab + k)) + '</label><select id="rf-' + p + '-' + k + '" data-col="' + p + '|' + k + '">' + opt(k) + '</select></div>'; }).join('') + '</div>';
  }
  function bankName(l) { return (l.desc || '—') + (l.ref ? ' · ' + l.ref : ''); }
  function bookName(b) { return [b.party, b.vtype && b.vtype + (b.vno ? ' ' + b.vno : ''), b.ref, b.narr].filter(Boolean).join(' · ') || '—'; }
  function guess(l) {
    var d = String(l.desc || '').toLowerCase();
    if (l.dr) return /charge|chgs|fee|gst on|sms|commission|min bal|ledger fol|amc/.test(d) ? 'rf.g_chg' : /interest|int\.|int /.test(d) ? 'rf.g_int' : /return|rtn|bounce|dishon/.test(d) ? 'rf.g_ret' : /ach|nach|emi|ecs|si /.test(d) ? 'rf.g_auto' : 'rf.g_dr';
    return /interest|int\.pd|int\.cr|int /.test(d) ? 'rf.g_intc' : /neft|rtgs|imps|upi|trf|transfer|cms/.test(d) ? 'rf.g_direct' : /return|rev/.test(d) ? 'rf.g_rev' : 'rf.g_cr';
  }
  function more(kind, total) { var shown = (F.pg[kind] || 1) * PAGE; return total > shown ? '<p><button type="button" class="btn sm" data-more="' + kind + '">' + esc(t('rf.more', { n: Math.min(PAGE, total - shown), m: total - shown })) + '</button></p>' : ''; }
  function cut(kind, a) { return a.slice(0, (F.pg[kind] || 1) * PAGE); }
  function result() {
    var X = RES, M = X.M, B = X.R, single = M.pairs.filter(function (p) { return p.how !== 'group'; }), groups = M.pairs.filter(function (p) { return p.how === 'group'; });
    var ok = B.diff != null && Math.abs(B.diff) < 0.005;
    var setup = '<h3>' + esc(t('rf.settings')) + '</h3><div class="sb-period"><div class="f"><label for="rf-from">' + esc(t('sb.from')) + '</label><input type="date" id="rf-from" value="' + esc(F.from) + '"></div>' +
      '<div class="f"><label for="rf-to">' + esc(t('sb.to')) + '</label><input type="date" id="rf-to" value="' + esc(F.to) + '"></div>' +
      '<div class="f"><label for="rf-bal">' + esc(t('br.bankbal', { d: NS.fmtDate(F.to) })) + '</label><input id="rf-bal" inputmode="decimal" value="' + esc(F.bal == null ? '' : F.bal) + '"></div>' +
      '<div class="f"><label for="rf-days">' + esc(t('br.tol')) + '</label><input id="rf-days" type="number" min="0" max="60" value="' + F.days + '"></div>' +
      '<div class="f"><label for="rf-tol">' + esc(t('rf.tolamt')) + '</label><input id="rf-tol" inputmode="decimal" value="' + F.tol + '"></div></div>' +
      '<label class="chk"><input type="checkbox" data-rf-group' + (F.group ? ' checked' : '') + '> ' + esc(t('rf.groupok')) + '</label>' +
      (X.noOpen ? '<p class="sb-note bad">' + esc(t('rf.needopen')) + '</p>' : '');
    var tiles = '<div class="tiles"><div class="tile"><span>' + esc(t('br.matched')) + '</span><b>' + single.length + '</b></div>' +
      '<a class="tile' + (groups.length ? ' warn' : '') + '" href="#rf-groups"><span>' + esc(t('rf.groups')) + '</span><b>' + groups.length + '</b></a>' +
      '<a class="tile' + (M.onlyBank.length ? ' warn' : '') + '" href="#rf-bank"><span>' + esc(t('br.onlybank')) + '</span><b>' + M.onlyBank.length + '</b></a>' +
      '<a class="tile' + (X.out.length ? ' warn' : '') + '" href="#rf-book"><span>' + esc(t('br.onlybook')) + '</span><b>' + X.out.length + '</b></a>' +
      '<div class="tile' + (B.diff == null ? '' : ok ? ' ok' : ' neg') + '"><span>' + esc(t('br.diff')) + '</span><b>' + (B.diff == null ? '—' : money(B.diff)) + '</b></div></div>';
    var brs = '<h3>' + esc(t('br.brs', { d: NS.fmtDate(F.to) })) + '</h3><div class="tbl-wrap"><table class="tbl br-brs"><tbody>' +
      row(t('br.r_book'), B.book, 1) + row('+ ' + t('br.r_issued'), B.issued) + row('− ' + t('br.r_dep'), B.deposited) + row('+ ' + t('br.r_cr'), B.credits) + row('− ' + t('br.r_dr'), B.debits) +
      (B.adj ? row((B.adj > 0 ? '+ ' : '− ') + t('rf.r_adj'), Math.abs(B.adj)) : '') +
      row(t('br.r_should'), B.shouldBe, 1) + (B.bank == null ? '' : row(t('br.r_bank'), B.bank, 1) + row(t('br.diff'), B.diff, 1, ok ? 'ok' : 'bad')) + '</tbody></table></div>' +
      '<p class="sb-note">' + esc(B.bank == null ? t('br.needbal') : ok ? t('br.ok') : t('rf.notok')) + '</p>';
    var gl = '<h3 id="rf-groups">' + esc(t('rf.groups')) + ' (' + groups.length + ')</h3><p class="hint">' + esc(t('rf.groupsh')) + '</p>' + (groups.length ? pairTable(cut('g', groups), true) + more('g', groups.length) : '<p class="sb-empty">' + esc(t('br.none')) + '</p>');
    var bank = '<h3 id="rf-bank">' + esc(t('br.onlybank')) + ' (' + M.onlyBank.length + ')</h3><p class="hint">' + esc(t('rf.onlybankh')) + '</p>' +
      (M.onlyBank.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + esc(t('br.date')) + '</th><th class="l">' + esc(t('br.details')) + '</th><th class="n">' + esc(t('br.wd')) + '</th><th class="n">' + esc(t('br.dep')) + '</th><th class="l">' + esc(t('rf.likely')) + '</th><th></th></tr></thead><tbody>' +
        cut('b', M.onlyBank).map(function (l) { return '<tr><td>' + NS.fmtDate(l.date) + '</td><td class="l">' + esc(bankName(l)) + '</td><td class="n">' + (l.dr ? money(l.dr, false) : '') + '</td><td class="n">' + (l.cr ? money(l.cr, false) : '') + '</td><td class="l soft">' + esc(t(guess(l))) + '</td><td><button type="button" class="btn sm" data-hand="b|' + l.i + '">' + esc(t('rf.hand')) + '</button></td></tr>'; }).join('') +
        '</tbody></table></div>' + more('b', M.onlyBank.length) : '<p class="sb-empty">' + esc(t('br.none')) + '</p>');
    var book = '<h3 id="rf-book">' + esc(t('br.onlybook')) + ' (' + X.out.length + ')</h3><p class="hint">' + esc(t('rf.onlybookh')) + '</p>' +
      (X.out.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>' + esc(t('br.date')) + '</th><th class="l">' + esc(t('br.record')) + '</th><th class="n">' + esc(t('br.in')) + '</th><th class="n">' + esc(t('br.out')) + '</th><th class="l">' + esc(t('br.state')) + '</th><th></th></tr></thead><tbody>' +
        cut('k', X.out).map(function (b) { return '<tr><td>' + NS.fmtDate(b.date) + '</td><td class="l">' + esc(bookName(b)) + '</td><td class="n">' + (b.inn ? money(b.inn, false) : '') + '</td><td class="n">' + (b.out ? money(b.out, false) : '') + '</td><td class="l soft">' + esc(t(b.out ? 'rf.p_iss' : 'rf.p_dep')) + '</td><td><button type="button" class="btn sm" data-hand="k|' + esc(b.id) + '">' + esc(t('rf.hand')) + '</button></td></tr>'; }).join('') +
        '</tbody></table></div>' + more('k', X.out.length) : '<p class="sb-empty">' + esc(t('br.none')) + '</p>');
    var old = X.old.length ? '<details class="rf-old"><summary>' + esc(t('rf.old', { n: X.old.length, d: NS.fmtDate(F.from) })) + '</summary><p class="hint">' + esc(t('rf.oldh')) + '</p><div class="tbl-wrap"><table class="tbl"><tbody>' +
      X.old.map(function (b) { return '<tr><td><label class="chk"><input type="checkbox" data-old="' + esc(b.id) + '"' + (F.old[b.id] ? ' checked' : '') + '> ' + esc(t('rf.stillout')) + '</label></td><td>' + NS.fmtDate(b.date) + '</td><td class="l">' + esc(bookName(b)) + '</td><td class="n">' + money(b.inn || b.out, false) + ' ' + esc(t(b.inn ? 'br.crs' : 'br.drs')) + '</td></tr>'; }).join('') + '</tbody></table></div></details>' : '';
    var paired = '<details class="br-pairs"><summary>' + esc(t('br.matched')) + ' (' + single.length + ')</summary>' + (single.length ? pairTable(cut('p', single), false) + more('p', single.length) : '') + '</details>';
    return setup + tiles + brs + gl + bank + book + old + paired +
      '<div class="btns"><button type="button" class="btn primary" data-rf-print>' + esc(t('sb.print')) + '</button><button type="button" class="btn" data-rf-pdf>' + esc(t('sb.pdf')) + '</button><button type="button" class="btn" data-rf-xl>' + esc(t('rf.excel')) + '</button></div>' +
      '<p class="hint">' + esc(t('rf.nosave')) + '</p><div class="sb-print">' + sheet() + '</div>';
  }
  function row(label, v, strong, cls) { return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><th scope="row" class="l">' + (strong ? '<b>' + esc(label) + '</b>' : esc(label)) + '</th><td class="n">' + (strong ? '<b>' + money(v, false) + '</b>' : money(v, false)) + '</td></tr>'; }
  function pairTable(list, grp) {
    return '<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="l">' + esc(t('rf.inbank')) + '</th><th class="l">' + esc(t('rf.inbooks')) + '</th><th class="n">' + esc(t('br.amt')) + '</th><th></th></tr></thead><tbody>' +
      list.map(function (p) {
        var bs = p.bank.map(function (i) { return RES.bankOf[i]; }), ks = p.book.map(function (id) { return RES.bookOf[id]; }), amt = bs.reduce(function (a, l) { return a + (l.cr || l.dr); }, 0);
        return '<tr><td class="l">' + bs.map(function (l) { return esc(NS.fmtDate(l.date) + ' · ' + bankName(l) + (bs.length > 1 ? ' · ' + money(l.cr || l.dr, false) : '')); }).join('<br>') + '</td>' +
          '<td class="l">' + ks.map(function (b) { return esc(NS.fmtDate(b.date) + ' · ' + bookName(b) + (ks.length > 1 ? ' · ' + money(b.inn || b.out, false) : '')); }).join('<br>') + '</td>' +
          '<td class="n">' + money(amt, false) + ' ' + esc(t(bs[0] && bs[0].cr ? 'br.crs' : 'br.drs')) + (p.diff ? '<br><span class="bad">' + esc(t('rf.diffof', { a: money(p.diff, false) })) + '</span>' : '') + (p.how === 'ref' ? '<br><span class="soft">' + esc(t('rf.byref')) + '</span>' : '') + '</td>' +
          '<td><button type="button" class="btn sm" data-unpair="' + esc(JSON.stringify([p.bank, p.book])) + '">' + esc(t('br.unmatch')) + '</button></td></tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* English print sheet */
  function sheet() {
    var X = RES, B = X.R, M = X.M;
    function tr(l, v, s) { return '<tr' + (s ? ' class="b"' : '') + '><td>' + esc(l) + '</td><td class="n">' + money(v, false) + '</td></tr>'; }
    var acct = F.book.pick || '';
    return '<div class="stsheet" data-sheet><div class="st-hd"><div><h3>Bank reconciliation statement</h3><div class="soft">' + esc(acct ? acct + ' · ' : '') + 'as on ' + NS.fmtDate(F.to) + '</div></div>' +
      '<div class="r soft">Bank statement: ' + esc(F.bank.name) + '<br>Books: ' + esc(F.book.name) + '</div></div>' +
      '<table class="tbl"><tbody>' + tr('Balance as per books', B.book, 1) + tr('Add: cheques issued but not yet presented', B.issued) + tr('Less: cheques and cash deposited but not yet credited', B.deposited) +
      tr('Add: credits in the bank not yet in the books', B.credits) + tr('Less: debits in the bank not yet in the books', B.debits) + (B.adj ? tr((B.adj > 0 ? 'Add' : 'Less') + ': differences in matched amounts', Math.abs(B.adj)) : '') +
      tr('Balance as per bank statement (worked out)', B.shouldBe, 1) + (B.bank == null ? '' : tr('Balance as per bank statement', B.bank, 1) + tr('Difference', B.diff, 1)) + '</tbody></table>' +
      (X.out.length ? '<h4>In the books, not in the bank statement</h4><table class="tbl"><thead><tr><th>Date</th><th>Entry</th><th class="n">Received</th><th class="n">Paid</th></tr></thead><tbody>' +
        X.out.map(function (b) { return '<tr><td>' + NS.fmtDate(b.date) + '</td><td>' + esc(bookName(b)) + '</td><td class="n">' + (b.inn ? money(b.inn, false) : '') + '</td><td class="n">' + (b.out ? money(b.out, false) : '') + '</td></tr>'; }).join('') + '</tbody></table>' : '') +
      (M.onlyBank.length ? '<h4>In the bank statement, not in the books</h4><table class="tbl"><thead><tr><th>Date</th><th>Details</th><th class="n">Withdrawal</th><th class="n">Deposit</th></tr></thead><tbody>' +
        M.onlyBank.map(function (l) { return '<tr><td>' + NS.fmtDate(l.date) + '</td><td>' + esc(bankName(l)) + '</td><td class="n">' + (l.dr ? money(l.dr, false) : '') + '</td><td class="n">' + (l.cr ? money(l.cr, false) : '') + '</td></tr>'; }).join('') + '</tbody></table>' : '') +
      NS.creditLine('st-ft') + '</div>';
  }
  function excel() {
    var X = RES, B = X.R, M = X.M, n = function (v) { return v == null ? '' : v; };
    var brsRows = [['Bank reconciliation statement as on ' + F.to, 'Amount'], ['Balance as per books', B.book], ['Add: cheques issued but not yet presented', B.issued], ['Less: cheques and cash deposited but not yet credited', B.deposited],
      ['Add: credits in the bank not yet in the books', B.credits], ['Less: debits in the bank not yet in the books', B.debits], ['Add / less: differences in matched amounts', B.adj], ['Balance as per bank statement (worked out)', B.shouldBe], ['Balance as per bank statement', n(B.bank)], ['Difference', n(B.diff)]];
    var head = ['Date', 'Particulars', 'Voucher', 'Reference', 'Narration', 'Received', 'Paid'];
    function bk(b) { return [b.date, b.party, [b.vtype, b.vno].filter(Boolean).join(' '), b.ref, b.narr, b.inn || '', b.out || '']; }
    var blob = NS.xlsx.write([['Reconciliation', brsRows, [52, 16]],
      ['Only in the books', [head].concat(X.out.map(bk))],
      ['Only in the bank', [['Date', 'Details', 'Reference', 'Withdrawal', 'Deposit', 'Likely reason']].concat(M.onlyBank.map(function (l) { return [l.date, l.desc, l.ref, l.dr || '', l.cr || '', NS.t(guess(l))]; }))],
      ['Matched', [['Bank dates', 'Bank details', 'Book dates', 'Book entries', 'Amount', 'How', 'Difference']].concat(M.pairs.map(function (p) {
        var bs = p.bank.map(function (i) { return X.bankOf[i]; }), ks = p.book.map(function (id) { return X.bookOf[id]; });
        return [bs.map(function (l) { return l.date; }).join(', '), bs.map(bankName).join(' | '), ks.map(function (b) { return b.date; }).join(', '), ks.map(bookName).join(' | '), bs.reduce(function (a, l) { return a + (l.cr || l.dr); }, 0), p.how, p.diff || ''];
      }))]]);
    var a = document.createElement('a'), u = URL.createObjectURL(blob);
    a.href = u; a.download = 'bank-reconciliation-' + (F.to || 'statement') + '.xlsx'; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
  }

  /* matching by hand: tick one or more entries on the other side */
  function hand(side, id) {
    var X = RES, M = X.M, me = side === 'b' ? X.bankOf[id] : X.bookOf[id]; if (!me) return;
    var inn = side === 'b' ? !!me.cr : !!me.inn, amt = side === 'b' ? me.cr || me.dr : me.inn || me.out, d0 = Date.parse(me.date);
    var other = side === 'b' ? X.out.concat(X.old).filter(function (b) { return !!b.inn === inn; }) : M.onlyBank.filter(function (l) { return !!l.cr === inn; });
    other = other.map(function (o) { var a = side === 'b' ? o.inn || o.out : o.cr || o.dr; return { o: o, a: a, s: Math.abs(a - amt) * 1e4 + Math.abs(Date.parse(o.date) - d0) / 864e5 }; }).sort(function (a, b) { return a.s - b.s; }).slice(0, 300);
    var f = NSB.dialog(t('rf.hand'), '<p class="hint">' + esc(NS.fmtDate(me.date) + ' · ' + (side === 'b' ? bankName(me) : bookName(me)) + ' · ' + money(amt)) + '</p><p class="hint">' + esc(t('rf.handh')) + '</p>' +
      (other.length ? '<div class="rf-hand">' + other.map(function (o, i) { return '<label class="chk"><input type="checkbox" value="' + i + '"> ' + esc(NS.fmtDate(o.o.date) + ' · ' + (side === 'b' ? bookName(o.o) : bankName(o.o)) + ' · ' + money(o.a, false)) + '</label>'; }).join('') + '</div>' : '<p class="sb-empty">' + esc(t('br.none')) + '</p>') +
      '<p class="rf-sum" aria-live="polite"></p><div class="btns"><button class="btn primary">' + esc(t('rf.matchthese')) + '</button><button type="button" class="btn" onclick="this.closest(\'dialog\').close()">' + esc(t('sb.cancel')) + '</button></div>');
    function sum() { var s = 0; $$('input:checked', f).forEach(function (c) { s += other[+c.value].a; }); $('.rf-sum', f).textContent = t('rf.handsum', { a: money(s, false), d: money(NS.r2(amt - s), false) }); }
    $$('input[type=checkbox]', f).forEach(function (c) { c.addEventListener('change', sum); }); sum();
    f.onsubmit = function (e) {
      e.preventDefault();
      var picked = $$('input:checked', f).map(function (c) { return other[+c.value].o; }); if (!picked.length) return;
      var bank = side === 'b' ? [me.i] : picked.map(function (l) { return l.i; }), book = side === 'b' ? picked.map(function (b) { return b.id; }) : [me.id];
      F.keep.push([bank, book]);
      F.no = F.no.filter(function (p) { return !(bank.indexOf(p[0]) >= 0 && book.indexOf(p[1]) >= 0); });
      picked.concat([me]).forEach(function (x) { if (x.id && F.old.hasOwnProperty(x.id)) delete F.old[x.id]; });
      NSB.closeDialog(); recalc();
    };
  }

  /* ---------- sample files ---------- */
  function sample() {
    var S = R.sample(); F = fresh();
    bankSet(clean(S.bank), t('rf.samplebank'));
    bookSheet(clean(S.book), t('rf.samplebook'), null, 0, false);
    NS.toast(t('rf.sampleon'));
  }
  function dlSample() {
    var S = R.sample(), cell = function (v) { v = String(v == null ? '' : v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    [['sample-bank-statement.csv', S.bank], ['sample-bank-ledger-tally-style.csv', S.book]].forEach(function (x, i) {
      setTimeout(function () { NSB.csv(x[0], x[1]); }, i * 600);
    });
  }

  /* ---------- wiring ---------- */
  function draw() {
    if (!pane || !pane.isConnected) return;
    var y = window.scrollY;
    pane.innerHTML = html(); wire(); window.scrollTo(0, y);
  }
  function num(v) { return NS.r2(NS.num(v)); }
  function wire() {
    var P = pane;
    var fb = $('#rf-bank', P), fk = $('#rf-book', P);
    if (fb) fb.addEventListener('change', function () { if (fb.files[0]) readBank(fb.files[0]); fb.value = ''; });
    if (fk) fk.addEventListener('change', function () { if (fk.files.length) readBook(fk.files); fk.value = ''; });
    $$('[data-drop]', P).forEach(function (z) {
      ['dragenter', 'dragover'].forEach(function (ev) { z.addEventListener(ev, function (e) { e.preventDefault(); z.classList.add('over'); }); });
      ['dragleave', 'drop'].forEach(function (ev) { z.addEventListener(ev, function () { z.classList.remove('over'); }); });
      z.addEventListener('drop', function (e) { e.preventDefault(); var fs = e.dataTransfer && e.dataTransfer.files; if (!fs || !fs.length) return; if (z.getAttribute('data-drop') === 'bank') readBank(fs[0]); else readBook(fs); });
    });
    var sm = $('[data-rf-sample]', P); if (sm) sm.addEventListener('click', sample);
    var dl = $('[data-rf-dl]', P); if (dl) dl.addEventListener('click', dlSample);
    var rs = $('[data-rf-reset]', P); if (rs) rs.addEventListener('click', function () { F = fresh(); RES = null; draw(); });
    var pk = $('#rf-pick', P); if (pk) pk.addEventListener('change', function () { F.book.pick = pk.value; bookPick(); });
    var op = $('#rf-open', P); if (op) op.addEventListener('change', function () { F.opening = op.value.trim() === '' ? null : num(op.value); recalc(); });
    var sw = $('[data-rf-swap]', P); if (sw) sw.addEventListener('change', function () { var b = F.book; bookSheet(b.rows, b.name, b.map, b.header, sw.checked); });
    $$('[data-col]', P).forEach(function (s) { s.addEventListener('change', function () {
      var p = s.getAttribute('data-col').split('|'), v = s.value === '' ? null : +s.value;
      if (p[0] === 'b') { var m = Object.assign({}, F.bank.map); m[p[1]] = v; bankSet(F.bank.rows, F.bank.name, m, F.bank.header); }
      else { var b = F.book, n = Object.assign({}, b.map); n[p[1]] = v; if (v == null) delete n[p[1]]; bookSheet(b.rows, b.name, n, b.header, b.swap); remember(); }
    }); });
    $$('[data-hdr]', P).forEach(function (s) { s.addEventListener('change', function () {
      var h = Math.max(0, (parseInt(s.value, 10) || 1) - 1);
      if (s.getAttribute('data-hdr') === 'b') bankSet(F.bank.rows, F.bank.name, F.bank.map, h);
      else { var b = F.book, L = NSTpl.layoutOf('bankbook', b.rows.slice(h, h + 1)); bookSheet(b.rows, b.name, L ? L.map : b.map, h, b.swap); remember(); }
    }); });
    function val(id, fn) { var x = $(id, P); if (x) x.addEventListener('change', function () { fn(x.value); recalc(); }); }
    val('#rf-from', function (v) { F.from = v; }); val('#rf-to', function (v) { F.to = v; });
    val('#rf-bal', function (v) { F.bal = v.trim() === '' ? null : num(v); });
    val('#rf-days', function (v) { F.days = Math.max(0, Math.min(60, parseInt(v, 10) || 0)); });
    val('#rf-tol', function (v) { F.tol = Math.max(0, Math.min(10000, num(v))); });
    var gr = $('[data-rf-group]', P); if (gr) gr.addEventListener('change', function () { F.group = gr.checked; recalc(); });
    $$('[data-old]', P).forEach(function (c) { c.addEventListener('change', function () { if (c.checked) F.old[c.getAttribute('data-old')] = 1; else delete F.old[c.getAttribute('data-old')]; recalc(); }); });
    $$('[data-more]', P).forEach(function (b) { b.addEventListener('click', function () { var k = b.getAttribute('data-more'); F.pg[k] = (F.pg[k] || 1) + 1; draw(); }); });
    $$('[data-hand]', P).forEach(function (b) { b.addEventListener('click', function () { var p = b.getAttribute('data-hand').split('|'); hand(p[0], p[0] === 'b' ? +p[1] : p[1]); }); });
    $$('[data-unpair]', P).forEach(function (b) { b.addEventListener('click', function () {
      var p = JSON.parse(b.getAttribute('data-unpair')), bank = p[0], book = p[1];
      F.keep = F.keep.filter(function (k) { return JSON.stringify([[].concat(k[0]), [].concat(k[1])]) !== JSON.stringify([bank, book]); });
      bank.forEach(function (i) { book.forEach(function (id) { F.no.push([i, id]); }); });
      recalc();
    }); });
    var pr = $('[data-rf-print]', P), pdf = $('[data-rf-pdf]', P), xl = $('[data-rf-xl]', P);
    if (pr) pr.addEventListener('click', function () { window.print(); });
    if (pdf) pdf.addEventListener('click', function () { NS.sharePdf([$('[data-sheet]', P)], 'bank-reconciliation-' + F.to, 'a4', 'Bank reconciliation ' + F.to, 'Bank reconciliation ' + F.to); });
    if (xl) xl.addEventListener('click', excel);
  }

  window.NSBRFiles = {
    show: function (p) { pane = p; pane.innerHTML = html(); wire(); },
    has: function () { return !!(F.bank || F.book); }
  };
})();
