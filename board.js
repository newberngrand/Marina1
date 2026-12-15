/* Board page, in three tabs. Documents: documents the board must review by a due date (with
   reminder emails), plus the board-only document library. Agents: settings for the scheduled
   agents (when they run, who gets their emails). Minutes: board members read, approve and
   suggest changes to meeting minutes, write minutes, and upload minutes written elsewhere. Minutes stay hidden from members until every board member
   has approved them; then they are published (minutes written here get their PDF at that point). */
(function () {
  var D = window.MemberData, sb = null, me = null;
  function $(id) { return document.getElementById(id); }
  function fmtDate(iso) { return iso ? D.fmtWhen(iso) : ''; }

  document.addEventListener('DOMContentLoaded', function () {
    MemberAuth.getClient().then(function (client) {
      sb = client;
      return sb.auth.getSession();
    }).then(function (r) {
      if (!r.data.session) {
        $('boardStatus').innerHTML = '<p style="margin:0">Please log in with your slip to use the Board page.</p>' +
          '<div class="portal-actions"><button type="button" class="btn btn-gold" id="bdLogin">Marina Login</button></div>';
        $('bdLogin').addEventListener('click', function () { MemberAuth.openLogin('login'); });
        return;
      }
      // Board rights follow the owner: any of a board member's slips (same email) can use this page.
      return sb.rpc('board_status').then(function (m) {
        me = m.data;
        if (!me || !me.is_board) {
          $('boardStatus').innerHTML = '<p style="margin:0">This page is for the Board of Directors.</p>';
          return;
        }
        $('boardStatus').hidden = true;
        $('boardBody').hidden = false;
        MemberAuth.track('view_board');
        var justSubmitted = /[?&]submitted=1/.test(location.search);
        loadReview(justSubmitted ? 'Your minutes were submitted. Every board member can now review and approve them below.' : '');
        if (justSubmitted) history.replaceState(null, '', location.pathname);
        loadPublished();
        cleanStaleFiles();
        setupTabs();
        setupBoardDocs();
        setupReviews();
        setupAgents();
        setupUpload();
        setupWriting();
      });
    }).catch(function () {
      $('boardStatus').innerHTML = '<p style="margin:0">Something went wrong loading the Board page. Please try again.</p>';
    });
  });

  /* ---------- review ---------- */
  // Minutes written on the website are read right here. Each board member can approve (with an
  // optional suggested change) or just suggest a change; the person editing the minutes works the
  // suggestions in. Approvals stand when the minutes are edited; a member who approved an earlier
  // version sees what changed. After the last approval this browser makes the PDF and publishes it.
  // Minutes uploaded as a file keep the earlier review (open the file, then Approve).
  var list = [], reviews = [], openReader = {};
  var SUG_LABEL = { open: 'Waiting for the writer', made: 'Change made', not_made: 'Not changed' };
  function loadReview(note) {
    return Promise.all([sb.rpc('minutes_review_list'), sb.rpc('minutes_for_review')]).then(function (res) {
      if (res[0].error || res[1].error) {
        $('reviewList').innerHTML = '<p class="member-login-error">' + D.esc((res[0].error || res[1].error).message) + '</p>'; return;
      }
      reviews = res[0].data || [];
      list = (res[1].data || []).filter(function (x) { return !x.draft_id; });
      var html = note ? '<div class="member-login-note" style="margin-bottom:12px">' + note + '</div>' : '';
      if (!reviews.length && !list.length) {
        $('reviewList').innerHTML = html + '<p class="note" style="margin:0">Nothing is waiting for approval. All minutes have been published.</p>';
        return;
      }
      $('reviewList').innerHTML = html + reviews.map(draftCard).join('') + list.map(fileCard).join('');
      mountAttachments($('reviewList'));
      reviews.forEach(function (x, i) { if (openReader[x.id]) showReader(i, false); });
      // Fully approved but not yet published (e.g. the browser closed mid-way): publish now.
      reviews.forEach(function (x) { if (x.board_size && x.approved_count >= x.board_size) publishDraft(x); });
    });
  }

  // Photos and documents attached to minutes: board members can add or remove them at any stage.
  function mountAttachments(root) {
    root.querySelectorAll('[data-mn-attach-draft],[data-mn-attach-doc]').forEach(function (el) {
      MinutesAttach.mount(el, sb, { draftId: el.getAttribute('data-mn-attach-draft') || null,
        documentId: el.getAttribute('data-mn-attach-doc') || null, canEdit: true });
    });
  }

  function progress(x) {
    var pct = x.board_size ? Math.round(x.approved_count * 100 / x.board_size) : 0;
    var who = (x.approvals || x.approved_by || []).map(function (a) {
      return D.esc(a.name || ('Slip ' + a.slip)) + (a.changed ? ' <span class="note">(before the latest changes)</span>' : '');
    }).join(', ');
    return '<div class="review-progress"><div class="vr-bar"><span style="width:' + pct + '%"></span></div>' +
      '<span><strong>' + x.approved_count + ' of ' + x.board_size + '</strong> board members have approved' + (who ? ': ' + who : '') + '</span></div>';
  }

  function draftCard(x, i) {
    var stale = x.my_approved_at && x.my_approved_html !== x.html;
    var open = (x.suggestions || []).filter(function (s) { return s.status === 'open'; }).length;
    var state = x.my_approved_at
      ? (stale ? '<span class="review-stale">&#9888; Changed since you approved ' + D.esc(fmtDate(x.my_approved_at)) + '</span>'
               : '<span class="review-done">&#10003; You approved these ' + D.esc(fmtDate(x.my_approved_at)) + '</span>')
      : '';
    // Green: you approved. Light red: still needs your approval. Amber: changed since you approved.
    return '<div class="review-card' + (!x.my_approved_at ? ' todo' : stale ? ' stale' : ' done') + '" data-card="' + i + '">' +
      '<div class="review-head"><strong>' + D.esc(x.title) + '</strong> <span class="note">&middot; Meeting ' + D.esc(D.fmtDay(x.meeting_date)) + '</span></div>' +
      '<div class="note">Written by <strong>' + D.esc(x.is_owner ? 'you' : (x.owner_name || 'a board member')) + '</strong> &middot; submitted ' + D.esc(fmtDate(x.submitted_at)) +
        ' &middot; last edited ' + D.esc(fmtDate(x.updated_at)) + (x.updated_by ? ' by slip ' + D.esc(x.updated_by) : '') +
        ((x.suggestions || []).length ? ' &middot; ' + x.suggestions.length + ' suggestion' + (x.suggestions.length === 1 ? '' : 's') + (open ? ' (' + open + ' waiting)' : '') : '') + '</div>' +
      progress(x) +
      '<div class="portal-actions">' +
        '<button type="button" class="btn btn-outline" data-read="' + i + '">' + (openReader[x.id] ? 'Hide minutes' : (x.my_viewed_at ? 'Read again' : 'Read the minutes')) + '</button>' + state +
        (x.is_owner ? '<a class="btn-sm" href="minutes-edit.html?draft=' + x.id + '" title="You wrote these minutes, so you make the changes">Edit these minutes</a>' : '') +
        (x.is_owner || me.is_admin ? '<button type="button" class="btn-sm btn-danger" data-del-review="' + i + '" title="' + (x.is_owner ? 'You wrote these minutes, so you can delete them' : 'As an admin you can delete these minutes') + '">Delete</button>' : '') +
      '</div>' +
      '<div class="review-reader" id="rd-' + i + '" hidden></div>' +
      '<div class="review-attach" data-mn-attach-draft="' + D.esc(x.id) + '"></div>' +
    '</div>';
  }

  function fileCard(x, i) {
    var mine = x.my_approved_at
      ? '<span class="review-done">&#10003; You approved these ' + D.esc(fmtDate(x.my_approved_at)) + '</span>'
      : '<button type="button" class="btn btn-gold" data-approve="' + i + '"' + (x.my_viewed_at ? '' : ' disabled title="Open the minutes first"') + '>Approve</button>';
    return '<div class="review-card' + (x.my_approved_at ? ' done' : ' todo') + '">' +
      '<div class="review-head"><strong>' + D.esc(x.title) + '</strong>' +
        (x.doc_date ? ' <span class="note">&middot; Meeting ' + D.esc(D.fmtDay(x.doc_date)) + '</span>' : '') + ' <span class="note">&middot; uploaded file</span></div>' +
      (x.description ? '<div class="note">' + D.esc(x.description) + '</div>' : '') +
      '<div class="note">Uploaded ' + D.esc(fmtDate(x.created_at)) + (x.submitted_by ? ' by slip ' + D.esc(x.submitted_by) : '') + '</div>' +
      progress(x) +
      '<div class="portal-actions">' +
        '<button type="button" class="btn btn-outline" data-view="' + i + '">' + (x.my_viewed_at ? 'View again' : 'View minutes') + '</button>' + mine +
        (!x.submitted_by || x.submitted_by === me.board_slip || me.is_admin ? '<button type="button" class="btn-sm btn-danger" data-del-upload="' + i + '" title="Delete these minutes">Delete</button>' : '') +
      '</div>' +
      (!x.my_viewed_at && !x.my_approved_at ? '<p class="note" style="margin:6px 0 0">Approve unlocks after you open the minutes.</p>' : '') +
      '<div class="review-attach" data-mn-attach-doc="' + D.esc(x.id) + '"></div>' +
    '</div>';
  }

  // Every suggestion, beside the minutes, for the whole board to see. The writer marks each one.
  function sugPanel(x) {
    var sugs = x.suggestions || [];
    return '<aside class="sug-panel"><h4>Suggested changes <span class="note">(' + sugs.length + ')</span></h4>' +
      (x.is_owner ? '<p class="note" style="margin:0 0 8px">You wrote these minutes: make the changes you agree with in the editor, then mark each suggestion.</p>'
                  : '<p class="note" style="margin:0 0 8px">' + D.esc(x.owner_name || 'The writer') + ' wrote these minutes and decides on each suggestion.</p>') +
      (sugs.length ? sugs.map(function (s) {
        return '<div class="sug-item sug-item-' + s.status + '">' +
          '<div class="sug-who"><strong>' + D.esc(s.slip === me.board_slip ? 'You' : s.name) + '</strong> &middot; ' + D.esc(fmtDate(s.at)) +
            (s.with_approval ? ' &middot; approved with this' : '') + '</div>' +
          '<div class="sug-body">' + D.esc(s.body) + '</div>' +
          '<div class="sug-foot"><span class="sug-status sug-' + s.status + '">' + SUG_LABEL[s.status] + '</span>' +
            (x.is_owner ? (s.status === 'open'
              ? ' <button type="button" class="btn-sm btn-primary-sm" data-sug="' + s.id + '" data-st="made">I made this change</button>' +
                ' <button type="button" class="btn-sm" data-sug="' + s.id + '" data-st="not_made">I didn&rsquo;t make this change</button>'
              : ' <button type="button" class="btn-sm" data-sug="' + s.id + '" data-st="open">Undo</button>') : '') +
          '</div></div>';
      }).join('') : '<p class="note" style="margin:0">No suggestions yet.</p>') +
    '</aside>';
  }

  // The minutes as a read-only page with the suggestions beside them, and Approve / Suggest a change underneath.
  function showReader(i, record) {
    var x = reviews[i], box = $('rd-' + i); if (!box) return;
    openReader[x.id] = true;
    var stale = x.my_approved_at && x.my_approved_html !== x.html;
    var changes = stale ? MinutesTools.diffHtml(x.my_approved_html || '', x.html) : '';
    box.innerHTML =
      (stale ? '<div class="review-changes"><strong>What changed since you approved</strong> <span class="note">(removed text is struck through, new text is underlined)</span>' +
        '<div class="review-diff">' + (changes || '<span class="note">Only formatting changed.</span>') + '</div></div>' : '') +
      '<div class="review-split">' +
        // Laid out like the PDF the members will get: same page width, margins, header, footer and type. Read-only.
        '<div class="minutes-sheet"><div class="ms-head"><b>New Bern Grand Marina Yacht Club</b><span>' + D.esc(x.title) + '</span></div>' +
          '<div class="minutes-page">' + x.html + '</div>' +
          '<div class="ms-foot"><span>Board review copy &middot; Meeting ' + D.esc(x.meeting_date) + '</span></div></div>' +
        sugPanel(x) +
      '</div>' +
      '<div class="review-respond">' +
        '<label>Suggested change <span class="note">(optional with an approval)</span>' +
          '<textarea id="sg-' + i + '" rows="3" maxlength="4000" placeholder="e.g. In Motion 2, the vote was 4-1, not 5-0."></textarea></label>' +
        '<div class="portal-actions">' +
          '<button type="button" class="btn btn-gold" data-approve-draft="' + i + '">' + (x.my_approved_at ? (stale ? 'Approve the changes' : 'Approve again') : 'Approve') + '</button>' +
          '<button type="button" class="btn btn-outline" data-suggest="' + i + '">Suggest a change without approving</button>' +
          '<button type="button" class="btn-sm" data-pdf="' + i + '" title="Shows the PDF as it would be made now; nothing is saved">Preview as PDF</button>' +
        '</div>' +
        '<p class="note" style="margin:4px 0 0">Your approval stands even if the minutes are edited later; you&rsquo;ll be shown what changed.</p>' +
      '</div>';
    box.hidden = false;
    var b = document.querySelector('[data-read="' + i + '"]'); if (b) b.textContent = 'Hide minutes';
    if (record && !x.my_viewed_at) sb.rpc('minutes_read', { p_draft_id: x.id }).then(function (r) { if (!r.error) x.my_viewed_at = new Date().toISOString(); });
  }

  // Make the PDF from the minutes as they stand, file it, and publish it to members.
  var publishing = {};
  function publishDraft(x) {
    if (publishing[x.id]) return publishing[x.id];
    var date = x.meeting_date, name = (x.title || 'Minutes').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) + '.pdf';
    var path = 'minutes/' + date.slice(0, 4) + '/' + Date.now() + '-' + name, size = 0;
    publishing[x.id] = MinutesTools.toPdf(x.html, { title: x.title, meetingDate: date, final: true }).then(function (blob) {
      size = blob.size;
      return sb.storage.from('marina-docs').upload(path, blob, { contentType: 'application/pdf', upsert: false });
    }).then(function (r) {
      if (r.error) throw new Error(r.error.message);
      return sb.rpc('minutes_publish', { p_draft_id: x.id, p_storage_path: path, p_file_name: name, p_size: size });
    }).then(function (r) {
      if (r.error) { sb.storage.from('marina-docs').remove([path]); throw new Error(r.error.message); }
      if (r.data && r.data.already) sb.storage.from('marina-docs').remove([path]);   // someone else published it first
      delete publishing[x.id];
      loadReview('All board members approved <strong>' + D.esc(x.title) + '</strong>. The PDF was made and it is now published on the Members page.');
      loadPublished(); refreshMenuCount();
    }).catch(function (ex) {
      delete publishing[x.id];
      $('reviewList').insertAdjacentHTML('afterbegin', '<p class="member-login-error">All board members approved ' + D.esc(x.title) +
        ', but publishing it didn&rsquo;t finish: ' + D.esc(ex.message) + ' Reload this page to try again.</p>');
    });
    return publishing[x.id];
  }

  // Early PDFs left over from minutes moved to the new review are removed here.
  function cleanStaleFiles() {
    sb.from('minutes_stale_files').select('storage_path').then(function (r) {
      (r.data || []).forEach(function (f) {
        sb.storage.from('marina-docs').remove([f.storage_path]).then(function (x) {
          if (!x.error) sb.rpc('minutes_stale_file_removed', { p_path: f.storage_path });
        });
      });
    });
  }

  document.addEventListener('click', function (e) {
    var rd = e.target.closest('[data-read]');
    if (rd) {
      var ri = +rd.getAttribute('data-read'), rx = reviews[ri];
      if (openReader[rx.id]) { delete openReader[rx.id]; $('rd-' + ri).hidden = true; rd.textContent = 'Read again'; }
      else showReader(ri, true);
    }
    var ad = e.target.closest('[data-approve-draft]');
    if (ad && !ad.disabled) {
      var ai = +ad.getAttribute('data-approve-draft'), ax = reviews[ai], sug = ($('sg-' + ai).value || '').trim();
      if (!confirm('Approve "' + ax.title + '"' + (sug ? ' with your suggested change' : '') + '?\n\nWhen every board member has approved, a PDF is made and the minutes are published to the Members page.')) return;
      ad.disabled = true;
      var go = ax.my_viewed_at ? Promise.resolve({}) : sb.rpc('minutes_read', { p_draft_id: ax.id });
      go.then(function () { return sb.rpc('minutes_approve_draft', { p_draft_id: ax.id, p_suggestion: sug || null }); }).then(function (r) {
        if (r.error) { alert(r.error.message); ad.disabled = false; return; }
        var d = r.data || {};
        refreshMenuCount();
        if (d.ready) {
          $('reviewList').insertAdjacentHTML('afterbegin', '<div class="member-login-note">That was the final approval. Making the PDF and publishing&hellip;</div>');
          return sb.rpc('minutes_review_list').then(function (l) {
            var fresh = (l.data || []).filter(function (y) { return y.id === ax.id; })[0] || ax;
            return publishDraft(fresh);
          });
        }
        loadReview('Thank you. Your approval is recorded (' + d.approved + ' of ' + d.board_size + ')' + (sug ? ', with your suggested change' : '') + '.');
      });
    }
    var mk = e.target.closest('[data-sug]');
    if (mk && !mk.disabled) {
      mk.disabled = true;
      sb.rpc('minutes_suggestion_set', { p_id: mk.getAttribute('data-sug'), p_status: mk.getAttribute('data-st') }).then(function (r) {
        if (r.error) { alert(r.error.message); mk.disabled = false; return; }
        loadReview();
      });
    }
    var pf = e.target.closest('[data-pdf]');
    if (pf) {   // the PDF as it would be made right now; shown, not saved
      var px = reviews[+pf.getAttribute('data-pdf')], win = window.open('', '_blank');
      MinutesTools.toPdf(px.html, { title: px.title, meetingDate: px.meeting_date }).then(function (blob) {
        var url = URL.createObjectURL(blob);
        if (win) win.location = url; else window.location = url;
      }).catch(function (ex) { if (win) win.close(); alert(ex.message); });
    }
    var sg = e.target.closest('[data-suggest]');
    if (sg && !sg.disabled) {
      var si = +sg.getAttribute('data-suggest'), sx = reviews[si], body = ($('sg-' + si).value || '').trim();
      if (!body) { alert('Please type the change you are suggesting in the box first.'); $('sg-' + si).focus(); return; }
      sg.disabled = true;
      sb.rpc('minutes_suggest', { p_draft_id: sx.id, p_body: body }).then(function (r) {
        if (r.error) { alert(r.error.message); sg.disabled = false; return; }
        loadReview('Thank you. Your suggested change for <strong>' + D.esc(sx.title) + '</strong> was sent to whoever is editing the minutes.');
      });
    }
    // The writer (or uploader) can delete minutes that turned out not to be needed.
    var dr = e.target.closest('[data-del-review]');
    if (dr && !dr.disabled) {
      var dx = reviews[+dr.getAttribute('data-del-review')];
      if (!confirm('Delete "' + dx.title + '"?\n\nThe minutes, every approval and every suggested change are removed. This cannot be undone.')) return;
      dr.disabled = true;
      sb.rpc('minutes_delete_draft', { p_draft_id: dx.id }).then(function (r) {
        if (r.error) { alert(r.error.message); dr.disabled = false; return; }
        delete openReader[dx.id];
        loadReview('<strong>' + D.esc(dx.title) + '</strong> was deleted.'); loadDrafts(); refreshMenuCount();
      });
    }
    var du = e.target.closest('[data-del-upload]');
    if (du && !du.disabled) {
      var ux = list[+du.getAttribute('data-del-upload')];
      if (!confirm('Delete "' + ux.title + '"?\n\nThe uploaded file and every approval are removed. This cannot be undone.')) return;
      du.disabled = true;
      sb.rpc('minutes_delete_upload', { p_document_id: ux.id }).then(function (r) {
        if (r.error) { alert(r.error.message); du.disabled = false; return; }
        if (r.data) sb.storage.from('marina-docs').remove([r.data]);
        loadReview('<strong>' + D.esc(ux.title) + '</strong> was deleted.'); refreshMenuCount();
      });
    }
    // Uploaded files: open the file, then Approve.
    var v = e.target.closest('[data-view]'), a = e.target.closest('[data-approve]');
    if (v) {
      var x = list[+v.getAttribute('data-view')];
      sb.rpc('minutes_viewed', { p_document_id: x.id }).then(function (r) {
        if (r.error) { alert(r.error.message); return; }
        loadReview();
      });
      D.openDocument(sb, x.storage_path, x.file_name, { id: x.id, title: x.title + ' (board review)', category: 'minutes' });
    }
    if (a && !a.disabled) {
      var y = list[+a.getAttribute('data-approve')];
      if (!confirm('Approve "' + y.title + '"?\n\nWhen every board member has approved, these minutes are published to the Members page.')) return;
      a.disabled = true;
      sb.rpc('minutes_approve', { p_document_id: y.id }).then(function (r) {
        if (r.error) { alert(r.error.message); a.disabled = false; return; }
        var d = r.data || {};
        loadReview(d.published
          ? 'Thank you. That was the final approval: <strong>' + D.esc(y.title) + '</strong> is now published on the Members page.'
          : 'Thank you. Your approval is recorded (' + d.approved + ' of ' + d.board_size + ').');
        if (d.published) loadPublished();
        refreshMenuCount();
      });
    }
  });

  function refreshMenuCount() {
    sb.rpc('board_status').then(function (r) {
      var st = r.data || {}, m = st.minutes_pending || 0, l = st.lib_pending || 0, d = (st.docs_pending || 0) + l;
      $('minTabCount').textContent = m; $('minTabCount').hidden = !m;
      $('docTabCount').textContent = d; $('docTabCount').hidden = !d;
      $('libTabCount').textContent = l; $('libTabCount').hidden = !l;
      document.querySelectorAll('.board-nav-link .board-count').forEach(function (b) { b.textContent = m + d; b.hidden = !(m + d); });
    });
  }


  /* ---------- write minutes: drafts and templates ---------- */
  var templates = [], drafts = [], boardNames = [];
  function setupWriting() {
    sb.rpc('board_members').then(function (r) { boardNames = (r.data || []).map(function (b) { return b.name; }); });
    loadTemplates();
    loadDrafts();
    $('ndDate').addEventListener('change', function () {
      var t = $('ndTitle');
      if (!t.value.trim() || /^Board Meeting Minutes/.test(t.value)) t.value = 'Board Meeting Minutes – ' + D.fmtDay($('ndDate').value);
    });
    $('newDraftForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var date = $('ndDate').value, title = $('ndTitle').value.trim() || ('Board Meeting Minutes – ' + D.fmtDay(date));
      var t = templates.filter(function (x) { return x.id === $('ndTemplate').value; })[0];
      if (!date) { $('ndError').textContent = 'Please choose the meeting date.'; $('ndError').hidden = false; return; }
      $('ndError').hidden = true;
      var html = MinutesTools.fillTemplate(t ? t.html : '', { meetingDate: date, boardNames: boardNames });
      sb.rpc('board_status').then(function (st) {
        return sb.from('minutes_drafts').insert({ title: title, meeting_date: date, html: html, template_name: t ? t.name : null,
          created_by: (st.data && st.data.board_slip) || null }).select('id').single();
      }).then(function (r) {
        if (r.error) { $('ndError').textContent = r.error.message; $('ndError').hidden = false; return; }
        location.href = 'minutes-edit.html?draft=' + r.data.id;
      });
    });
    $('tplImport').addEventListener('change', function () {
      var f = this.files[0]; this.value = '';
      if (!f) return;
      $('tplError').hidden = true;
      MinutesTools.wordToHtml(f).then(function (html) {
        return sb.from('minutes_templates').insert({ name: f.name.replace(/\.docx$/i, ''), html: html }).select('id').single();
      }).then(function (r) {
        if (r.error) throw new Error(r.error.message);
        location.href = 'minutes-edit.html?template=' + r.data.id;
      }).catch(function (ex) { $('tplError').textContent = 'Could not import that file: ' + ex.message; $('tplError').hidden = false; });
    });
    document.addEventListener('click', function (e) {
      var dd = e.target.closest('[data-del-draft]'), dt = e.target.closest('[data-del-tpl]');
      if (dd) {
        var d = drafts[+dd.getAttribute('data-del-draft')];
        if (!confirm('Delete the draft "' + d.title + '"? This cannot be undone.')) return;
        sb.rpc('minutes_delete_draft', { p_draft_id: d.id }).then(function (r) { if (r.error) alert(r.error.message); loadDrafts(); loadReview(); refreshMenuCount(); });
      }
      if (dt) {
        var t = templates[+dt.getAttribute('data-del-tpl')];
        if (!confirm('Delete the template "' + t.name + '"? Minutes already started from it are not affected.')) return;
        sb.from('minutes_templates').delete().eq('id', t.id).then(function (r) { if (r.error) alert(r.error.message); loadTemplates(); });
      }
    });
  }

  function loadTemplates() {
    return sb.from('minutes_templates').select('id, name, html, updated_at').order('name').then(function (r) {
      templates = r.data || [];
      $('ndTemplate').innerHTML = templates.map(function (t) { return '<option value="' + t.id + '">' + D.esc(t.name) + '</option>'; }).join('') +
        '<option value="">Blank page</option>';
      $('tplList').innerHTML = templates.length ? '<ul class="doc-list">' + templates.map(function (t, i) {
        return '<li class="tpl-row"><span><strong>' + D.esc(t.name) + '</strong> <span class="note">&middot; updated ' + D.esc(fmtDate(t.updated_at)) + '</span></span>' +
          '<span class="row-actions"><a class="btn-sm" href="minutes-edit.html?template=' + t.id + '">Edit</a>' +
          '<button type="button" class="btn-sm btn-danger" data-del-tpl="' + i + '">Delete</button></span></li>';
      }).join('') + '</ul>' : '<p class="note" style="margin:0">No templates yet.</p>';
    });
  }

  function ownsIt(d) { return !d.created_by || d.created_by === (me && me.board_slip); }
  function loadDrafts() {
    return sb.from('minutes_drafts').select('id, title, meeting_date, status, locked_by, locked_at, updated_at, updated_by, return_note, created_by')
      .order('meeting_date', { ascending: false }).then(function (r) {
        drafts = r.data || [];
        var live = drafts.filter(function (d) { return d.status === 'draft' || d.status === 'returned'; }),
            sent = drafts.filter(function (d) { return d.status === 'submitted' || d.status === 'published'; });
        function row(d) {
          var i = drafts.indexOf(d);
          var editing = d.locked_by && d.locked_at && (Date.now() - new Date(d.locked_at).getTime() < 120000);
          var status = d.status === 'submitted' ? '<span class="badge badge-board">Under board review</span>'
            : d.status === 'published' ? '<span class="badge badge-public">Approved &amp; published</span>'
            : d.status === 'returned' ? '<span class="badge badge-returned">Needs changes</span>' + (d.return_note ? ' <span class="note">&ldquo;' + D.esc(d.return_note) + '&rdquo;</span>' : '')
            : '<span class="badge badge-private">Draft</span>';
          return '<li class="tpl-row"><span><strong>' + D.esc(d.title) + '</strong> <span class="note">&middot; meeting ' + D.esc(D.fmtDay(d.meeting_date)) + '</span><br>' + status +
            ' <span class="note">' + (editing ? '&#9998; Being edited by slip ' + D.esc(d.locked_by) : 'Last saved ' + D.esc(fmtDate(d.updated_at)) + (d.updated_by ? ' by slip ' + D.esc(d.updated_by) : '')) + '</span></span>' +
            '<span class="row-actions"><a class="btn-sm" href="minutes-edit.html?draft=' + d.id + '">' + (d.status === 'published' || !ownsIt(d) ? 'Read' : 'Open') + '</a>' +
            (d.status !== 'published' && (ownsIt(d) || me.is_admin) ? '<button type="button" class="btn-sm btn-danger" data-del-draft="' + i + '">Delete</button>' : '') + '</span></li>';
        }
        $('draftList').innerHTML = (live.length ? '<ul class="doc-list">' + live.map(row).join('') + '</ul>' : '<p class="note" style="margin:0">No drafts in progress.</p>') +
          (sent.length ? '<details class="doc-year" style="margin-top:10px"><summary>Under review or published (' + sent.length + ')</summary><ul class="doc-list">' + sent.slice(0, 10).map(row).join('') + '</ul></details>' : '');
      });
  }

  /* ---------- recently published ---------- */
  function loadPublished() {
    sb.from('documents').select('id, title, doc_date, published_at, storage_path, file_name')
      .eq('category', 'minutes').eq('approval_status', 'approved').not('published_at', 'is', null)
      .order('published_at', { ascending: false }).limit(8)
      .then(function (r) {
        var rows = r.data || [];
        $('publishedList').innerHTML = rows.length ? '<ul class="doc-list">' + rows.map(function (x) {
          return '<li><strong>' + D.esc(x.title) + '</strong>' + (x.doc_date ? ' <span class="note">&middot; Meeting ' + D.esc(D.fmtDay(x.doc_date)) + '</span>' : '') +
            '<div class="note">Published ' + D.esc(fmtDate(x.published_at)) + '</div>' +
            '<div class="review-attach" data-mn-attach-doc="' + D.esc(x.id) + '"></div></li>';
        }).join('') + '</ul>' : '<p class="note" style="margin:0">No minutes have been published through board review yet.</p>';
        mountAttachments($('publishedList'));
      });
  }

  /* ---------- board-only documents ---------- */
  var boardDocs = [];
  function loadBoardDocs() {
    return sb.from('documents').select('id, title, description, doc_date, storage_path, file_name, size_bytes, created_at')
      .eq('category', 'board').eq('active', true)
      .order('doc_date', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false })
      .then(function (r) {
        boardDocs = r.data || [];
        // The same colored box as a Marina Documents category.
        $('boardDocList').innerHTML = '<div class="doc-section doc-board"><div class="doc-head"><h4>Board Documents</h4><span class="doc-count">' + boardDocs.length + '</span></div>' +
          '<div class="doc-body">' + (boardDocs.length ? '<ul class="doc-list">' + boardDocs.map(function (d, i) {
          return '<li><button type="button" class="doc-link" data-bdoc="' + i + '">' + D.esc(d.title) + '</button>' +
            (d.doc_date ? ' <span class="note">&middot; ' + D.esc(D.fmtDay(d.doc_date)) + '</span>' : '') +
            (d.description ? '<div class="note">' + D.esc(d.description) + '</div>' : '') + '</li>';
        }).join('') + '</ul>' : '<p class="note" style="margin:0">No board documents yet.</p>') + '</div></div>';
      });
  }
  function setupBoardDocs() {
    loadBoardDocs();
    $('boardDocList').addEventListener('click', function (e) {
      var b = e.target.closest('[data-bdoc]');
      if (!b) return;
      var d = boardDocs[+b.getAttribute('data-bdoc')];
      D.openDocument(sb, d.storage_path, d.file_name, { id: d.id, title: d.title, category: 'board' });
    });
    $('bdDocFile').addEventListener('change', function () {
      var f = $('bdDocFile').files[0];
      if (f && !$('bdDocTitle').value.trim()) $('bdDocTitle').value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    });
    $('bdDocForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = $('bdDocFile').files[0], err = $('bdDocError'), btn = $('bdDocSave');
      var title = $('bdDocTitle').value.trim();
      err.hidden = true;
      if (!title || !f) { err.textContent = 'Please enter a title and choose a file.'; err.hidden = false; return; }
      if (f.size > 25 * 1024 * 1024) { err.textContent = 'That file is larger than 25 MB.'; err.hidden = false; return; }
      btn.disabled = true; btn.textContent = 'Uploading…';
      var date = $('bdDocDate').value || null;
      var path = 'board/' + (date || new Date().toISOString()).slice(0, 4) + '/' + Date.now() + '-' +
        f.name.normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80);
      sb.storage.from('marina-docs').upload(path, f, { contentType: f.type || 'application/octet-stream', upsert: false })
        .then(function (r) {
          if (r.error) throw new Error(r.error.message.indexOf('mime') !== -1 ? 'That file type is not allowed.' : r.error.message);
          return sb.from('documents').insert({ category: 'board', title: title, description: $('bdDocDesc').value.trim(), doc_date: date,
            storage_path: path, file_name: f.name, mime_type: f.type || '', size_bytes: f.size, active: true, is_public: false });
        })
        .then(function (r) {
          if (r.error) { sb.storage.from('marina-docs').remove([path]); throw new Error(r.error.message); }
          $('bdDocForm').reset();
          $('bdDocForm').closest('details').open = false;
          return loadBoardDocs();
        })
        .catch(function (ex) { err.textContent = ex.message; err.hidden = false; })
        .then(function () { btn.disabled = false; btn.textContent = 'Upload'; });
    });
  }

  /* ---------- upload ---------- */
  function setupUpload() {
    $('mnFile').addEventListener('change', function () {
      var f = $('mnFile').files[0];
      if (f && !$('mnTitle').value.trim()) $('mnTitle').value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    });
    $('minutesForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = $('mnError'), done = $('mnDone'), btn = $('mnSave'), f = $('mnFile').files[0];
      err.hidden = true; done.hidden = true;
      var date = $('mnDate').value, title = $('mnTitle').value.trim();
      if (!date || !title || !f) { err.textContent = 'Please fill in the meeting date, title and file.'; err.hidden = false; return; }
      if (f.size > 25 * 1024 * 1024) { err.textContent = 'That file is larger than 25 MB.'; err.hidden = false; return; }
      var safe = f.name.normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80);
      var path = 'minutes/' + date.slice(0, 4) + '/' + Date.now() + '-' + safe;
      btn.disabled = true; btn.textContent = 'Uploading…';
      sb.storage.from('marina-docs').upload(path, f, { contentType: f.type || 'application/octet-stream', upsert: false })
        .then(function (r) {
          if (r.error) throw new Error(/mime/i.test(r.error.message) ? 'That file type is not allowed.' : r.error.message);
          return sb.from('documents').insert({
            category: 'minutes', title: title, description: $('mnDesc').value.trim(), doc_date: date,
            storage_path: path, file_name: f.name, mime_type: f.type || '', size_bytes: f.size, active: true
          });
        })
        .then(function (r) {
          if (r.error) { sb.storage.from('marina-docs').remove([path]); throw new Error(r.error.message); }
          $('minutesForm').reset();
          done.innerHTML = '<strong>' + D.esc(title) + '</strong> is uploaded and waiting for board approval.';
          done.hidden = false;
          loadReview();
          refreshMenuCount();
        })
        .catch(function (ex) { err.textContent = ex.message; err.hidden = false; })
        .then(function () { btn.disabled = false; btn.textContent = 'Upload for Board Review'; });
    });
  }

  /* ---------- menu: Documents / Minutes / Agents ---------- */
  function setupTabs() {
    var tabs = document.querySelectorAll('[data-btab]');
    function show(name) {
      tabs.forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-btab') === name); t.setAttribute('aria-selected', t.getAttribute('data-btab') === name); });
      document.querySelectorAll('[data-bpanel]').forEach(function (p) { p.hidden = p.getAttribute('data-bpanel') !== name; });
      try { localStorage.setItem('boardTab', name); } catch (e) {}
      if (location.hash.slice(1) !== name) history.replaceState(null, '', location.pathname + location.search + '#' + name);
    }
    tabs.forEach(function (t) { t.addEventListener('click', function () { show(t.getAttribute('data-btab')); }); });
    var want = location.hash.slice(1);
    if (/[?&]submitted=1/.test(location.search)) want = 'minutes';
    if (!document.querySelector('[data-btab="' + want.replace(/[^a-z]/g, '') + '"]')) {
      try { want = localStorage.getItem('boardTab') || ''; } catch (e) { want = ''; }
    }
    show(document.querySelector('[data-btab="' + String(want).replace(/[^a-z]/g, '') + '"]') ? want : 'documents');
  }

  function showErr(el, msg) { el.textContent = msg || ''; el.hidden = !msg; }
  function callFn(name, payload) {
    return sb.functions.invoke(name, { body: payload }).then(function (r) {
      if (r.error) {
        var ctx = r.error.context;
        if (ctx && typeof ctx.json === 'function') {
          return ctx.json().then(function (b) { throw new Error(b.error || r.error.message); }, function () { throw new Error(r.error.message); });
        }
        throw new Error(r.error.message);
      }
      if (r.data && r.data.error) throw new Error(r.data.error);
      return r.data;
    });
  }
  function safeName(n) { return n.normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80); }
  function hourLabel(h) { return ((h + 11) % 12 + 1) + ':01 ' + (h < 12 ? 'AM' : 'PM'); }
  function timeLabel(t) {
    if (!t) return '';
    var p = t.split(':'), h = +p[0];
    return ((h + 11) % 12 + 1) + ':' + p[1] + ' ' + (h < 12 ? 'AM' : 'PM');
  }

  /* ---------- documents for board review ---------- */
  // Rows in doc_reviews with board = true. Reviewers are board members (doc_reviewers.via = 'board');
  // the "review" edge function emails them their private link and sends due reminders.
  var brReviews = [], brPeople = {}, brBoard = [], amAdmin = false, brOpen = {};
  var DECIDED = { approved: ['Approved', 'badge-social'], changes: ['Changes requested', 'badge-vote'], comment: ['Commented', 'badge-meeting'] };

  function dueAt(rv) {  // the due moment, in Eastern time, as a Date
    if (!rv.due_date) return null;
    var guess = new Date(rv.due_date + 'T' + (rv.due_time || '17:00').slice(0, 5) + ':00Z');
    var et = new Date(guess.toLocaleString('en-US', { timeZone: 'America/New_York' }));
    var utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
    return new Date(guess.getTime() + (utc - et));
  }
  function remText(r) { return r.n === 0 ? 'at the due time' : r.n + ' ' + (r.n === 1 ? r.unit.replace(/s$/, '') : r.unit) + ' before'; }

  function loadReviews() {
    return Promise.all([
      sb.from('doc_reviews').select('*').eq('board', true).order('created_at', { ascending: false }).limit(200),
      sb.from('doc_reviewers').select('*').limit(5000)
    ]).then(function (res) {
      if (res[0].error) { $('brList').innerHTML = '<p class="member-login-error">' + D.esc(res[0].error.message) + '</p>'; return; }
      brReviews = res[0].data || [];
      brPeople = {};
      (res[1].data || []).forEach(function (x) { (brPeople[x.review_id] = brPeople[x.review_id] || []).push(x); });
      brReviews.sort(function (a, b) {
        return (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || String(a.due_date || '9999').localeCompare(String(b.due_date || '9999'));
      });
      var open = brReviews.filter(function (r) { return r.status === 'open'; }), closed = brReviews.filter(function (r) { return r.status !== 'open'; });
      $('brList').innerHTML = (open.length ? open.map(reviewCard).join('') : '<p class="note">No documents are waiting for board review.</p>') +
        (closed.length ? '<details class="doc-year"><summary>Closed reviews (' + closed.length + ')</summary>' + closed.map(reviewCard).join('') + '</details>' : '');
      refreshMenuCount();
    });
  }

  function reviewCard(rv) {
    var i = brReviews.indexOf(rv), people = (brPeople[rv.id] || []).slice().sort(function (a, b) { return (a.name || a.email).localeCompare(b.name || b.email); });
    var done = people.filter(function (p) { return p.decision; }).length, due = dueAt(rv), late = due && due < new Date() && rv.status === 'open';
    var mine = people.filter(function (p) { return p.slip === me.board_slip; })[0];
    var h = '<div class="br-card' + (rv.status !== 'open' ? ' br-closed' : '') + '" id="br-' + rv.id + '"><div class="br-head"><h4>' + D.esc(rv.title) + '</h4>' +
      '<span class="note">' + (rv.status === 'open' ? '' : '<span class="badge badge-notice">Closed</span> ') + done + ' of ' + people.length + ' responded</span></div>';
    h += '<div class="note">' + (rv.due_date ? '<span class="' + (late ? 'br-due-late' : '') + '">Due ' + D.esc(D.fmtDay(rv.due_date)) + ' at ' + D.esc(timeLabel(rv.due_time)) + (late ? ' (past due)' : '') + '</span>' : 'No due date') +
      ' &middot; Added by ' + D.esc(rv.created_by || 'a board member') + '</div>';
    var rem = (rv.reminders || []);
    h += '<div class="note">' + (rem.length && rv.due_date ? 'Reminders: ' + rem.map(remText).map(D.esc).join(', ') : 'No reminder emails') + '</div>';
    if (rv.message) h += '<p style="margin:8px 0">' + D.esc(rv.message).replace(/\n/g, '<br>') + '</p>';
    h += '<div class="portal-actions" style="margin:8px 0"><button type="button" class="btn btn-gold" data-br-open="' + i + '">Open ' + D.esc(rv.file_name) + '</button></div>';
    h += '<div class="note">Google Drive: ' + (rv.drive_status === 'copied' && rv.drive_url ? '<a href="' + D.esc(rv.drive_url) + '" target="_blank" rel="noopener">open the copy</a>'
      : rv.drive_status === 'pending' ? 'copying&hellip;'
      : rv.drive_status === 'failed' ? '<span class="br-due-late" title="' + D.esc(rv.drive_error || '') + '">copy failed</span> <button type="button" class="btn-sm" data-br-drive="' + i + '">Try again</button>'
      : 'not saved <button type="button" class="btn-sm" data-br-drive="' + i + '">Save to Google Drive</button>') + '</div>';
    if (mine && rv.status === 'open') {
      h += '<div class="br-mine">' + (mine.decision ? '<strong>Your response: ' + DECIDED[mine.decision][0] + '</strong>' + (mine.comment ? ' &mdash; ' + D.esc(mine.comment) : '') + '<div class="note">You can change it until the review is closed.</div>'
        : '<strong>Your review is needed.</strong>') +
        '<textarea id="brC-' + rv.id + '" maxlength="4000" placeholder="Comment (needed for changes or a comment)"></textarea>' +
        '<div class="row-actions"><button type="button" class="btn-sm" data-br-resp="approved" data-br="' + i + '">Approve</button> ' +
        '<button type="button" class="btn-sm" data-br-resp="changes" data-br="' + i + '">Request changes</button> ' +
        '<button type="button" class="btn-sm" data-br-resp="comment" data-br="' + i + '">Comment only</button></div>' +
        '<div class="member-login-error" id="brE-' + rv.id + '" hidden></div></div>';
    }
    h += '<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Reviewer</th><th>Emailed</th><th>Opened</th><th>Response</th><th></th></tr></thead><tbody>' +
      (people.length ? people.map(function (p) {
        return '<tr><td>' + D.esc(p.name || p.email) + (p.slip ? ' <span class="note">(' + D.esc(p.slip) + ')</span>' : '') + '</td>' +
          '<td>' + (p.email_status === 'sent' ? D.esc(fmtDate(p.invited_at)) : p.email_status === 'failed' ? '<span class="br-due-late" title="' + D.esc(p.email_error || '') + '">Failed</span>' : 'Not yet') + '</td>' +
          '<td>' + (p.viewed_at ? D.esc(fmtDate(p.viewed_at)) : '<span class="note">Not yet</span>') + '</td>' +
          '<td>' + (p.decision ? '<span class="badge ' + DECIDED[p.decision][1] + '">' + DECIDED[p.decision][0] + '</span>' + (p.comment ? '<div class="note">' + D.esc(p.comment).replace(/\n/g, '<br>') + '</div>' : '') : '<span class="note">Waiting</span>') + '</td>' +
          '<td>' + (rv.status === 'open' && !p.decision ? '<button type="button" class="btn-sm" data-br-resend="' + p.id + '">Email again</button>' : '') + '</td></tr>';
      }).join('') : '<tr><td colspan="5" class="note">No reviewers yet. Use Edit to choose them.</td></tr>') + '</tbody></table></div>';
    if (rv.status === 'open' && me.board_slip) {
      h += '<div class="br-move"><button type="button" class="btn-sm btn-gold" data-br-move="' + i + '">Move to the Document Library</button>' +
        '<div class="note">Reviews now happen in the Document Library, where documents can be opened for editing online (PDFs get an editable copy), with versions, approvals and reminders. ' +
        'Moving copies the file there as board only, with the same reviewers and due date, keeps any responses so far in its history, and closes this review so its reminder emails stop.</div></div>';
    }
    h += '<div class="row-actions" style="margin-top:10px"><button type="button" class="btn-sm" data-br-edit="' + i + '">Edit</button> ' +
      '<button type="button" class="btn-sm" data-br-toggle="' + i + '">' + (rv.status === 'open' ? 'Close review' : 'Reopen') + '</button> ' +
      (rv.created_by_slip === me.board_slip || amAdmin ? '<button type="button" class="btn-sm btn-danger" data-br-del="' + i + '">Delete</button>' : '') + '</div>';
    h += '<div class="member-login-note" id="brN-' + rv.id + '"' + (brOpen[rv.id] ? '' : ' hidden') + '>' + D.esc(brOpen[rv.id] || '') + '</div>';
    h += '<form class="member-form wide-form" id="brEdit-' + rv.id + '" hidden></form></div>';
    return h;
  }

  // The add / edit form. rv is null for a new document.
  function formHtml(rv) {
    var k = rv ? rv.id : 'new', chosen = {};
    if (rv) (brPeople[rv.id] || []).forEach(function (p) { if (p.slip) chosen[p.slip] = true; });
    var rem = rv ? (rv.reminders || []) : [{ n: 3, unit: 'days' }, { n: 1, unit: 'days' }];
    return '<div class="signup-grid">' +
      '<label class="full">Title<input type="text" name="title" maxlength="200" required value="' + D.esc(rv ? rv.title : '') + '"></label>' +
      '<label class="full">Note to reviewers (optional)<textarea name="message" maxlength="4000" rows="3">' + D.esc(rv ? rv.message : '') + '</textarea></label>' +
      '<label>Due date<input type="date" name="due_date" value="' + D.esc(rv && rv.due_date || '') + '"></label>' +
      '<label>Due time (Eastern)<input type="time" name="due_time" value="' + D.esc(rv ? String(rv.due_time || '17:00').slice(0, 5) : '17:00') + '"></label>' +
      '<div class="full"><strong style="color:var(--navy);font-size:.86rem">Who needs to review it</strong><div class="br-who">' +
      brBoard.map(function (b) {
        return '<label><input type="checkbox" name="who" value="' + D.esc(b.slip) + '"' + (rv ? (chosen[b.slip] ? ' checked' : '') : ' checked') + '> ' + D.esc(b.name || b.slip) + '</label>';
      }).join('') + '</div></div>' +
      '<div class="full"><strong style="color:var(--navy);font-size:.86rem">Reminder emails (to reviewers who haven&rsquo;t responded)</strong><div class="br-rems">' +
      rem.map(remRow).join('') + '</div><button type="button" class="btn-sm" data-br-addrem>+ Add a reminder</button></div>' +
      '<label class="full">' + (rv ? 'Replace the file (optional)' : 'File (PDF, Word, Excel, PowerPoint or image; up to 25 MB)') +
      '<input type="file" name="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.jpg,.jpeg,.png,.gif,.webp"' + (rv ? '' : ' required') + '></label>' +
      '</div><div class="member-login-error" data-br-err hidden></div>' +
      '<div class="portal-actions" style="margin-top:4px"><button type="submit" class="btn btn-gold" data-br-save>' + (rv ? 'Save Changes' : 'Upload &amp; Email Reviewers') + '</button>' +
      (rv ? ' <button type="button" class="btn btn-outline" data-br-cancel="' + k + '">Cancel</button>' : '') + '</div>';
  }
  function remRow(r) {
    return '<div class="br-rem-row"><input type="number" min="0" max="365" name="rem_n" value="' + (r ? r.n : 1) + '">' +
      '<select name="rem_unit"><option value="days"' + (r && r.unit === 'hours' ? '' : ' selected') + '>days</option><option value="hours"' + (r && r.unit === 'hours' ? ' selected' : '') + '>hours</option></select>' +
      '<span class="note">before it&rsquo;s due</span> <button type="button" class="btn-sm btn-danger" data-br-delrem>Remove</button></div>';
  }
  function readForm(f) {
    var who = [].slice.call(f.querySelectorAll('[name=who]:checked')).map(function (c) { return c.value; });
    var ns = f.querySelectorAll('[name=rem_n]'), us = f.querySelectorAll('[name=rem_unit]'), rem = [], seen = {};
    for (var j = 0; j < ns.length; j++) {
      var n = parseInt(ns[j].value, 10);
      if (isNaN(n) || n < 0 || n > 365) continue;
      var key = n + us[j].value;
      if (!seen[key]) { seen[key] = 1; rem.push({ n: n, unit: us[j].value }); }
    }
    rem.sort(function (a, b) { return (b.n * (b.unit === 'days' ? 24 : 1)) - (a.n * (a.unit === 'days' ? 24 : 1)); });
    return {
      title: f.title.value.trim(), message: f.message.value.trim(), due_date: f.due_date.value || null,
      due_time: f.due_time.value || '17:00', who: who, reminders: rem, file: f.file.files[0] || null
    };
  }

  function saveReview(f, rv) {
    var err = f.querySelector('[data-br-err]'), btn = f.querySelector('[data-br-save]'), v = readForm(f), oldPath = null, path = null;
    if (!v.title) return showErr(err, 'Please enter a title.');
    if (!rv && !v.file) return showErr(err, 'Please choose a file.');
    if (v.file && v.file.size > 25 * 1024 * 1024) return showErr(err, 'That file is larger than 25 MB.');
    if (!v.who.length) return showErr(err, 'Choose at least one board member to review it.');
    if (v.reminders.length && !v.due_date) return showErr(err, 'Reminders need a due date. Add one, or remove the reminders.');
    showErr(err, '');
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = v.file ? 'Uploading…' : 'Saving…';
    var step = Promise.resolve(), id = rv ? rv.id : null;
    if (v.file) {
      path = 'board-reviews/' + new Date().getFullYear() + '/' + Date.now() + '-' + safeName(v.file.name);
      step = sb.storage.from('marina-docs').upload(path, v.file, { contentType: v.file.type || 'application/octet-stream', upsert: false }).then(function (r) {
        if (r.error) throw new Error(/mime/i.test(r.error.message) ? 'That file type is not allowed.' : r.error.message);
      });
    }
    var row = { title: v.title, message: v.message, due_date: v.due_date, due_time: v.due_time, reminders: v.reminders, updated_at: new Date().toISOString() };
    if (v.file) { row.storage_path = path; row.file_name = v.file.name; row.mime_type = v.file.type || ''; row.size_bytes = v.file.size; }
    step.then(function () {
      if (rv) { oldPath = v.file ? rv.storage_path : null; return sb.from('doc_reviews').update(row).eq('id', rv.id).select('id').single(); }
      var myName = (brBoard.filter(function (b) { return b.slip === me.board_slip; })[0] || {}).name || me.board_slip;
      row.board = true; row.created_by = myName; row.created_by_slip = me.board_slip;
      return sb.from('doc_reviews').insert(row).select('id').single();
    }).then(function (r) {
      if (r.error) { if (path) sb.storage.from('marina-docs').remove([path]); path = null; throw new Error(r.error.message); }
      id = r.data.id;
      if (oldPath) {
        sb.storage.from('marina-docs').remove([oldPath]);
        if (rv.drive_folder_id) callFn('board-drive', { action: 'copy', review_id: rv.id }).then(loadReviews, loadReviews);
      }
      btn.textContent = 'Emailing reviewers…';
      return callFn('review', { action: 'board_sync', review_id: id, slips: v.who }).then(function (x) {
        var bits = [];
        if (x.added) bits.push(x.added + ' reviewer' + (x.added === 1 ? '' : 's') + ' emailed.');
        if (x.removed) bits.push(x.removed + ' removed from the list.');
        if (x.failed) bits.push(x.failed + ' email' + (x.failed === 1 ? '' : 's') + ' could not be sent; use Email again.');
        if (x.noEmail && x.noEmail.length) bits.push('No email address on file for ' + x.noEmail.join(', ') + '.');
        brOpen[id] = bits.join(' ') || 'Saved.';
      }, function (ex) { brOpen[id] = 'Saved, but the reviewer emails were not sent: ' + ex.message; });
    }).then(function () {
      return loadReviews();
    }).then(function () {
      var c = $('br-' + id); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (ex) {
      showErr(err, ex.message); btn.disabled = false; btn.textContent = label;
    });
  }

  function setupReviews() {
    Promise.all([sb.rpc('board_members'), sb.rpc('is_admin')]).then(function (res) {
      brBoard = res[0].data || [];
      amAdmin = !!res[1].data;
      loadReviews();
    });
    $('brList').addEventListener('submit', function (e) {
      var f = e.target.closest('form[id^="brEdit-"]'); if (!f) return;
      e.preventDefault();
      var rv = brReviews.filter(function (x) { return 'brEdit-' + x.id === f.id; })[0];
      if (rv) saveReview(f, rv);
    });
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (t.closest('[data-br-addrem]')) { t.closest('form').querySelector('.br-rems').insertAdjacentHTML('beforeend', remRow(null)); return; }
      if (t.closest('[data-br-delrem]')) { t.closest('.br-rem-row').remove(); return; }
      var b;
      if ((b = t.closest('[data-br-open]'))) {
        var o = brReviews[+b.getAttribute('data-br-open')];
        D.openDocument(sb, o.storage_path, o.file_name, { id: o.id, title: o.title, category: 'board-review' });
        sb.rpc('board_review_viewed', { p_review_id: o.id }).then(function () {});
        return;
      }
      if ((b = t.closest('[data-br-resp]'))) {
        var x = brReviews[+b.getAttribute('data-br')], dec = b.getAttribute('data-br-resp'), errEl = $('brE-' + x.id);
        var c = $('brC-' + x.id).value.trim();
        if (dec !== 'approved' && !c) return showErr(errEl, 'Please add a comment first.');
        b.disabled = true;
        sb.rpc('board_review_respond', { p_review_id: x.id, p_decision: dec, p_comment: c }).then(function (r) {
          b.disabled = false;
          if (r.error) return showErr(errEl, r.error.message);
          brOpen[x.id] = 'Your response was saved.';
          loadReviews();
        });
        return;
      }
      if ((b = t.closest('[data-br-drive]'))) {
        var dv = brReviews[+b.getAttribute('data-br-drive')];
        b.disabled = true; b.textContent = 'Saving\u2026';
        callFn('board-drive', { action: 'copy', review_id: dv.id }).then(loadReviews, function (ex) { alert(ex.message); loadReviews(); });
        return;
      }
      if ((b = t.closest('[data-br-resend]'))) {
        b.disabled = true; b.textContent = 'Sending…';
        callFn('review', { action: 'resend', reviewer_id: b.getAttribute('data-br-resend') }).then(function () { b.textContent = 'Sent'; loadReviews(); },
          function (ex) { b.disabled = false; b.textContent = 'Email again'; alert(ex.message); });
        return;
      }
      if ((b = t.closest('[data-br-move]'))) {
        var mv = brReviews[+b.getAttribute('data-br-move')];
        if (!confirm('Move "' + mv.title + '" to the Document Library?\n\nIt becomes a board-only Library document with the same reviewers and due date, and this review is closed.')) return;
        b.disabled = true; b.textContent = 'Moving…';
        callFn('library', { action: 'import_review', review_id: mv.id }).then(function (r) {
          location.href = 'library.html?doc=' + encodeURIComponent(r.doc_id);
        }, function (ex) { b.disabled = false; b.textContent = 'Move to the Document Library'; alert(ex.message); });
        return;
      }
      if ((b = t.closest('[data-br-edit]'))) {
        var ed = brReviews[+b.getAttribute('data-br-edit')], f = $('brEdit-' + ed.id);
        f.innerHTML = formHtml(ed); f.hidden = false; return;
      }
      if ((b = t.closest('[data-br-cancel]'))) { var cf = $('brEdit-' + b.getAttribute('data-br-cancel')); cf.hidden = true; cf.innerHTML = ''; return; }
      if ((b = t.closest('[data-br-toggle]'))) {
        var tg = brReviews[+b.getAttribute('data-br-toggle')];
        sb.from('doc_reviews').update({ status: tg.status === 'open' ? 'closed' : 'open', updated_at: new Date().toISOString() }).eq('id', tg.id)
          .then(function (r) { if (r.error) alert(r.error.message); loadReviews(); });
        return;
      }
      if ((b = t.closest('[data-br-del]'))) {
        var dl = brReviews[+b.getAttribute('data-br-del')];
        if (!confirm('Delete "' + dl.title + '" and all of its review responses? This cannot be undone.')) return;
        sb.from('doc_reviews').delete().eq('id', dl.id).select('id').then(function (r) {
          if (r.error || !(r.data || []).length) { alert(r.error ? r.error.message : 'Only the person who added it, or an admin, can delete it.'); return; }
          sb.storage.from('marina-docs').remove([dl.storage_path]);
          loadReviews();
        });
      }
    });
  }

  /* ---------- agents ---------- */
  // Each agent is a Claude scheduled task that wakes at :01 every hour from 7 AM to 8 PM Eastern,
  // reads its row here, and does its work only when it is on and that hour and day are ticked.
  var agents = [], agRecips = {}, agRuns = {};
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], HOURS = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

  function loadAgents() {
    return Promise.all([
      sb.from('agents').select('*').order('name'),
      sb.from('agent_recipients').select('*').order('created_at'),
      sb.from('agent_runs').select('*').order('ran_at', { ascending: false }).limit(60)
    ]).then(function (res) {
      if (res[0].error) { $('agList').innerHTML = '<p class="member-login-error">' + D.esc(res[0].error.message) + '</p>'; return; }
      agents = res[0].data || []; agRecips = {}; agRuns = {};
      (res[1].data || []).forEach(function (r) { (agRecips[r.agent_id] = agRecips[r.agent_id] || []).push(r); });
      (res[2].data || []).forEach(function (r) { (agRuns[r.agent_id] = agRuns[r.agent_id] || []).push(r); });
      $('agList').innerHTML = agents.length ? agents.map(agentCard).join('') : '<p class="note">No agents are set up yet.</p>';
    });
  }
  function recipRow(r) {
    r = r || { id: '', name: '', email: '', kind: 'to' };
    return '<tr data-rid="' + D.esc(r.id) + '"><td><input type="text" name="rname" maxlength="120" value="' + D.esc(r.name) + '" placeholder="Name (optional)"></td>' +
      '<td><input type="email" name="remail" maxlength="200" value="' + D.esc(r.email) + '" placeholder="name@example.com"></td>' +
      '<td><select name="rkind">' + ['to', 'cc', 'bcc'].map(function (k) { return '<option value="' + k + '"' + (r.kind === k ? ' selected' : '') + '>' + k.toUpperCase() + '</option>'; }).join('') + '</select></td>' +
      '<td><button type="button" class="btn-sm btn-danger" data-ag-delrow>Remove</button></td></tr>';
  }
  function agentCard(a, i) {
    var runs = agRuns[a.id] || [], last = runs[0];
    var times = (a.run_hours || []).slice().sort(function (x, y) { return x - y; }).map(hourLabel).join(', ');
    var h = '<form class="br-card wide-form ag-form" data-ag="' + i + '"><div class="br-head"><h4>' + D.esc(a.name) + '</h4>' +
      '<span class="badge ' + (a.enabled ? 'badge-social">On' : 'badge-notice">Off') + '</span></div>' +
      '<p class="note" style="margin:6px 0">' + D.esc(a.description) + '</p>' +
      '<p class="note" style="margin:0 0 8px">' + (a.enabled && times ? 'Runs at ' + D.esc(times) + ' Eastern.' : 'Not running.') +
      ' Last run: ' + (last ? D.esc(fmtDate(last.ran_at)) + ' (' + (last.sent ? last.matched + ' message' + (last.matched === 1 ? '' : 's') + ' found, alert sent' : 'nothing new') + ')' : 'none recorded yet') + '</p>' +
      '<label class="ag-on"><input type="checkbox" name="enabled"' + (a.enabled ? ' checked' : '') + '> Agent is on</label>' +
      '<div style="margin-top:10px"><strong style="color:var(--navy);font-size:.86rem">Days</strong><div class="ag-days">' +
      DAYS.map(function (d, n) { return '<label><input type="checkbox" name="day" value="' + n + '"' + ((a.run_days || []).indexOf(n) !== -1 ? ' checked' : '') + '> ' + d + '</label>'; }).join('') + '</div></div>' +
      '<div style="margin-top:6px"><strong style="color:var(--navy);font-size:.86rem">Check times (Eastern)</strong><div class="ag-hours">' +
      HOURS.map(function (hr) { return '<label><input type="checkbox" name="hour" value="' + hr + '"' + ((a.run_hours || []).indexOf(hr) !== -1 ? ' checked' : '') + '> ' + hourLabel(hr) + '</label>'; }).join('') + '</div></div>' +
      '<div class="ag-email"><strong style="color:var(--navy);font-size:.86rem">Alert email</strong>' +
      '<label>Subject<input type="text" name="subject" maxlength="200" value="' + D.esc(a.email_subject || '') + '"></label>' +
      '<label>Message (the list of emails found goes below it)<textarea name="body" maxlength="4000" rows="3">' + D.esc(a.email_body || '') + '</textarea></label>' +
      '<div class="note">Write {count} where you want the number of emails found.</div></div>' +
      '<div style="margin-top:10px"><strong style="color:var(--navy);font-size:.86rem">Who gets the alert email</strong>' +
      '<div class="admin-table-wrap"><table class="admin-table ag-recips"><thead><tr><th>Name</th><th>Email</th><th>Send as</th><th></th></tr></thead><tbody>' +
      (agRecips[a.id] || []).map(recipRow).join('') + '</tbody></table></div>' +
      '<button type="button" class="btn-sm" data-ag-addrow>+ Add a person</button></div>' +
      '<div class="member-login-error" data-ag-err hidden></div><div class="member-login-note" data-ag-ok hidden></div>' +
      '<div class="portal-actions" style="margin-top:8px"><button type="submit" class="btn btn-gold" data-ag-save>Save Changes</button></div>';
    if (runs.length) {
      h += '<details class="doc-year" style="margin-top:10px"><summary>Recent runs</summary><ul class="doc-list">' + runs.slice(0, 15).map(function (r) {
        return '<li>' + D.esc(fmtDate(r.ran_at)) + ' &middot; ' + (r.sent ? r.matched + ' found, alert sent' : 'nothing new') + (r.note ? '<div class="note">' + D.esc(r.note) + '</div>' : '') + '</li>';
      }).join('') + '</ul></details>';
    }
    return h + '</form>';
  }
  function saveAgent(f) {
    var a = agents[+f.getAttribute('data-ag')], err = f.querySelector('[data-ag-err]'), ok = f.querySelector('[data-ag-ok]'), btn = f.querySelector('[data-ag-save]');
    ok.hidden = true;
    var hours = [].slice.call(f.querySelectorAll('[name=hour]:checked')).map(function (c) { return +c.value; });
    var days = [].slice.call(f.querySelectorAll('[name=day]:checked')).map(function (c) { return +c.value; });
    var rows = [].slice.call(f.querySelectorAll('tbody tr')).map(function (tr) {
      return { id: tr.getAttribute('data-rid'), name: tr.querySelector('[name=rname]').value.trim(), email: tr.querySelector('[name=remail]').value.trim(), kind: tr.querySelector('[name=rkind]').value };
    }).filter(function (r) { return r.email || r.name; });
    var bad = rows.filter(function (r) { return !/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(r.email); });
    if (bad.length) return showErr(err, 'Please fix this email address: ' + (bad[0].email || '(blank)'));
    var seen = {}, dup = rows.filter(function (r) { var k = r.email.toLowerCase(); if (seen[k]) return true; seen[k] = 1; return false; });
    if (dup.length) return showErr(err, dup[0].email + ' is listed twice.');
    var enabled = f.enabled.checked, subject = f.subject.value.trim(), body = f.body.value.trim();
    if (!subject) return showErr(err, 'Please enter a subject for the alert email.');
    if (enabled && !rows.some(function (r) { return r.kind === 'to'; })) return showErr(err, 'Add at least one person in the To line, or turn the agent off.');
    if (enabled && (!hours.length || !days.length)) return showErr(err, 'Tick at least one day and one check time, or turn the agent off.');
    showErr(err, '');
    btn.disabled = true; btn.textContent = 'Saving…';
    var keep = {}, before = agRecips[a.id] || [];
    rows.forEach(function (r) { if (r.id) keep[r.id] = 1; });
    var gone = before.filter(function (r) { return !keep[r.id]; }).map(function (r) { return r.id; });
    var changed = rows.filter(function (r) {
      var o = before.filter(function (x) { return x.id === r.id; })[0];
      return r.id && o && (o.name !== r.name || o.email !== r.email || o.kind !== r.kind);
    });
    var added = rows.filter(function (r) { return !r.id; });
    sb.from('agents').update({ enabled: enabled, run_hours: hours, run_days: days, email_subject: subject, email_body: body, updated_at: new Date().toISOString(), updated_by: me.board_slip }).eq('id', a.id).then(function (r) {
      if (r.error) throw new Error(r.error.message);
      return gone.length ? sb.from('agent_recipients').delete().in('id', gone) : { error: null };
    }).then(function (r) {
      if (r.error) throw new Error(r.error.message);
      return Promise.all(changed.map(function (c) { return sb.from('agent_recipients').update({ name: c.name, email: c.email, kind: c.kind }).eq('id', c.id); }));
    }).then(function (res) {
      res.forEach(function (r) { if (r.error) throw new Error(r.error.message); });
      return added.length ? sb.from('agent_recipients').insert(added.map(function (n) { return { agent_id: a.id, name: n.name, email: n.email, kind: n.kind }; })) : { error: null };
    }).then(function (r) {
      if (r.error) throw new Error(/unique|duplicate/i.test(r.error.message) ? 'One of those email addresses is already on the list.' : r.error.message);
      MemberAuth.track && MemberAuth.track('agent_settings', { type: 'agent', id: a.id, label: a.name });
      return loadAgents();
    }).then(function () {
      var nf = document.querySelector('form[data-ag="' + agents.indexOf(agents.filter(function (x) { return x.id === a.id; })[0]) + '"]');
      if (nf) { var n = nf.querySelector('[data-ag-ok]'); n.textContent = 'Saved. The agent uses these settings from its next run.'; n.hidden = false; }
    }).catch(function (ex) {
      showErr(err, ex.message + ' Some changes may not have been saved; reload the page to check.'); btn.disabled = false; btn.textContent = 'Save Changes';
    });
  }
  function setupAgents() {
    loadAgents();
    $('agList').addEventListener('submit', function (e) { var f = e.target.closest('form[data-ag]'); if (!f) return; e.preventDefault(); saveAgent(f); });
    $('agList').addEventListener('click', function (e) {
      if (e.target.closest('[data-ag-addrow]')) { e.target.closest('form').querySelector('tbody').insertAdjacentHTML('beforeend', recipRow(null)); return; }
      if (e.target.closest('[data-ag-delrow]')) e.target.closest('tr').remove();
    });
  }
})();
