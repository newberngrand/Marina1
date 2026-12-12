/* Files attached to a set of minutes: photos, scans, PDFs or any document.
   Board members and admins add or remove them at any time, before or after the minutes are
   approved. Each file has a note (what it is, why it is attached), written when it is attached and
   editable later. Members see the files and their notes under the published minutes.

   MinutesAttach.mount(el, sb, { draftId | documentId, canEdit })  - list + Add / Remove
   MinutesAttach.forDocuments(sb, ids)  -> { documentId: [attachments] }  (members' lists)
   MinutesAttach.links(list)  -> HTML of open-file buttons (use with MinutesAttach.handleClick) */
(function () {
  var D = window.MemberData;
  var MAX = 40 * 1024 * 1024;
  var COLS = 'id, draft_id, document_id, storage_path, title, file_name, mime_type, size_bytes, created_at, added_by, note';

  function noteHtml(a) { return a.note ? '<div class="mn-attach-note">' + D.esc(a.note).replace(/\n/g, '<br>') + '</div>' : ''; }
  function safeName(n) { return String(n || 'file').normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80) || 'file'; }

  function links(list) {
    if (!list || !list.length) return '';
    return '<ul class="mn-attach-list">' + list.map(function (a) {
      return '<li><button type="button" class="doc-link mn-attach-open" data-attach-path="' + D.esc(a.storage_path) + '" data-attach-name="' + D.esc(a.file_name) +
        '" data-attach-id="' + D.esc(a.id) + '" data-attach-title="' + D.esc(a.title) + '">' + D.esc(a.title) + '</button>' +
        (a.size_bytes ? ' <span class="note">' + D.esc(D.fileSize(a.size_bytes)) + '</span>' : '') + noteHtml(a) + '</li>';
    }).join('') + '</ul>';
  }

  // Returns true when the click was on an attachment link (and opens it).
  function handleClick(sb, e) {
    var b = e.target.closest('[data-attach-path]');
    if (!b) return false;
    D.openDocument(sb, b.getAttribute('data-attach-path'), b.getAttribute('data-attach-name'),
      { id: b.getAttribute('data-attach-id'), title: b.getAttribute('data-attach-title'), category: 'minutes-attachment' });
    return true;
  }

  function forDocuments(sb, ids) {
    if (!ids || !ids.length) return Promise.resolve({});
    return sb.from('minutes_attachments').select(COLS).in('document_id', ids).order('created_at').then(function (r) {
      var map = {};
      (r.data || []).forEach(function (a) { (map[a.document_id] = map[a.document_id] || []).push(a); });
      return map;
    });
  }

  function mount(el, sb, opts) {
    var key = opts.draftId ? 'draft_id' : 'document_id', id = opts.draftId || opts.documentId, items = [];
    el.classList.add('mn-attach');
    el.innerHTML = '<div class="mn-attach-head"><strong>Attached photos &amp; documents</strong></div>' +
      '<div class="mn-attach-body"><p class="note" style="margin:0">Loading&hellip;</p></div>' +
      (opts.canEdit ? '<div class="mn-attach-add"><label class="mn-attach-newnote-wrap">Notes for the file(s) you attach next (optional)' +
        '<textarea class="mn-attach-newnote" rows="2" maxlength="2000" placeholder="e.g. Treasurer&rsquo;s report handed out at the meeting"></textarea></label>' +
        '<label class="btn-sm" style="cursor:pointer">+ Attach photos or documents&hellip;' +
        '<input type="file" multiple hidden class="mn-attach-input"></label> <span class="note mn-attach-msg"></span></div>' : '') +
      '<div class="member-login-error mn-attach-err" hidden></div>';
    var body = el.querySelector('.mn-attach-body'), errBox = el.querySelector('.mn-attach-err'), msg = el.querySelector('.mn-attach-msg');
    function showErr(m) { errBox.textContent = m || ''; errBox.hidden = !m; }

    function draw() {
      body.innerHTML = items.length ? '<ul class="mn-attach-list">' + items.map(function (a) {
        return '<li class="mn-attach-edit-row"><button type="button" class="doc-link mn-attach-open" data-attach-path="' + D.esc(a.storage_path) +
          '" data-attach-name="' + D.esc(a.file_name) + '" data-attach-id="' + D.esc(a.id) + '" data-attach-title="' + D.esc(a.title) + '">' +
          D.esc(a.title) + '</button>' +
          ' <span class="note">' + (a.size_bytes ? D.esc(D.fileSize(a.size_bytes)) + ' &middot; ' : '') + 'added ' + D.esc(D.fmtWhen(a.created_at)) +
          (a.added_by ? ' by slip ' + D.esc(a.added_by) : '') + '</span>' +
          (opts.canEdit ? ' <button type="button" class="btn-sm" data-attach-note="' + D.esc(a.id) + '">' + (a.note ? 'Edit notes' : 'Add notes') + '</button>' +
            ' <button type="button" class="btn-sm btn-danger" data-attach-del="' + D.esc(a.id) + '">Remove</button>' : '') +
          '<div class="mn-attach-note-slot" data-note-slot="' + D.esc(a.id) + '">' + noteHtml(a) + '</div></li>';
      }).join('') + '</ul>' : '<p class="note" style="margin:0">No files attached yet.</p>';
    }

    function load() {
      return sb.from('minutes_attachments').select(COLS).eq(key, id).order('created_at').then(function (r) {
        if (r.error) { body.innerHTML = ''; showErr(r.error.message); return; }
        items = r.data || []; draw();
      });
    }

    function upload(file, note) {
      if (file.size > MAX) return Promise.reject(new Error(file.name + ' is over 40 MB. Please use a smaller file.'));
      var path = 'minutes-attachments/' + id + '/' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '-' + safeName(file.name);
      return sb.storage.from('marina-docs').upload(path, file, { contentType: file.type || 'application/octet-stream' }).then(function (r) {
        if (r.error) throw new Error(file.name + ': ' + r.error.message);
        return sb.rpc('minutes_attachment_add', {
          p_draft: opts.draftId || null, p_document: opts.documentId || null, p_storage_path: path,
          p_title: file.name.replace(/\.[a-z0-9]{1,6}$/i, ''), p_file_name: file.name, p_mime: file.type || null, p_size: file.size, p_thumb: null, p_note: note || null
        }).then(function (x) {
          if (x.error) { sb.storage.from('marina-docs').remove([path]); throw new Error(file.name + ': ' + x.error.message); }
        });
      });
    }

    el.addEventListener('change', function (e) {
      if (!e.target.classList.contains('mn-attach-input')) return;
      var files = Array.prototype.slice.call(e.target.files || []); e.target.value = '';
      if (!files.length) return;
      showErr(''); var done = 0, errors = [], noteBox = el.querySelector('.mn-attach-newnote'), note = noteBox ? noteBox.value.trim() : '';
      msg.textContent = 'Uploading ' + files.length + ' file' + (files.length > 1 ? 's' : '') + '…';
      files.reduce(function (p, f) {
        return p.then(function () {
          return upload(f, note).then(function () { done++; msg.textContent = 'Uploaded ' + done + ' of ' + files.length + '…'; },
            function (ex) { errors.push(ex.message); });
        });
      }, Promise.resolve()).then(function () {
        msg.textContent = done ? 'Attached ' + done + ' file' + (done > 1 ? 's' : '') + '.' : '';
        if (errors.length) showErr(errors.join(' '));
        if (done && noteBox) noteBox.value = '';
        return load();
      });
    });

    function byId(x) { return items.filter(function (a) { return a.id === x; })[0]; }
    el.addEventListener('click', function (e) {
      var ed = e.target.closest('[data-attach-note]');
      if (ed) {
        var na = byId(ed.getAttribute('data-attach-note')), slot = el.querySelector('[data-note-slot="' + na.id + '"]');
        slot.innerHTML = '<textarea class="mn-attach-edit-note" rows="3" maxlength="2000">' + D.esc(na.note || '') + '</textarea>' +
          '<div><button type="button" class="btn-sm btn-primary-sm" data-note-save="' + na.id + '">Save notes</button> ' +
          '<button type="button" class="btn-sm" data-note-cancel="' + na.id + '">Cancel</button></div>';
        slot.querySelector('textarea').focus();
        return;
      }
      var cancel = e.target.closest('[data-note-cancel]');
      if (cancel) { draw(); return; }
      var save = e.target.closest('[data-note-save]');
      if (save) {
        var sid = save.getAttribute('data-note-save'), text = el.querySelector('[data-note-slot="' + sid + '"] textarea').value;
        save.disabled = true; save.textContent = 'Saving\u2026';
        sb.rpc('minutes_attachment_set_note', { p_id: sid, p_note: text }).then(function (r) {
          if (r.error) { save.disabled = false; save.textContent = 'Save notes'; return showErr(r.error.message); }
          showErr(''); load();
        });
        return;
      }
      var del = e.target.closest('[data-attach-del]');
      if (del) {
        var a = items.filter(function (x) { return x.id === del.getAttribute('data-attach-del'); })[0];
        if (!a || !confirm('Remove "' + a.title + '" from these minutes?\n\nThe Activity Log keeps a record that it was removed.')) return;
        sb.rpc('minutes_attachment_remove', { p_id: a.id }).then(function (r) {
          if (r.error) return showErr(r.error.message);
          if (r.data && r.data.length) sb.storage.from('marina-docs').remove(r.data);
          load();
        });
        return;
      }
      handleClick(sb, e);
    });

    load();
    return { reload: load };
  }

  window.MinutesAttach = { mount: mount, forDocuments: forDocuments, links: links, handleClick: handleClick };
})();
