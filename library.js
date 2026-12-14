/* Document Library (library.html), for the board and admins.
   Documents have versions, approvals (approvers, how many must approve, due date, reminders),
   an owner and a "review by" date with reminder emails, and can be published to Marina Documents.
   Who sees what is enforced by the database (075_document_library.sql): the board sees everything;
   admins who aren't on the board never get "Board only" documents, their files or their history. */
(function () {
  var D = window.MemberData, sb = null, me = null, mySlip = null;
  var docs = [], people = [], openId = null, showNew = false;
  var TZ = 'America/New_York';
  var CATS = [
    ['bylaws', 'Bylaws'], ['rules', 'Rules & Regulations'], ['policies', 'Policies'], ['financials', 'Financials'],
    ['insurance', 'Insurance'], ['permits', 'Permits'], ['contracts', 'Contracts'], ['forms', 'Forms'],
    ['minutes', 'Minutes'], ['plans', 'Plans & Projects'], ['other', 'Other']
  ];
  // Marina Documents sections a library document can be published to.
  var PUB_CATS = [['bylaws', 'Bylaws'], ['rules', 'Rules & Regulations'], ['financials', 'Financials'], ['permits', 'Permits'],
    ['insurance', 'Insurance'], ['forms', 'Forms'], ['other', 'Other']];
  var PUB_DEFAULT = { bylaws: 'bylaws', rules: 'rules', policies: 'rules', financials: 'financials', insurance: 'insurance', permits: 'permits', forms: 'forms' };
  var STATUS = { draft: 'Draft', in_review: 'In review', approved: 'Approved', archived: 'Archived' };
  var RULES = { all: 'Everyone must approve', majority: 'A majority must approve', one: 'Any one approver is enough' };
  var DECISION = { approved: 'Approved', changes: 'Asked for changes', rejected: 'Rejected' };
  var HIST = {
    created: 'Added', version: 'New version', visibility: 'Visibility changed', review_by: 'Review date', owner: 'Owner',
    approvers: 'Approvers', review_started: 'Sent for approval', review_restarted: 'Review restarted', review_cancelled: 'Review cancelled',
    response_approved: 'Approved', response_changes: 'Asked for changes', response_rejected: 'Rejected', approved: 'Approved by the approvers',
    confirmed: 'Confirmed still current', archived: 'Archived', unarchived: 'Unarchived', published: 'Published', unpublished: 'Unpublished',
    reminder_added: 'Reminder added', reminder_removed: 'Reminder removed'
  };
  var WHO = { owner: 'the owner', pending: 'approvers who haven’t responded', approvers: 'all approvers', board: 'the whole board' };

  // A reminder in plain words, e.g. "7 days before the review-by date at 9:00 AM, then every 7 days (up to 8 times), to the owner".
  function describeReminder(r) {
    var when;
    if (r.anchor === 'date') when = 'On ' + D.fmtDay(r.on_date);
    else {
      var what = r.anchor === 'review_by' ? 'the review-by date' : 'the approval due date', n = Math.abs(r.offset_days);
      if (!n) when = 'On ' + what;
      else {
        var weeks = n % 7 === 0, k = weeks ? n / 7 : n;
        when = k + ' ' + (weeks ? 'week' : 'day') + (k === 1 ? '' : 's') + (r.offset_days < 0 ? ' before ' : ' after ') + what;
      }
    }
    var t = String(r.send_time || '09:00').slice(0, 5).split(':'), h = +t[0];
    when += ' at ' + ((h + 11) % 12 + 1) + ':' + t[1] + (h < 12 ? ' AM' : ' PM');
    if (r.repeat_days) when += ', then every ' + (r.repeat_days === 1 ? 'day' : r.repeat_days + ' days') + ' (up to ' + r.repeat_max + ' times)';
    var who = (r.recipients || []).map(function (x) { return x.indexOf('slip:') === 0 ? personName(x.slice(5)) : WHO[x] || x; });
    return when + ', to ' + (who.length > 1 ? who.slice(0, -1).join(', ') + ' and ' + who[who.length - 1] : who[0]);
  }

  // Compare two versions: Word (.docx) and plain text files.
  var mammothLoading = null;
  function loadMammoth() {
    if (window.mammoth) return Promise.resolve();
    if (!mammothLoading) mammothLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';
      s.onload = resolve;
      s.onerror = function () { mammothLoading = null; reject(new Error('Couldn’t load the Word reader. Check your internet connection.')); };
      document.head.appendChild(s);
    });
    return mammothLoading;
  }
  function canCompare(v) { return /\.(docx|txt|csv|md)$/i.test(v.file_name || ''); }
  function versionText(v) {
    return sb.storage.from('library').download(v.storage_path).then(function (r) {
      if (r.error) throw new Error('Couldn’t read version ' + v.version + ': ' + r.error.message);
      if (/\.docx$/i.test(v.file_name)) {
        return loadMammoth().then(function () { return r.data.arrayBuffer(); })
          .then(function (buf) { return window.mammoth.extractRawText({ arrayBuffer: buf }); }).then(function (x) { return x.value; });
      }
      return r.data.text();
    });
  }
  // Longest-common-subsequence diff of two token lists -> [['=', tok], ['-', tok], ['+', tok], ...].
  function lcsDiff(a, b) {
    var n = a.length, m = b.length, i, j;
    if (n * m > 4000000) return a.map(function (x) { return ['-', x]; }).concat(b.map(function (x) { return ['+', x]; }));
    var dp = []; for (i = 0; i <= n; i++) { dp.push(new Uint32Array(m + 1)); }
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    var out = []; i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push(['=', a[i]]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', a[i++]]);
      else out.push(['+', b[j++]]);
    }
    while (i < n) out.push(['-', a[i++]]);
    while (j < m) out.push(['+', b[j++]]);
    return out;
  }
  // Paragraphs first; changed paragraphs are compared word by word.
  function compareHtml(oldText, newText) {
    var paras = function (t) { return t.replace(/\r/g, '').split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean); };
    var ops = lcsDiff(paras(oldText), paras(newText)), html = '', changes = 0, k = 0;
    function words(p) { return p.split(/(\s+)/).filter(function (x) { return x !== ''; }); }
    while (k < ops.length) {
      if (ops[k][0] === '=') { html += '<p class="cmp-same">' + esc(ops[k][1]) + '</p>'; k++; continue; }
      var del = [], add = [];
      while (k < ops.length && ops[k][0] !== '=') { (ops[k][0] === '-' ? del : add).push(ops[k][1]); k++; }
      changes++;
      var pairs = Math.min(del.length, add.length), x;
      for (x = 0; x < pairs; x++) {
        // Join runs of the same kind, so "6 every day." is one highlight, not one per word.
        var runs = [];
        lcsDiff(words(del[x]), words(add[x])).forEach(function (o) {
          var last = runs[runs.length - 1];
          if (last && (last[0] === o[0] || (/^\s+$/.test(o[1]) && last[0] !== '='))) last[1] += o[1]; else runs.push([o[0], o[1]]);
        });
        html += '<p class="cmp-changed">' + runs.map(function (o) {
          return o[0] === '=' ? esc(o[1]) : o[0] === '-' ? '<del>' + esc(o[1]) + '</del>' : '<ins>' + esc(o[1]) + '</ins>';
        }).join('') + '</p>';
      }
      for (x = pairs; x < del.length; x++) html += '<p class="cmp-changed"><del>' + esc(del[x]) + '</del></p>';
      for (x = pairs; x < add.length; x++) html += '<p class="cmp-changed"><ins>' + esc(add[x]) + '</ins></p>';
    }
    return { html: html, changes: changes };
  }

  function $(id) { return document.getElementById(id); }
  function esc(s) { return D.esc(s == null ? '' : s); }
  function catLabel(c) { for (var i = 0; i < CATS.length; i++) if (CATS[i][0] === c) return CATS[i][1]; return c; }
  function today() { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()); }
  function addMonths(ymd, n) {
    var p = ymd.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, +p[2]));
    return d.toISOString().slice(0, 10);
  }
  function daysUntil(ymd) {
    var a = today().split('-'), b = ymd.split('-');
    return Math.round((Date.UTC(+b[0], +b[1] - 1, +b[2]) - Date.UTC(+a[0], +a[1] - 1, +a[2])) / 86400000);
  }
  function personName(slip) {
    for (var i = 0; i < people.length; i++) if (people[i].slip === slip) return people[i].name;
    return slip ? 'Slip ' + slip : '';
  }
  function showErr(el, msg) { el.textContent = msg || ''; el.hidden = !msg; }
  function fail(el) { return function (e) { showErr(el, (e && e.message) || 'Something went wrong. Please try again.'); }; }
  function rpc(name, args) {
    return sb.rpc(name, args).then(function (r) { if (r.error) throw new Error(r.error.message); return r.data; });
  }
  function invoke(payload) {
    return sb.functions.invoke('library', { body: payload }).then(function (r) {
      if (r.error) {
        var ctx = r.error.context;
        if (ctx && typeof ctx.json === 'function') {
          return ctx.json().then(function (b) { throw new Error(b.error || r.error.message); }, function () { throw new Error(r.error.message); });
        }
        throw new Error(r.error.message);
      }
      return r.data;
    });
  }
  function parseDays(s) {
    var out = [];
    String(s || '').split(/[\s,;]+/).forEach(function (x) {
      if (/^\d{1,3}$/.test(x) && out.indexOf(+x) === -1) out.push(+x);
    });
    return out.sort(function (a, b) { return b - a; }).slice(0, 8);
  }
  function safeName(n) { return String(n || 'document').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120); }

  document.addEventListener('DOMContentLoaded', function () {
    MemberAuth.getClient().then(function (client) {
      sb = client;
      return sb.auth.getSession();
    }).then(function (r) {
      if (!r.data.session) {
        $('libStatus').innerHTML = '<p style="margin:0">Please log in with your slip to use the Document Library.</p>' +
          '<div class="portal-actions"><button type="button" class="btn btn-gold" id="libLogin">Marina Login</button></div>';
        $('libLogin').addEventListener('click', function () { MemberAuth.openLogin('login'); });
        return;
      }
      return Promise.all([rpc('board_status'), rpc('lib_my_slip')]).then(function (res) {
        me = res[0] || {}; mySlip = res[1];
        if (!me.is_board && !me.is_admin) {
          $('libStatus').innerHTML = '<p style="margin:0">The Document Library is for the Board of Directors and marina admins.</p>';
          return;
        }
        $('libStatus').hidden = true;
        $('libBody').hidden = false;
        $('libSeeNote').textContent = me.is_board
          ? 'As a board member you see every document, including board-only ones.'
          : 'You see the documents shared with admins. Board-only documents aren’t shown to admins.';
        MemberAuth.track('view_library');
        setupList();
        setupNew();
        var m = /[?&]doc=([0-9a-f-]{36})/i.exec(location.search);
        if (m) openId = m[1];
        return rpc('lib_people').then(function (p) { people = p || []; return load(); });
      });
    }).catch(function (e) {
      $('libStatus').hidden = false;
      $('libStatus').innerHTML = '<p style="margin:0">Something went wrong loading the Document Library: ' + esc(e && e.message) + '</p>';
    });
    window.addEventListener('popstate', function () {
      var m = /[?&]doc=([0-9a-f-]{36})/i.exec(location.search);
      openId = m ? m[1] : null;
      render();
    });
  });

  function load() {
    return sb.from('lib_docs')
      .select('*, lib_versions(*), lib_approvers(*), lib_history(*), lib_reminders(*), lib_responses(*)')
      .order('updated_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw new Error(r.error.message);
        docs = r.data || [];
        docs.forEach(function (d) {
          d.lib_versions.sort(function (a, b) { return b.version - a.version; });
          d.lib_history.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
          d.lib_responses.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
          d.lib_reminders.sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
        });
        render();
      });
  }

  function byId(id) { for (var i = 0; i < docs.length; i++) if (docs[i].id === id) return docs[i]; return null; }
  function myApproval(d) {
    for (var i = 0; i < d.lib_approvers.length; i++) if (d.lib_approvers[i].slip === mySlip) return d.lib_approvers[i];
    return null;
  }
  function waitingOnMe(d) { var a = myApproval(d); return d.status === 'in_review' && a && !a.decision; }
  function reviewState(d) {
    if (!d.review_by || d.status === 'archived') return null;
    var n = daysUntil(d.review_by);
    return n < 0 ? 'overdue' : n <= 30 ? 'soon' : 'ok';
  }

  function go(id) {
    openId = id;
    history.pushState(null, '', id ? location.pathname + '?doc=' + id : location.pathname);
    render();
    window.scrollTo({ top: $('libBody').offsetTop - 20, behavior: 'smooth' });
  }

  function render() {
    var d = openId && byId(openId);
    if (openId && !d) {
      $('libDetail').hidden = false;
      $('libDetail').innerHTML = '<div class="portal-card"><p style="margin:0">That document doesn’t exist, or you can’t see it.</p>' +
        '<div class="portal-actions"><button type="button" class="btn btn-outline" data-back>&larr; All documents</button></div></div>';
      $('libListWrap').hidden = true;
      return;
    }
    $('libDetail').hidden = !d;
    $('libListWrap').hidden = !!d;
    if (d) renderDetail(d); else renderList();
  }

  /* ---------- list ---------- */

  function setupList() {
    $('libCat').innerHTML += CATS.map(function (c) { return '<option value="' + c[0] + '">' + esc(c[1]) + '</option>'; }).join('');
    ['libSearch', 'libFilter', 'libCat'].forEach(function (id) { $(id).addEventListener('input', renderList); });
    $('libList').addEventListener('click', function (e) {
      var row = e.target.closest('[data-open]');
      if (row) go(row.getAttribute('data-open'));
    });
    $('libList').addEventListener('keydown', function (e) {
      var row = e.target.closest('[data-open]');
      if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(row.getAttribute('data-open')); }
    });
    $('libDetail').addEventListener('click', function (e) { if (e.target.closest('[data-back]')) go(null); });
  }

  function renderList() {
    var q = $('libSearch').value.trim().toLowerCase(), f = $('libFilter').value, c = $('libCat').value;
    var mine = docs.filter(waitingOnMe).length;
    var opt = $('libFilter').querySelector('option[value="mine"]');
    opt.textContent = 'Waiting for my approval' + (mine ? ' (' + mine + ')' : '');
    var list = docs.filter(function (d) {
      if (c && d.category !== c) return false;
      if (q && (d.title + ' ' + d.description).toLowerCase().indexOf(q) === -1) return false;
      if (f === 'archived') return d.status === 'archived';
      if (d.status === 'archived') return false;
      if (f === 'mine') return waitingOnMe(d);
      if (f === 'due') { var s = reviewState(d); return s === 'overdue' || s === 'soon'; }
      if (f === 'owned') return (d.owner_slip || d.created_by_slip) === mySlip;
      if (f === 'active') return true;
      return d.status === f;
    });
    list.sort(function (a, b) {
      var wa = waitingOnMe(a) ? 0 : 1, wb = waitingOnMe(b) ? 0 : 1;
      if (wa !== wb) return wa - wb;
      return a.title.localeCompare(b.title);
    });
    if (!docs.length) {
      $('libList').innerHTML = '<p class="note" style="margin:0">No documents yet. Click <strong>+ Add a Document</strong> to upload the first one.</p>';
      return;
    }
    if (!list.length) { $('libList').innerHTML = '<p class="note" style="margin:0">No documents match.</p>'; return; }
    $('libList').innerHTML = '<div class="lib-list">' + list.map(function (d) {
      var rs = reviewState(d), a = myApproval(d);
      return '<div class="lib-row' + (waitingOnMe(d) ? ' lib-todo' : '') + '" data-open="' + d.id + '" tabindex="0" role="link">' +
        '<div class="lib-row-main"><strong>' + esc(d.title) + '</strong>' +
          '<div class="note">' + esc(catLabel(d.category)) + ' &middot; v' + d.current_version +
            (d.owner_slip ? ' &middot; Owner: ' + esc(personName(d.owner_slip)) : '') +
            (d.published_document_id ? ' &middot; Published' : '') + '</div></div>' +
        '<div class="lib-row-tags">' +
          (d.visibility === 'board' ? '<span class="lib-tag lib-board">Board only</span>' : '') +
          '<span class="lib-tag lib-st-' + d.status + '">' + STATUS[d.status] + '</span>' +
          (waitingOnMe(d) ? '<span class="lib-tag lib-you">Needs your approval</span>' : a && a.decision && d.status === 'in_review' ? '<span class="lib-tag">You: ' + esc(DECISION[a.decision]) + '</span>' : '') +
          (rs === 'overdue' ? '<span class="lib-tag lib-overdue">Review overdue</span>' : rs === 'soon' ? '<span class="lib-tag lib-soon">Review by ' + esc(D.fmtDay(d.review_by)) + '</span>' : '') +
        '</div></div>';
    }).join('') + '</div>';
  }

  /* ---------- new document ---------- */

  function ownerOptions(sel, visibility, current) {
    var list = people.filter(function (p) { return p.is_board || (visibility !== 'board' && p.is_admin); });
    sel.innerHTML = '<option value="">No one (whoever added it)</option>' + list.map(function (p) {
      return '<option value="' + esc(p.slip) + '"' + (p.slip === current ? ' selected' : '') + '>' + esc(p.name) + (p.is_board ? ' (board)' : ' (admin)') + '</option>';
    }).join('');
  }

  function setupNew() {
    $('lnCat').innerHTML = CATS.map(function (c) { return '<option value="' + c[0] + '">' + esc(c[1]) + '</option>'; }).join('');
    $('lnVisBox').hidden = !me.is_board;
    $('lnVisAdmin').hidden = !!me.is_board;
    $('libNewBtn').addEventListener('click', function () {
      $('libNewForm').reset();
      ownerOptions($('lnOwner'), me.is_board ? 'board' : 'board_admins', mySlip);
      showErr($('lnError'), '');
      $('libNewForm').hidden = false;
      $('libNewForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('lnTitle').focus();
    });
    $('lnCancel').addEventListener('click', function () { $('libNewForm').hidden = true; });
    document.querySelectorAll('input[name="lnVis"]').forEach(function (r) {
      r.addEventListener('change', function () { ownerOptions($('lnOwner'), r.value, $('lnOwner').value || mySlip); });
    });
    $('libNewForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var vis = me.is_board ? (document.querySelector('input[name="lnVis"]:checked') || {}).value : 'board_admins';
      var file = $('lnFile').files[0];
      if (!vis) return showErr($('lnError'), 'Choose who can see it: Board only, or Board and admins.');
      if (!file) return showErr($('lnError'), 'Choose the file to upload.');
      if (file.size > 50 * 1024 * 1024) return showErr($('lnError'), 'That file is over 50 MB.');
      showErr($('lnError'), '');
      $('lnSave').disabled = true; $('lnSave').textContent = 'Uploading…';
      var row = {
        title: $('lnTitle').value.trim(), category: $('lnCat').value, description: $('lnDesc').value.trim(),
        visibility: vis, owner_slip: $('lnOwner').value || null,
        effective_date: $('lnEffective').value || null, review_by: $('lnReviewBy').value || null
      };
      var newId = null;
      sb.from('lib_docs').insert(row).select('id').single().then(function (r) {
        if (r.error) throw new Error(r.error.message);
        newId = r.data.id;
        return uploadVersion(newId, file, $('lnNote').value);
      }).then(function () {
        $('libNewForm').hidden = true;
        return load().then(function () { go(newId); });
      }).catch(function (err) {
        // Don't leave an empty document behind if the file didn't make it.
        if (newId) sb.from('lib_docs').delete().eq('id', newId).then(function () {}, function () {});
        fail($('lnError'))(err);
      }).then(function () { $('lnSave').disabled = false; $('lnSave').textContent = 'Upload'; });
    });
  }

  function uploadVersion(docId, file, note, keep) {
    var path = docId + '/' + Date.now() + '-' + safeName(file.name);
    return sb.storage.from('library').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false }).then(function (r) {
      if (r.error) throw new Error('The upload failed: ' + r.error.message);
      return sb.rpc('lib_add_version', { p_doc: docId, p_path: path, p_name: file.name, p_mime: file.type || '', p_size: file.size, p_note: note || '', p_keep_approvals: !!keep });
    }).then(function (r) {
      if (r.error) {
        sb.storage.from('library').remove([path]);
        throw new Error(r.error.message);
      }
      return r.data;
    });
  }

  /* ---------- one document ---------- */

  function renderDetail(d) {
    var canAdminDelete = !me.is_board && d.created_as === 'admin' && d.created_by_slip === mySlip;
    var a = myApproval(d), rs = reviewState(d);
    var allowed = people.filter(function (p) { return p.is_board || (d.visibility === 'board_admins' && p.is_admin); });
    var chosen = {}; d.lib_approvers.forEach(function (x) { chosen[x.slip] = x; });
    var approvedN = d.lib_approvers.filter(function (x) { return x.decision === 'approved'; }).length;
    function prevOf(v) { for (var i = 0; i < d.lib_versions.length; i++) if (d.lib_versions[i].version < v.version) return d.lib_versions[i]; return null; }
    var locked = d.status === 'archived';

    var html = '<div class="portal-card lib-detail">' +
      '<p style="margin:0 0 10px"><button type="button" class="btn-sm" data-back>&larr; All documents</button></p>' +
      '<div class="lib-detail-head"><h3 style="margin:0">' + esc(d.title) + '</h3><div class="lib-row-tags">' +
        (d.visibility === 'board' ? '<span class="lib-tag lib-board">Board only</span>' : '<span class="lib-tag">Board and admins</span>') +
        '<span class="lib-tag lib-st-' + d.status + '">' + STATUS[d.status] + '</span>' +
        (d.published_document_id ? '<span class="lib-tag lib-st-approved">Published</span>' : '') + '</div></div>' +
      (d.description ? '<p style="margin:8px 0 0;white-space:pre-wrap">' + esc(d.description) + '</p>' : '') +
      '<dl class="portal-details lib-facts">' +
        '<dt>Category</dt><dd>' + esc(catLabel(d.category)) + '</dd>' +
        '<dt>Owner</dt><dd>' + esc(d.owner_slip ? personName(d.owner_slip) : 'No one named (reminders go to ' + (d.created_by_name || 'whoever added it') + ')') + '</dd>' +
        '<dt>Effective</dt><dd>' + (d.effective_date ? esc(D.fmtDay(d.effective_date)) : '<span class="note">Not set</span>') + '</dd>' +
        '<dt>Review by</dt><dd>' + (d.review_by ? esc(D.fmtDay(d.review_by)) + (rs === 'overdue' ? ' <span class="lib-tag lib-overdue">Overdue</span>' : rs === 'soon' ? ' <span class="lib-tag lib-soon">Coming up</span>' : '') : '<span class="note">Not set</span>') + '</dd>' +
        '<dt>Added by</dt><dd>' + esc(d.created_by_name || '') + ' &middot; ' + esc(D.fmtWhen(d.created_at)) + '</dd>' +
      '</dl>' +
      '<div class="portal-actions"><button type="button" class="btn-sm" data-act="edit">Edit details</button></div>' +
      '<form class="admin-form lib-sub" id="ldEdit" hidden><div class="admin-grid">' +
        '<label class="full">Title<input type="text" id="leTitle" maxlength="200" required value="' + esc(d.title) + '"></label>' +
        '<label>Category<select id="leCat">' + CATS.map(function (c) { return '<option value="' + c[0] + '"' + (c[0] === d.category ? ' selected' : '') + '>' + esc(c[1]) + '</option>'; }).join('') + '</select></label>' +
        '<label>Owner<select id="leOwner"></select></label>' +
        '<label class="full">Description<textarea id="leDesc" rows="3" maxlength="2000">' + esc(d.description) + '</textarea></label>' +
        (me.is_board ? '<label>Who can see it<select id="leVis"><option value="board"' + (d.visibility === 'board' ? ' selected' : '') + '>Board only</option>' +
          '<option value="board_admins"' + (d.visibility === 'board_admins' ? ' selected' : '') + '>Board and admins</option></select></label>' : '') +
        '<label>Effective date<input type="date" id="leEffective" value="' + esc(d.effective_date || '') + '"></label>' +
        '<label>Review by<input type="date" id="leReviewBy" value="' + esc(d.review_by || '') + '"></label>' +
      '</div><div class="member-login-error" id="leError" hidden></div>' +
      '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Save</button><button type="button" class="btn-sm" data-act="edit">Cancel</button></div></form>' +
    '</div>';

    // Waiting for my approval: put that first.
    if (waitingOnMe(d)) {
      html += '<div class="portal-card lib-respond"><h3>Your approval</h3>' +
        '<p class="note" style="margin:-4px 0 10px">Open version ' + d.current_version + ' below, then respond.' + (d.review_due ? ' Due ' + esc(D.fmtDay(d.review_due)) + '.' : '') + '</p>' +
        '<form class="admin-form" id="ldRespond"><label class="full">Comment (needed if you ask for changes or reject)<textarea id="lrComment" rows="3" maxlength="4000"></textarea></label>' +
        '<label class="full">Your marked-up copy (optional) &mdash; e.g. the Word file with your Track Changes. It\u2019s attached to your response and doesn\u2019t replace the document.<input type="file" id="lrMarkup"></label>' +
        '<div class="member-login-error" id="lrError" hidden></div>' +
        '<div class="portal-actions"><button type="button" class="btn-sm btn-primary-sm" data-respond="approved">Approve</button>' +
        '<button type="button" class="btn-sm" data-respond="changes">Ask for changes</button>' +
        '<button type="button" class="btn-sm btn-danger" data-respond="rejected">Reject</button></div></form></div>';
    }

    // Versions
    html += '<div class="portal-card"><h3>Versions</h3>' +
      (d.lib_versions.length ? '<div class="admin-table-wrap"><table class="admin-table"><tbody>' + d.lib_versions.map(function (v) {
        return '<tr><td><strong>v' + v.version + '</strong>' + (v.version === d.approved_version ? ' <span class="lib-tag lib-st-approved">Approved</span>' : '') + '</td>' +
          '<td>' + esc(v.file_name) + (v.note ? '<div class="note">' + esc(v.note) + '</div>' : '') + '</td>' +
          '<td class="note">' + esc(v.uploaded_by_name || '') + '<br>' + esc(D.fmtWhen(v.uploaded_at)) + '</td>' +
          '<td class="lib-vbtns"><button type="button" class="btn-sm btn-primary-sm" data-file="' + esc(v.storage_path) + '">Open</button>' +
            (v.version > 1 && canCompare(v) && prevOf(v) && canCompare(prevOf(v)) ? '<button type="button" class="btn-sm" data-compare="' + v.version + '">Compare with v' + prevOf(v).version + '</button>' : '') + '</td></tr>' +
          (v.kept_approvals ? '<tr class="lib-vnote"><td></td><td colspan="3" class="note">Small fix: approvals were kept.</td></tr>' : '');
      }).join('') + '</tbody></table></div>' : '<p class="note">No file yet.</p>') +
      '<div class="lib-compare" id="ldCompare" hidden></div>' +
      (locked ? '' : '<form class="admin-form lib-sub" id="ldVersion"><div class="admin-grid">' +
        '<label>Upload a new version<input type="file" id="lvFile" required></label>' +
        '<label>What changed (optional)<input type="text" id="lvNote" maxlength="1000"></label></div>' +
        (d.status === 'in_review' || d.status === 'approved' ? '<fieldset class="lib-vis lib-kind"><legend>What kind of change is this?</legend>' +
          '<label class="check"><input type="radio" name="lvKind" value="small"> <span><strong>Small fix</strong> &mdash; keep the approvals given so far' + (d.status === 'approved' ? ' (it stays approved)' : '') + ', and email the approvers what changed</span></label>' +
          '<label class="check"><input type="radio" name="lvKind" value="big"> <span><strong>Big change</strong> &mdash; ' + (d.status === 'approved' ? 'it needs approving again' : 'everyone must approve again') + '</span></label></fieldset>' : '') +
        '<div class="member-login-error" id="lvError" hidden></div>' +
        '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm" id="lvSave">Upload version ' + (d.current_version + 1) + '</button></div></form>') +
      '</div>';

    // Approval
    html += '<div class="portal-card"><h3>Approval</h3>';
    if (d.status === 'in_review') {
      html += '<p style="margin:0 0 8px"><strong>' + approvedN + ' of ' + d.lib_approvers.length + '</strong> approved version ' + d.current_version +
        ' &middot; ' + esc(RULES[d.approval_rule]) + (d.review_due ? ' &middot; due ' + esc(D.fmtDay(d.review_due)) : '') + '</p>';
    } else if (d.status === 'approved') {
      html += '<p style="margin:0 0 8px">Version ' + d.approved_version + ' was approved ' + esc(D.fmtWhen(d.approved_at)) + '.</p>';
    }
    if (d.lib_approvers.length) {
      html += '<ul class="lib-approvers">' + d.lib_approvers.map(function (x) {
        var older = x.decision && x.decided_version < d.current_version;
        var st = x.decision ? DECISION[x.decision] + ' version ' + x.decided_version + (older ? ' <span class="lib-tag lib-soon">Changed since</span>' : '') + ' &middot; ' + esc(D.fmtWhen(x.decided_at))
                            : d.status === 'in_review' ? 'Waiting' + (x.notified_at ? '' : ' (not emailed yet)') : '';
        return '<li class="lib-ap-' + (x.decision || 'waiting') + '"><strong>' + esc(x.name || personName(x.slip)) + '</strong>' +
          (st ? ' &mdash; <span class="note">' + st + '</span>' : '') +
          (x.comment ? '<div class="lib-comment">' + esc(x.comment) + '</div>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    if (d.lib_responses.length) {
      html += '<details class="lib-sub"' + (d.lib_responses.some(function (r) { return r.markup_path; }) ? ' open' : '') + '><summary class="btn-sm">All responses and marked-up copies (' + d.lib_responses.length + ')</summary>' +
        '<ul class="lib-history">' + d.lib_responses.map(function (r) {
          return '<li><span class="note">' + esc(D.fmtWhen(r.at)) + '</span> &middot; <strong>' + esc(r.name || personName(r.slip)) + '</strong> ' +
            esc(DECISION[r.decision].toLowerCase()) + ' version ' + r.version +
            (r.comment ? '<div class="lib-comment">' + esc(r.comment) + '</div>' : '') +
            (r.markup_path ? '<div style="margin-top:6px"><button type="button" class="btn-sm btn-primary-sm" data-file="' + esc(r.markup_path) + '">Open marked-up copy</button> <span class="note">' + esc(r.markup_name) + '</span></div>' : '') + '</li>';
        }).join('') + '</ul></details>';
    }
    if (!locked) {
      html += '<details class="lib-sub"' + (d.lib_approvers.length ? '' : ' open') + '><summary class="btn-sm">' + (d.lib_approvers.length ? 'Change approvers or due date' : 'Choose approvers') + '</summary>' +
        '<form class="admin-form" id="ldReview"><div class="admin-grid">' +
          '<div class="full lib-checks"><span class="an-label">Approvers</span>' + allowed.map(function (p) {
            return '<label class="check"><input type="checkbox" value="' + esc(p.slip) + '"' + (chosen[p.slip] ? ' checked' : '') + '> ' + esc(p.name) + ' <span class="note">' + (p.is_board ? 'board' : 'admin') + '</span></label>';
          }).join('') + (d.visibility === 'board' ? '<p class="note full" style="margin:4px 0 0">Only board members can approve a board-only document.</p>' : '') + '</div>' +
          '<label>How many must approve<select id="lrRule">' + Object.keys(RULES).map(function (k) { return '<option value="' + k + '"' + (k === d.approval_rule ? ' selected' : '') + '>' + RULES[k] + '</option>'; }).join('') + '</select></label>' +
          '<label>Due date (optional)<input type="date" id="lrDue" value="' + esc(d.review_due || '') + '"></label>' +
        '</div><div class="member-login-error" id="lrSetError" hidden></div>' +
        '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Save</button></div></form></details>';
      html += '<div class="member-login-error" id="laError" hidden></div><div class="member-login-note" id="laDone" hidden></div><div class="portal-actions">' +
        (d.status !== 'in_review' ? '<button type="button" class="btn btn-gold" data-act="start"' + (d.lib_approvers.length && d.current_version ? '' : ' disabled title="Choose approvers first"') + '>' +
          (d.status === 'approved' ? 'Send for approval again' : 'Send for approval') + '</button>' : '') +
        (d.status === 'in_review' ? '<button type="button" class="btn-sm" data-act="nudge">Email approvers who haven’t been asked</button>' +
          '<button type="button" class="btn-sm btn-danger" data-act="cancel">Cancel the review</button>' : '') +
        '</div>';
    }
    html += '</div>';

    // Keeping it current
    if (!locked) {
      var next = addMonths(d.review_by && d.review_by > today() ? d.review_by : today(), 12);
      html += '<div class="portal-card"><h3>Keeping it current</h3>' +
        '<p class="note" style="margin:-4px 0 10px">' + (d.review_by
          ? 'Review by ' + esc(D.fmtDay(d.review_by)) + '. Confirming it&rsquo;s still current moves the date, and reminders start over for the new date.'
          : 'Set a review-by date (Edit details) so reminders can go out when it&rsquo;s time to update this document.') + '</p>' +
        '<form class="admin-form" id="ldConfirm"><div class="admin-grid"><label>Still current? Next review on<input type="date" id="lcNext" value="' + next + '"></label></div>' +
        '<div class="member-login-error" id="lcError" hidden></div>' +
        '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Mark as still current</button></div></form></div>';
    }

    // Reminders
    html += '<div class="portal-card"><h3>Reminders</h3>' +
      '<p class="note" style="margin:-4px 0 10px">Reminder emails for this document. Add as many as you like; each one picks when, who and how often. Approval reminders stop once the review is over or the person has responded; review-by reminders stop when the review-by date moves or the document is archived.</p>' +
      (d.lib_reminders.length ? '<ul class="lib-reminders">' + d.lib_reminders.map(function (r) {
        var off = (r.anchor === 'review_by' && !d.review_by) || (r.anchor === 'review_due' && (!d.review_due || d.status !== 'in_review'));
        return '<li' + (off ? ' class="lib-rem-off"' : '') + '><div><strong>' + esc(describeReminder(r)) + '</strong>' +
          (r.message ? '<div class="lib-comment">' + esc(r.message) + '</div>' : '') +
          (off ? '<div class="note">Not active now: ' + (r.anchor === 'review_by' ? 'no review-by date is set.' : !d.review_due ? 'no approval due date is set.' : 'the document isn’t out for approval.') + '</div>' : '') +
          '</div>' + (locked ? '' : '<button type="button" class="btn-sm btn-danger" data-del-rem="' + r.id + '" aria-label="Remove this reminder">Remove</button>') + '</li>';
      }).join('') + '</ul>' : '<p class="note">No reminders.</p>') +
      (locked ? '' : '<details class="lib-sub"><summary class="btn-sm">+ Add a reminder</summary>' +
        '<form class="admin-form" id="ldRem"><div class="admin-grid">' +
          '<label>When<select id="rmAnchor"><option value="review_by">Around the review-by date</option><option value="review_due">Around the approval due date</option><option value="date">On a specific date</option></select></label>' +
          '<div class="lib-when" id="rmRel"><input type="number" id="rmN" min="0" max="400" value="7" aria-label="How many">' +
            '<select id="rmUnit" aria-label="Days or weeks"><option value="1">days</option><option value="7">weeks</option></select>' +
            '<select id="rmDir" aria-label="Before, after or on"><option value="-1">before</option><option value="1">after</option><option value="0">on the day</option></select></div>' +
          '<label id="rmDateWrap" hidden>Date<input type="date" id="rmDate"></label>' +
          '<label>Time (Eastern)<input type="time" id="rmTime" value="09:00" step="900"></label>' +
          '<div class="full lib-checks" id="rmWho"><span class="an-label">Who gets it</span>' +
            '<label class="check"><input type="checkbox" value="owner" checked> The owner</label>' +
            '<label class="check"><input type="checkbox" value="pending"> Approvers who haven’t responded</label>' +
            '<label class="check"><input type="checkbox" value="approvers"> All approvers</label>' +
            '<label class="check"><input type="checkbox" value="board"> The whole board</label>' +
            '<span class="an-label" style="margin-top:6px">Or specific people</span>' +
            allowed.map(function (p) { return '<label class="check"><input type="checkbox" value="slip:' + esc(p.slip) + '"> ' + esc(p.name) + '</label>'; }).join('') +
          '</div>' +
          '<label>Repeat<select id="rmRepeat"><option value="">Once</option><option value="1">Every day</option><option value="3">Every 3 days</option><option value="7">Every week</option><option value="14">Every 2 weeks</option><option value="30">Every 30 days</option></select></label>' +
          '<label id="rmMaxWrap" hidden>Up to how many times<input type="number" id="rmMax" min="1" max="52" value="4"></label>' +
          '<label class="full">Message (optional)<textarea id="rmMsg" rows="2" maxlength="1000" placeholder="e.g. Please bring the signed copy to the next meeting."></textarea></label>' +
        '</div><div class="member-login-error" id="rmError" hidden></div>' +
        '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Add reminder</button></div></form></details>') +
      '<div class="member-login-error" id="rmDelError" hidden></div></div>';

    // Publish
    if (d.status === 'approved' || d.published_document_id) {
      var def = PUB_DEFAULT[d.category] || 'other';
      html += '<div class="portal-card"><h3>Marina Documents</h3>' +
        (d.published_document_id ? '<p style="margin:0 0 10px">This document is published in Marina Documents.' +
          (d.status === 'approved' && d.approved_version === d.current_version ? '' : ' The published copy is an earlier approved version.') + '</p>'
          : '<p class="note" style="margin:-4px 0 10px">Publish the approved version for slip owners (and the public, if you choose).' +
            (d.visibility === 'board' ? ' Once published, admins and members can see the published copy.' : '') + '</p>') +
        (d.status === 'approved' && d.approved_version === d.current_version ?
          '<form class="admin-form" id="ldPublish"><div class="admin-grid">' +
            '<label>Section<select id="lpCat">' + PUB_CATS.map(function (c) { return '<option value="' + c[0] + '"' + (c[0] === def ? ' selected' : '') + '>' + esc(c[1]) + '</option>'; }).join('') + '</select></label>' +
            '<label class="check" style="align-self:end"><input type="checkbox" id="lpPublic"> Also public on the website</label></div>' +
            '<div class="member-login-error" id="lpError" hidden></div>' +
            '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">' + (d.published_document_id ? 'Publish version ' + d.current_version + ' instead' : 'Publish') + '</button>' +
            (d.published_document_id ? '<button type="button" class="btn-sm btn-danger" data-act="unpublish">Remove from Marina Documents</button>' : '') + '</div></form>'
          : '<div class="member-login-error" id="lpError" hidden></div><div class="portal-actions"><button type="button" class="btn-sm btn-danger" data-act="unpublish">Remove from Marina Documents</button></div>') +
        '</div>';
    }

    // History
    html += '<div class="portal-card"><h3>History</h3><ul class="lib-history">' + d.lib_history.map(function (h) {
      return '<li><span class="note">' + esc(D.fmtWhen(h.at)) + '</span> &middot; <strong>' + esc(HIST[h.action] || h.action) + '</strong>' +
        (h.name ? ' by ' + esc(h.name) : '') + (h.detail ? ' &mdash; ' + esc(h.detail) : '') + '</li>';
    }).join('') + '</ul></div>';

    // Archive / delete
    html += '<div class="portal-card"><div class="member-login-error" id="lxError" hidden></div><div class="portal-actions" style="margin-top:0">' +
      '<button type="button" class="btn-sm" data-act="' + (locked ? 'unarchive' : 'archive') + '">' + (locked ? 'Unarchive' : 'Archive') + '</button>' +
      (me.is_board || canAdminDelete ? '<button type="button" class="btn-sm btn-danger" data-act="delete">Delete permanently</button>' : '') +
      '</div><p class="note" style="margin:8px 0 0">Archiving keeps the document and its history but stops reminders.' +
      (d.published_document_id ? ' Deleting doesn’t remove the published copy in Marina Documents.' : '') + '</p></div>';

    $('libDetail').innerHTML = html;
    if ($('leOwner')) ownerOptions($('leOwner'), d.visibility, d.owner_slip);
    wireDetail(d);
  }

  function wireDetail(d) {
    var root = $('libDetail');
    function after(p, errEl, done) {
      return p.then(function () { return load(); }).then(function () {
        var msg = typeof done === 'function' ? done() : done;
        if (msg && $('laDone')) { $('laDone').textContent = msg; $('laDone').hidden = false; }
      }).catch(fail(errEl));
    }

    root.onclick = function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      if (t.hasAttribute('data-file')) return openFile(t.getAttribute('data-file'), t);
      if (t.hasAttribute('data-respond')) {
        var dec = t.getAttribute('data-respond');
        if (dec === 'rejected' && !confirm('Reject "' + d.title + '"?')) return;
        var mk = $('lrMarkup').files[0], mkPath = null;
        if (mk && mk.size > 50 * 1024 * 1024) return showErr($('lrError'), 'That file is over 50 MB.');
        root.querySelectorAll('[data-respond]').forEach(function (b) { b.disabled = true; });
        var up = mk ? sb.storage.from('library').upload(mkPath = d.id + '/markup/' + (mySlip || 'x') + '-' + Date.now() + '-' + safeName(mk.name), mk,
          { contentType: mk.type || 'application/octet-stream', upsert: false }).then(function (r) { if (r.error) throw new Error('The upload failed: ' + r.error.message); })
          : Promise.resolve();
        return after(up.then(function () {
          return rpc('lib_respond', { p_doc: d.id, p_decision: dec, p_comment: $('lrComment').value,
            p_markup_path: mkPath, p_markup_name: mk ? mk.name : null, p_markup_mime: mk ? (mk.type || '') : null, p_markup_size: mk ? mk.size : null });
        }).catch(function (err) {
          if (mkPath) sb.storage.from('library').remove([mkPath]);
          throw err;
        }).then(function () {
          // Emails go out only on a rejection, a request for changes, or full approval.
          return invoke({ action: 'responded', doc_id: d.id }).catch(function () {});
        }), $('lrError'))
          .then(function () { root.querySelectorAll('[data-respond]').forEach(function (b) { b.disabled = false; }); });
      }
      if (t.hasAttribute('data-compare')) return showCompare(d, +t.getAttribute('data-compare'), t);
      if (t.hasAttribute('data-del-rem')) {
        if (!confirm('Remove this reminder?')) return;
        return after(rpc('lib_delete_reminder', { p_id: t.getAttribute('data-del-rem') }), $('rmDelError'));
      }
      var act = t.getAttribute('data-act');
      if (act === 'edit') { $('ldEdit').hidden = !$('ldEdit').hidden; return; }
      if (act === 'start') {
        t.disabled = true;
        return after(rpc('lib_start_review', { p_doc: d.id }).then(function () { return notify(d.id); }), $('laError'), noticeText);
      }
      if (act === 'nudge') {
        t.disabled = true;
        return after(notify(d.id), $('laError'), noticeText);
      }
      if (act === 'cancel') {
        if (!confirm('Cancel the review? Responses so far are cleared if you send it again.')) return;
        return after(rpc('lib_cancel_review', { p_doc: d.id }), $('laError'));
      }
      if (act === 'archive' || act === 'unarchive') return after(rpc('lib_archive', { p_doc: d.id, p_archive: act === 'archive' }), $('lxError'));
      if (act === 'unpublish') {
        if (!confirm('Remove "' + d.title + '" from Marina Documents? Members will no longer see it.')) return;
        return after(invoke({ action: 'unpublish', doc_id: d.id }), $('lpError'));
      }
      if (act === 'delete') {
        if (!confirm('Delete "' + d.title + '" and all ' + d.lib_versions.length + ' version(s) permanently? This can’t be undone.')) return;
        var paths = d.lib_versions.map(function (v) { return v.storage_path; })
          .concat(d.lib_responses.filter(function (r) { return r.markup_path; }).map(function (r) { return r.markup_path; }));
        return (paths.length ? sb.storage.from('library').remove(paths) : Promise.resolve({})).then(function (r) {
          if (r.error) throw new Error(r.error.message);
          return sb.from('lib_docs').delete().eq('id', d.id).select('id');
        }).then(function (r) {
          if (r.error) throw new Error(r.error.message);
          if (!r.data || !r.data.length) throw new Error('You can’t delete this document. A board member can.');
          return load().then(function () { go(null); });
        }).catch(fail($('lxError')));
      }
    };

    var f;
    if ((f = $('ldEdit'))) f.onsubmit = function (e) {
      e.preventDefault();
      var row = {
        title: $('leTitle').value.trim(), category: $('leCat').value, description: $('leDesc').value.trim(),
        owner_slip: $('leOwner').value || null, effective_date: $('leEffective').value || null,
        review_by: $('leReviewBy').value || null
      };
      if ($('leVis')) {
        row.visibility = $('leVis').value;
        if (row.visibility === 'board' && d.visibility !== 'board' &&
            !confirm('Make this document board only? Admins who aren’t on the board will no longer see it' +
                     (d.lib_approvers.some(function (x) { return !(people.filter(function (p) { return p.slip === x.slip && p.is_board; }).length); }) ? ', and admin approvers are removed' : '') + '.')) return;
      }
      after(sb.from('lib_docs').update(row).eq('id', d.id).select('id').then(function (r) {
        if (r.error) throw new Error(r.error.message);
        if (!r.data || !r.data.length) throw new Error('The change wasn’t saved. You may not be allowed to change this document.');
      }), $('leError'));
    };
    if ((f = $('ldVersion'))) f.onsubmit = function (e) {
      e.preventDefault();
      var file = $('lvFile').files[0];
      if (!file) return showErr($('lvError'), 'Choose the file to upload.');
      if (file.size > 50 * 1024 * 1024) return showErr($('lvError'), 'That file is over 50 MB.');
      var vf = e.target, wasReview = d.status === 'in_review', kindEl = vf.querySelector('input[name="lvKind"]:checked'), keep = !!kindEl && kindEl.value === 'small';
      if (vf.querySelector('input[name="lvKind"]') && !kindEl) return showErr($('lvError'), 'Choose whether this is a small fix or a big change.');
      $('lvSave').disabled = true; $('lvSave').textContent = 'Uploading…';
      after(uploadVersion(d.id, file, $('lvNote').value, keep).then(function () {
        if (keep) return invoke({ action: 'changed', doc_id: d.id }).then(function (r) {
          lastNotice = r.sent ? 'Emailed ' + r.sent + ' approver' + (r.sent === 1 ? '' : 's') + ' about the small fix.' : '';
        }, function () {}).then(function () {
          // If the small fix completed the approval, this sends the "Approved" email.
          return invoke({ action: 'responded', doc_id: d.id }).catch(function () {});
        });
        if (wasReview) return notify(d.id);
      }), $('lvError'), wasReview || keep ? noticeText : '').then(function () {
        if ($('lvSave')) { $('lvSave').disabled = false; $('lvSave').textContent = 'Upload version ' + (d.current_version + 1); }
      });
    };
    if ((f = $('ldReview'))) f.onsubmit = function (e) {
      e.preventDefault();
      var slips = Array.prototype.map.call(e.target.querySelectorAll('.lib-checks input:checked'), function (c) { return c.value; });
      var wasReview = d.status === 'in_review';
      after(rpc('lib_set_review', { p_doc: d.id, p_slips: slips, p_rule: $('lrRule').value, p_due: $('lrDue').value || null, p_reminders: null })
        .then(function () { if (wasReview) return notify(d.id); }), $('lrSetError'), wasReview ? noticeText : 'Saved.');
    };
    if ((f = $('ldRem'))) {
      var remForm = f;
      var syncRem = function () {
        var isDate = $('rmAnchor').value === 'date';
        $('rmRel').hidden = isDate; $('rmDateWrap').hidden = !isDate;
        var onDay = $('rmDir').value === '0';
        $('rmN').disabled = $('rmUnit').disabled = onDay;
        $('rmMaxWrap').hidden = !$('rmRepeat').value;
        if (!remForm.dataset.touched) {
          var due = $('rmAnchor').value === 'review_due';
          remForm.querySelector('#rmWho input[value="owner"]').checked = !due;
          remForm.querySelector('#rmWho input[value="pending"]').checked = due;
        }
      };
      ['rmAnchor', 'rmDir', 'rmRepeat'].forEach(function (id) { $(id).addEventListener('change', syncRem); });
      $('rmWho').addEventListener('change', function () { remForm.dataset.touched = '1'; });
      syncRem();
      remForm.onsubmit = function (e) {
        e.preventDefault();
        var anchor = $('rmAnchor').value, dir = +$('rmDir').value;
        var who = Array.prototype.map.call(remForm.querySelectorAll('#rmWho input:checked'), function (c) { return c.value; });
        if (!who.length) return showErr($('rmError'), 'Choose who gets the reminder.');
        if (anchor === 'date' && !$('rmDate').value) return showErr($('rmError'), 'Choose the date.');
        var n = Math.max(0, parseInt($('rmN').value, 10) || 0) * +$('rmUnit').value;
        if (anchor !== 'date' && dir !== 0 && n > 400) return showErr($('rmError'), 'That’s more than 400 days.');
        after(rpc('lib_add_reminder', {
          p_doc: d.id, p_anchor: anchor, p_offset: anchor === 'date' || dir === 0 ? 0 : dir * n,
          p_on_date: anchor === 'date' ? $('rmDate').value : null, p_time: $('rmTime').value || '09:00', p_recipients: who,
          p_repeat_days: $('rmRepeat').value ? +$('rmRepeat').value : null, p_repeat_max: $('rmRepeat').value ? (+$('rmMax').value || 4) : 1,
          p_message: $('rmMsg').value
        }), $('rmError'));
      };
    }
    if ((f = $('ldConfirm'))) f.onsubmit = function (e) {
      e.preventDefault();
      after(rpc('lib_confirm_current', { p_doc: d.id, p_next: $('lcNext').value || null }), $('lcError'));
    };
    if ((f = $('ldPublish'))) f.onsubmit = function (e) {
      e.preventDefault();
      var pub = $('lpPublic').checked;
      if (pub && !confirm('Publish "' + d.title + '" publicly? Anyone visiting the website will be able to open it.')) return;
      after(invoke({ action: 'publish', doc_id: d.id, category: $('lpCat').value, is_public: pub }), $('lpError'));
    };
  }

  function showCompare(d, version, btn) {
    var box = $('ldCompare'), nv = null, ov = null;
    d.lib_versions.forEach(function (v) { if (v.version === version) nv = v; else if (v.version < version && (!ov || v.version > ov.version)) ov = v; });
    if (!nv || !ov) return;
    btn.disabled = true;
    box.hidden = false;
    box.innerHTML = '<p class="note">Comparing version ' + ov.version + ' with version ' + nv.version + '…</p>';
    Promise.all([versionText(ov), versionText(nv)]).then(function (txt) {
      var c = compareHtml(txt[0], txt[1]);
      box.innerHTML = '<div class="lib-compare-head"><strong>Version ' + ov.version + ' &rarr; version ' + nv.version + '</strong> ' +
        '<span class="note">' + (c.changes ? c.changes + ' place' + (c.changes === 1 ? '' : 's') + ' changed: <ins>added text</ins> &middot; <del>removed text</del>' : 'No changes to the text.') + '</span>' +
        '<button type="button" class="btn-sm" data-close-compare>Close</button></div>' +
        '<label class="check lib-only-changes"><input type="checkbox" id="cmpOnly" checked> Show only what changed</label>' +
        '<div class="lib-compare-body only-changes">' + c.html + '</div>' +
        '<p class="note" style="margin:8px 0 0">This compares the words only; formatting changes don’t show.</p>';
      $('cmpOnly').onchange = function () { box.querySelector('.lib-compare-body').classList.toggle('only-changes', this.checked); };
      box.querySelector('[data-close-compare]').onclick = function () { box.hidden = true; };
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }).catch(function (e) {
      box.innerHTML = '<p class="member-login-error">' + esc(e.message || 'Couldn’t compare these versions.') + '</p>';
    }).then(function () { btn.disabled = false; });
  }

  var lastNotice = '';
  function noticeText() { return lastNotice; }
  function notify(id) {
    return invoke({ action: 'notify', doc_id: id }).then(function (r) {
      lastNotice = r.sent ? 'Emailed ' + r.sent + ' approver' + (r.sent === 1 ? '' : 's') + '.' : 'No one new to email.';
      if (r.noEmail && r.noEmail.length) lastNotice += ' Couldn’t email: ' + r.noEmail.map(personName).join(', ') + ' (no email address on file).';
    });
  }

  function openFile(path, btn) {
    var w = window.open('', '_blank');
    btn.disabled = true;
    sb.storage.from('library').createSignedUrl(path, 300).then(function (r) {
      btn.disabled = false;
      if (r.error || !r.data) { if (w) w.close(); alert('Couldn’t open the file: ' + (r.error ? r.error.message : 'unknown error')); return; }
      if (w) w.location = r.data.signedUrl; else location.href = r.data.signedUrl;
    });
  }
})();
