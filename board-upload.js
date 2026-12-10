/* Upload a Document for Review (board members). The file goes to the website's storage
   (board-reviews/ in marina-docs) and a doc_reviews row with board = true; the "review" function
   emails the chosen board members, and the "board-drive" function copies the file into the
   Google Drive folder picked here. Reviews are then followed on the Board page, Documents tab. */
(function () {
  var D = window.MemberData, sb = null, me = null, board = [], folders = [], driveOn = false;
  function $(id) { return document.getElementById(id); }
  function showErr(msg) { $('upError').textContent = msg || ''; $('upError').hidden = !msg; }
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

  document.addEventListener('DOMContentLoaded', function () {
    MemberAuth.getClient().then(function (client) {
      sb = client;
      return sb.auth.getSession();
    }).then(function (r) {
      if (!r.data.session) {
        $('upStatus').innerHTML = '<p style="margin:0">Please log in with your slip to upload board documents.</p>' +
          '<div class="portal-actions"><button type="button" class="btn btn-gold" id="upLogin">Marina Login</button></div>';
        $('upLogin').addEventListener('click', function () { MemberAuth.openLogin('login'); });
        return;
      }
      return sb.rpc('board_status').then(function (m) {
        me = m.data;
        if (!me || !me.is_board) { $('upStatus').innerHTML = '<p style="margin:0">This page is for the Board of Directors.</p>'; return; }
        return sb.rpc('board_members').then(function (b) {
          board = b.data || [];
          $('upStatus').hidden = true;
          $('upForm').hidden = false;
          setup();
        });
      });
    }).catch(function () {
      $('upStatus').innerHTML = '<p style="margin:0">Something went wrong loading this page. Please try again.</p>';
    });
  });

  /* ---------- form ---------- */
  function remRow(r) {
    return '<div class="br-rem-row"><input type="number" min="0" max="365" name="rem_n" value="' + (r ? r.n : 1) + '">' +
      '<select name="rem_unit"><option value="days"' + (r && r.unit === 'hours' ? '' : ' selected') + '>days</option><option value="hours"' + (r && r.unit === 'hours' ? ' selected' : '') + '>hours</option></select>' +
      '<span class="note">before it&rsquo;s due</span> <button type="button" class="btn-sm btn-danger" data-delrem>Remove</button></div>';
  }
  function setup() {
    $('upWho').innerHTML = board.map(function (b) {
      return '<label><input type="checkbox" name="who" value="' + D.esc(b.slip) + '" checked> ' + D.esc(b.name || b.slip) + '</label>';
    }).join('');
    $('upAll').addEventListener('click', function () { $('upWho').querySelectorAll('input').forEach(function (c) { c.checked = true; }); });
    $('upNone').addEventListener('click', function () { $('upWho').querySelectorAll('input').forEach(function (c) { c.checked = false; }); });
    $('upRems').innerHTML = remRow({ n: 3, unit: 'days' }) + remRow({ n: 1, unit: 'days' });
    $('upAddRem').addEventListener('click', function () { $('upRems').insertAdjacentHTML('beforeend', remRow(null)); });
    $('upRems').addEventListener('click', function (e) { if (e.target.closest('[data-delrem]')) e.target.closest('.br-rem-row').remove(); });
    $('upFile').addEventListener('change', function () {
      var f = $('upFile').files[0];
      if (f && !$('upTitle').value.trim()) $('upTitle').value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    });
    $('upForm').addEventListener('submit', function (e) { e.preventDefault(); save(); });
    loadFolders();
  }

  /* ---------- Google Drive folders ---------- */
  // Folders form a tree under the board's root folder; shown as "Board documents / 2026 / Finance".
  function folderOptions(sel) {
    var kids = {};
    folders.forEach(function (f) { (kids[f.parent_id || ''] = kids[f.parent_id || ''] || []).push(f); });
    var out = [];
    (function walk(pid, depth) {
      (kids[pid] || []).sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (f) {
        out.push('<option value="' + D.esc(f.id) + '"' + (f.id === sel ? ' selected' : '') + '>' +
          new Array(depth + 1).join('    ') + D.esc(f.is_root ? 'Board documents (main folder)' : f.name) + '</option>');
        walk(f.id, depth + 1);
      });
    })('', 0);
    return out.join('');
  }
  function renderDrive(sel) {
    if (!driveOn) return;
    var def = folders.filter(function (f) { return f.is_default; })[0];
    sel = sel || (def && def.id) || (folders[0] && folders[0].id);
    $('upDrive').innerHTML =
      '<div class="br-rem-row"><select id="upFolder" style="min-width:260px"><option value="">Don&rsquo;t save to Google Drive</option>' + folderOptions(sel) + '</select>' +
      '<button type="button" class="btn-sm" id="upMakeDefault">Use this folder by default</button></div>' +
      '<div class="br-rem-row"><input type="text" id="upNewFolder" maxlength="120" placeholder="New folder name" style="width:220px">' +
      '<button type="button" class="btn-sm" id="upAddFolder">+ Make a folder inside the one chosen above</button></div>' +
      '<div class="note" id="upDriveNote">Folders are in the board&rsquo;s Google Drive' + (driveAccount ? ' (' + D.esc(driveAccount) + ')' : '') +
      ', inside &ldquo;New Bern Grand Marina board documents&rdquo;.</div>';
    $('upAddFolder').addEventListener('click', function () {
      var name = $('upNewFolder').value.trim(), parent = $('upFolder').value, b = $('upAddFolder');
      if (!name) { $('upNewFolder').focus(); return; }
      b.disabled = true; b.textContent = 'Making…';
      callFn('board-drive', { action: 'create_folder', parent_id: parent || null, name: name }).then(function (r) {
        return loadFolders(r.id);
      }).catch(function (ex) { alert(ex.message); b.disabled = false; b.textContent = '+ Make a folder inside the one chosen above'; });
    });
    $('upMakeDefault').addEventListener('click', function () {
      var id = $('upFolder').value, b = $('upMakeDefault');
      if (!id) return;
      b.disabled = true;
      callFn('board-drive', { action: 'set_default', id: id }).then(function () { return loadFolders(id); }).then(function () {
        $('upDriveNote').textContent = 'Saved. New uploads will start with this folder.';
      }, function (ex) { alert(ex.message); b.disabled = false; });
    });
  }
  var driveAccount = null;
  function loadFolders(sel) {
    return callFn('board-drive', { action: 'folders' }).then(function (r) {
      driveOn = !!r.connected; driveAccount = r.account; folders = r.folders || [];
      if (!driveOn) {
        $('upDrive').innerHTML = '<p class="note" style="margin:0">Google Drive isn&rsquo;t connected, so the file will only be kept on the website. An admin can connect it under Admin &gt; Maintenance.</p>';
        return;
      }
      renderDrive(sel);
    }, function (ex) {
      driveOn = false;
      $('upDrive').innerHTML = '<p class="member-login-error" style="margin:0">Google Drive folders could not be loaded: ' + D.esc(ex.message) + ' The file will only be kept on the website.</p>';
    });
  }

  /* ---------- save ---------- */
  function save() {
    var f = $('upFile').files[0], title = $('upTitle').value.trim(), btn = $('upSave');
    var who = [].slice.call(document.querySelectorAll('[name=who]:checked')).map(function (c) { return c.value; });
    var ns = document.querySelectorAll('[name=rem_n]'), us = document.querySelectorAll('[name=rem_unit]'), rem = [], seen = {};
    for (var j = 0; j < ns.length; j++) {
      var n = parseInt(ns[j].value, 10);
      if (isNaN(n) || n < 0 || n > 365 || seen[n + us[j].value]) continue;
      seen[n + us[j].value] = 1; rem.push({ n: n, unit: us[j].value });
    }
    rem.sort(function (a, b) { return (b.n * (b.unit === 'days' ? 24 : 1)) - (a.n * (a.unit === 'days' ? 24 : 1)); });
    var due = $('upDueDate').value || null, folder = driveOn && $('upFolder') ? $('upFolder').value : '';
    if (!f) return showErr('Please choose a file.');
    if (!title) return showErr('Please enter a title.');
    if (f.size > 25 * 1024 * 1024) return showErr('That file is larger than 25 MB.');
    if (!who.length) return showErr('Choose at least one board member to review it.');
    if (rem.length && !due) return showErr('Reminders need a due date. Add one, or remove the reminders.');
    showErr('');
    btn.disabled = true; btn.textContent = 'Uploading…';
    var path = 'board-reviews/' + new Date().getFullYear() + '/' + Date.now() + '-' + f.name.normalize('NFKD').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80);
    var myName = (board.filter(function (b) { return b.slip === me.board_slip; })[0] || {}).name || me.board_slip;
    var id = null, notes = [];
    sb.storage.from('marina-docs').upload(path, f, { contentType: f.type || 'application/octet-stream', upsert: false }).then(function (r) {
      if (r.error) throw new Error(/mime/i.test(r.error.message) ? 'That file type is not allowed.' : r.error.message);
      return sb.from('doc_reviews').insert({
        board: true, title: title, message: $('upMessage').value.trim(), due_date: due, due_time: $('upDueTime').value || '17:00',
        reminders: rem, storage_path: path, file_name: f.name, mime_type: f.type || '', size_bytes: f.size,
        created_by: myName, created_by_slip: me.board_slip
      }).select('id').single();
    }).then(function (r) {
      if (r.error) { sb.storage.from('marina-docs').remove([path]); throw new Error(r.error.message); }
      id = r.data.id;
      MemberAuth.track && MemberAuth.track('board_review_upload', { type: 'doc_review', id: id, label: title });
      btn.textContent = 'Emailing reviewers…';
      return callFn('review', { action: 'board_sync', review_id: id, slips: who }).then(function (x) {
        notes.push((x.added || 0) + ' reviewer' + (x.added === 1 ? '' : 's') + ' emailed.');
        if (x.failed) notes.push(x.failed + ' email' + (x.failed === 1 ? '' : 's') + ' could not be sent; use Email again on the Board page.');
        if (x.noEmail && x.noEmail.length) notes.push('No email address on file for ' + x.noEmail.join(', ') + '.');
      }, function (ex) { notes.push('The reviewer emails were not sent: ' + ex.message + ' You can send them from the Board page.'); });
    }).then(function () {
      if (!folder) return;
      btn.textContent = 'Saving to Google Drive…';
      return callFn('board-drive', { action: 'copy', review_id: id, folder_id: folder }).then(function () { notes.push('A copy is in Google Drive.'); },
        function (ex) { notes.push('The Google Drive copy failed: ' + ex.message + ' You can try again from the Board page.'); });
    }).then(function () {
      $('upForm').reset();
      $('upDueTime').value = '17:00';
      $('upRems').innerHTML = remRow({ n: 3, unit: 'days' }) + remRow({ n: 1, unit: 'days' });
      renderDrive(folder);
      $('upDone').innerHTML = '<strong>' + D.esc(title) + '</strong> is uploaded. ' + D.esc(notes.join(' ')) +
        ' <a href="board.html#documents">See it on the Board page &rarr;</a>';
      $('upDone').hidden = false;
      $('upDone').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }).catch(function (ex) { showErr(ex.message); })
      .then(function () { btn.disabled = false; btn.textContent = 'Upload & Email Reviewers'; });
  }
})();
