/* Request Help: any logged-in member (slip owners, cruisers, employees) sends the office a request.
   Fills in the name and email on file (slip owners) and the phone number from the last request.
   The office is emailed about each new request; admins handle them on the Admin page. */
(function () {
  var D = window.MemberData, sb = null, uid = null, shared = false;
  // Opened from an email's Help Desk button (go.html adds ?t=<personal token>): no login needed.
  // Read it now, before the login script tidies it out of the address bar.
  var linkToken = (function () { var t = new URLSearchParams(location.search).get('t') || ''; return /^[0-9a-f-]{36}$/i.test(t) ? t : ''; })();
  // help.html?topic=app opens it as "Suggest a Useful App" (linked from the Useful Apps page);
  // help.html?topic=suggest opens it as the Suggestion Box (the Member Portal's button).
  var mode = new URLSearchParams(location.search).get('topic');
  var appSuggest = mode === 'app', suggestBox = mode === 'suggest', suggesting = appSuggest || suggestBox;
  var APP_TOPIC = 'Suggest a useful app', BOX_TOPIC = 'Suggestion';
  function $(id) { return document.getElementById(id); }
  var STATUS = { new: 'Sent', open: 'Being handled', done: 'Done' };

  document.addEventListener('DOMContentLoaded', function () {
    var pick = appSuggest ? APP_TOPIC : suggestBox ? BOX_TOPIC : 'Other';
    $('hfTopic').innerHTML = D.HELP_TOPICS.map(function (t) { return '<option' + (t === pick ? ' selected' : '') + '>' + D.esc(t) + '</option>'; }).join('');
    if (appSuggest) {
      document.title = 'Suggest a Useful App | New Bern Grand Marina';
      var hero = document.querySelector('.page-hero');
      hero.querySelector('h1').textContent = 'Suggest a Useful App';
      hero.querySelector('h1').nextElementSibling.textContent = 'Know an app other boaters would love? Tell us about it and we may add it to our Useful Apps page.';
      var alert = document.querySelector('#helpBody .board-alert'); if (alert) alert.hidden = true;
      $('hfMessage').placeholder = 'The app\u2019s name, a link to it (or where to find it), and what it\u2019s good for.';
    }
    if (suggestBox) {
      document.title = 'Suggestion Box | New Bern Grand Marina';
      var h = document.querySelector('.page-hero');
      h.querySelector('h1').textContent = 'Suggestion Box';
      h.querySelector('h1').nextElementSibling.textContent = 'Have an idea to make the marina better? We\u2019d love to hear it. Every suggestion is read by the marina office.';
      var al = document.querySelector('#helpBody .board-alert'); if (al) al.hidden = true;
      $('hfTopic').closest('label').hidden = true;
      var msgLabel = $('hfMessage').closest('label'); msgLabel.firstChild.textContent = 'Your suggestion';
      $('hfMessage').placeholder = 'Your idea: something to add, fix or do differently at the marina.';
      $('hfSend').textContent = 'Send Suggestion';
      document.querySelector('#helpMineCard h3').textContent = 'Your recent suggestions';
      var reach = document.querySelector('.help-reach legend'); if (reach) reach.textContent = 'Want us to follow up?';
    }
    MemberAuth.getClient().then(function (client) {
      sb = client;
      return sb.auth.getSession();
    }).then(function (r) {
      if (!r.data.session && linkToken) return openFromLink();
      if (!r.data.session) {
        $('helpStatus').innerHTML = '<p style="margin:0">Please log in with your slip (or your cruiser login) to ' + (suggesting ? 'send a suggestion' : 'request help') + '. ' +
          (suggesting ? '</p>' : 'Or call the marina office at <a href="tel:+12526380318">(252) 638-0318</a>.</p>') +
          '<div class="portal-actions"><button type="button" class="btn btn-gold" id="hpLogin">Marina Login</button></div>';
        $('hpLogin').addEventListener('click', function () { MemberAuth.openLogin('login'); });
        return;
      }
      uid = r.data.session.user.id;
      return sb.rpc('help_defaults').then(function (d) {
        var x = d.data || {};
        $('helpStatus').hidden = true;
        $('helpBody').hidden = false;
        $('hfName').value = x.name || x.last_name || '';
        $('hfEmail').value = x.email || x.last_email || '';
        $('hfPhone').value = x.phone || '';
        // Shared cruiser / staff logins: whoever is using it types their own name and email.
        if (x.member_class && x.member_class !== 'certificated') {
          $('hfName').placeholder = 'Your name'; $('hfEmail').placeholder = 'Your email';
        }
        MemberAuth.track('view_help');
        shared = !!x.shared;   // shared cruiser / transient login: don't list earlier requests (they may be someone else's)
        if (!shared) loadMine();
        quietFocus(x.name ? $('hfMessage') : $('hfName'));
      });
    }).catch(function () {
      $('helpStatus').innerHTML = '<p style="margin:0">Something went wrong loading this page. ' + (suggesting ? 'Please try again later.' : 'Please call the marina office at (252) 638-0318.') + '</p>';
    });

    $('helpForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var err = $('hfError'), btn = $('hfSend');
      err.hidden = true;
      var name = $('hfName').value.trim(), email = $('hfEmail').value.trim(), phone = $('hfPhone').value.trim(), msg = $('hfMessage').value.trim();
      var text = $('hfText').checked, call = $('hfCall').checked;
      function fail(m, el) { err.textContent = m; err.hidden = false; if (el) el.focus(); }
      if (!name) return fail('Please enter your name.', $('hfName'));
      if (!msg) return fail(suggesting ? 'Please write your suggestion.' : 'Please tell us what you need help with.', $('hfMessage'));
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('That email address doesn’t look right.', $('hfEmail'));
      if ((text || call) && phone.replace(/\D/g, '').length < 10) return fail('Please enter your phone number (with area code) so we can text or call you.', $('hfPhone'));
      if (!email && !phone) return fail('Please give an email address or a phone number so we can reach you.', $('hfEmail'));
      btn.disabled = true; btn.textContent = 'Sending…';
      var args = { p_name: name, p_email: email, p_phone: phone, p_text: text, p_call: call, p_topic: $('hfTopic').value, p_message: msg };
      if (!uid) args.p_token = linkToken;
      sb.rpc(uid ? 'help_request_submit' : 'help_request_submit_link', args).then(function (r) {
        btn.disabled = false; btn.textContent = suggestBox ? 'Send Suggestion' : 'Send Request';
        if (r.error) return fail(r.error.message);
        var how = [text ? 'text' : '', call ? 'call' : '', email ? 'email' : ''].filter(Boolean);
        $('hfDone').innerHTML = suggesting
          ? '<strong>Thank you, your suggestion was sent to the marina office.</strong> We read every one.'
          : '<strong>Thank you, your request was sent to the marina office.</strong> ' +
            'We’ll get back to you' + (how.length ? ' by ' + how.join(' or ') : '') + ' as soon as we can.';
        $('hfDone').hidden = false;
        $('hfMessage').value = ''; $('hfTopic').value = pick;
        $('hfDone').scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (!shared && uid) loadMine();
      });
    });
  });

  // No login, but a personal link from a member email: fill in who it was sent to.
  function openFromLink() {
    return sb.rpc('help_token_info', { p_token: linkToken }).then(function (d) {
      var x = d.data;
      if (d.error || !x) {
        $('helpStatus').innerHTML = '<p style="margin:0">This help link has expired. Please call the marina office at <a href="tel:+12526380318">(252) 638-0318</a>, ' +
          'or log in with your slip to request help.</p><div class="portal-actions"><button type="button" class="btn btn-gold" id="hpLogin">Marina Login</button></div>';
        $('hpLogin').addEventListener('click', function () { MemberAuth.openLogin('login'); });
        return;
      }
      $('helpStatus').hidden = true;
      $('helpBody').hidden = false;
      $('hfName').value = x.name || '';
      $('hfEmail').value = x.email || '';
      shared = true;   // no login: don't list earlier requests
      quietFocus(x.name ? $('hfMessage') : $('hfName'));
    });
  }

  // Put the cursor in a box without scrolling the page to it; on phones and tablets, leave it
  // (focusing would pop up the keyboard and jump the page).
  function quietFocus(el) {
    if (!el || (window.matchMedia && matchMedia('(pointer: coarse)').matches)) return;
    try { el.focus({ preventScroll: true }); } catch (e) {}
  }

  function loadMine() {
    var q = sb.from('help_requests').select('created_at, topic, message, status, updated_at').eq('user_id', uid);   // admins can read all; show only this login's
    if (suggestBox) q = q.eq('topic', BOX_TOPIC);
    q.order('created_at', { ascending: false }).limit(5).then(function (r) {
        var rows = r.data || [];
        $('helpMineCard').hidden = !rows.length;
        $('helpMine').innerHTML = rows.map(function (x) {
          return '<div class="help-mine"><div><strong>' + D.esc(x.topic) + '</strong> <span class="note">&middot; ' + D.esc(D.fmtWhen(x.created_at)) + '</span>' +
            ' <span class="help-status help-' + x.status + '">' + STATUS[x.status] + '</span></div>' +
            '<div class="note">' + D.esc(x.message.length > 160 ? x.message.slice(0, 160) + '…' : x.message) + '</div></div>';
        }).join('');
      });
  }
})();
