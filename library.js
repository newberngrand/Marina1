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
    confirmed: 'Confirmed still current', archived: 'Archived', unarchived: 'Unarchived', published: 'Published', unpublished: 'Unpublished'
  };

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
      .select('*, lib_versions(*), lib_approvers(*), lib_history(*)')
      .order('updated_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw new Error(r.error.message);
        docs = r.data || [];
        docs.forEach(function (d) {
          d.lib_versions.sort(function (a, b) { return b.version - a.version; });
          d.lib_history.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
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

  function uploadVersion(docId, file, note) {
    var path = docId + '/' + Date.now() + '-' + safeName(file.name);
    return sb.storage.from('library').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false }).then(function (r) {
      if (r.error) throw new Error('The upload failed: ' + r.error.message);
      return sb.rpc('lib_add_version', { p_doc: docId, p_path: path, p_name: file.name, p_mime: file.type || '', p_size: file.size, p_note: note || '' });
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
    var approvedN = d.lib_approvers.filter(function (x) { return x.decision === 'approved' && x.decided_version === d.current_version; }).length;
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
        '<label>Remind the owner this many days before review-by<input type="text" id="leUpdRem" value="' + esc((d.update_reminders || []).join(', ')) + '" placeholder="60, 30, 7, 0"></label>' +
      '</div><div class="member-login-error" id="leError" hidden></div>' +
      '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Save</button><button type="button" class="btn-sm" data-act="edit">Cancel</button></div></form>' +
    '</div>';

    // Waiting for my approval: put that first.
    if (waitingOnMe(d)) {
      html += '<div class="portal-card lib-respond"><h3>Your approval</h3>' +
        '<p class="note" style="margin:-4px 0 10px">Open version ' + d.current_version + ' below, then respond.' + (d.review_due ? ' Due ' + esc(D.fmtDay(d.review_due)) + '.' : '') + '</p>' +
        '<form class="admin-form" id="ldRespond"><label class="full">Comment (needed if you ask for changes or reject)<textarea id="lrComment" rows="3" maxlength="4000"></textarea></label>' +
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
          '<td><button type="button" class="btn-sm btn-primary-sm" data-file="' + esc(v.storage_path) + '">Open</button></td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="note">No file yet.</p>') +
      (locked ? '' : '<form class="admin-form lib-sub" id="ldVersion"><div class="admin-grid">' +
        '<label>Upload a new version<input type="file" id="lvFile" required></label>' +
        '<label>What changed (optional)<input type="text" id="lvNote" maxlength="1000"></label></div>' +
        (d.status === 'in_review' ? '<p class="note" style="margin:8px 0 0">The review restarts with the new version: approvers are asked again.</p>' : '') +
        (d.status === 'approved' ? '<p class="note" style="margin:8px 0 0">The new version will need approving again.</p>' : '') +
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
        var current = x.decided_version === d.current_version;
        var st = x.decision ? DECISION[x.decision] + (current ? '' : ' (an earlier version)') + ' &middot; ' + esc(D.fmtWhen(x.decided_at))
                            : d.status === 'in_review' ? 'Waiting' + (x.notified_at ? '' : ' (not emailed yet)') : '';
        return '<li class="lib-ap-' + (x.decision && current ? x.decision : 'waiting') + '"><strong>' + esc(x.name || personName(x.slip)) + '</strong>' +
          (st ? ' &mdash; <span class="note">' + st + '</span>' : '') +
          (x.comment && current ? '<div class="lib-comment">' + esc(x.comment) + '</div>' : '') + '</li>';
      }).join('') + '</ul>';
    }
    if (!locked) {
      html += '<details class="lib-sub"' + (d.lib_approvers.length ? '' : ' open') + '><summary class="btn-sm">' + (d.lib_approvers.length ? 'Change approvers, due date or reminders' : 'Choose approvers') + '</summary>' +
        '<form class="admin-form" id="ldReview"><div class="admin-grid">' +
          '<div class="full lib-checks"><span class="an-label">Approvers</span>' + allowed.map(function (p) {
            return '<label class="check"><input type="checkbox" value="' + esc(p.slip) + '"' + (chosen[p.slip] ? ' checked' : '') + '> ' + esc(p.name) + ' <span class="note">' + (p.is_board ? 'board' : 'admin') + '</span></label>';
          }).join('') + (d.visibility === 'board' ? '<p class="note full" style="margin:4px 0 0">Only board members can approve a board-only document.</p>' : '') + '</div>' +
          '<label>How many must approve<select id="lrRule">' + Object.keys(RULES).map(function (k) { return '<option value="' + k + '"' + (k === d.approval_rule ? ' selected' : '') + '>' + RULES[k] + '</option>'; }).join('') + '</select></label>' +
          '<label>Due date (optional)<input type="date" id="lrDue" value="' + esc(d.review_due || '') + '"></label>' +
          '<label class="full">Reminder emails to approvers who haven’t responded, this many days before the due date<input type="text" id="lrRem" value="' + esc((d.review_reminders || []).join(', ')) + '" placeholder="3, 1, 0"></label>' +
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
          ? (d.owner_slip ? esc(personName(d.owner_slip)) : esc(d.created_by_name || 'Whoever added it')) + ' gets reminder emails ' + esc((d.update_reminders || []).join(', ')) + ' days before ' + esc(D.fmtDay(d.review_by)) + ', then weekly if it’s overdue.'
          : 'Set a review-by date (Edit details) to get reminders when it’s time to update this document.') + '</p>' +
        '<form class="admin-form" id="ldConfirm"><div class="admin-grid"><label>Still current? Next review on<input type="date" id="lcNext" value="' + next + '"></label></div>' +
        '<div class="member-login-error" id="lcError" hidden></div>' +
        '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Mark as still current</button></div></form></div>';
    }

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
        root.querySelectorAll('[data-respond]').forEach(function (b) { b.disabled = true; });
        return after(rpc('lib_respond', { p_doc: d.id, p_decision: dec, p_comment: $('lrComment').value }), $('lrError'))
          .then(function () { root.querySelectorAll('[data-respond]').forEach(function (b) { b.disabled = false; }); });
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
        var paths = d.lib_versions.map(function (v) { return v.storage_path; });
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
        review_by: $('leReviewBy').value || null, update_reminders: parseDays($('leUpdRem').value)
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
      $('lvSave').disabled = true; $('lvSave').textContent = 'Uploading…';
      var wasReview = d.status === 'in_review';
      after(uploadVersion(d.id, file, $('lvNote').value).then(function () { if (wasReview) return notify(d.id); }), $('lvError'), wasReview ? noticeText : '');
    };
    if ((f = $('ldReview'))) f.onsubmit = function (e) {
      e.preventDefault();
      var slips = Array.prototype.map.call(f.querySelectorAll('.lib-checks input:checked'), function (c) { return c.value; });
      var wasReview = d.status === 'in_review';
      after(rpc('lib_set_review', { p_doc: d.id, p_slips: slips, p_rule: $('lrRule').value, p_due: $('lrDue').value || null, p_reminders: parseDays($('lrRem').value) })
        .then(function () { if (wasReview) return notify(d.id); }), $('lrSetError'), wasReview ? noticeText : 'Saved.');
    };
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
