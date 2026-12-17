/* Member login backed by Supabase.
   Members sign in with their SLIP number and password. Each slip has its own
   Supabase account whose internal login address is built from the slip, so
   ownership can change hands without changing the slip's login.
   "Forgot password" asks for slip + email; the server checks the email
   against the one on file before sending a reset link. */
(function () {
  var SUPABASE_URL = 'https://afejychfqezorwyqfcsh.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_feYqbTeGauYt9xQaQk0mtw_7ZZsFbmM'; // public key; data is protected by database rules
  var SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';
  var PORTAL_PAGE = 'member-portal.html';

  /* ---------- Stay up to date ----------
     The web host lets browsers keep a page for up to 10 minutes. After an update,
     a page can check the tiny version.json file (never cached) and, if the site
     has a newer version than the page was built with, load the fresh copy once. */
  (function () {
    try {
      var me = document.currentScript && document.currentScript.src.match(/[?&]v=([\w.-]+)/);
      var pageVersion = me ? me[1] : null;
      var url = new URL(location.href);
      if (url.searchParams.has('_v')) {           // just refreshed: tidy the address bar
        url.searchParams.delete('_v');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
      if (!pageVersion || window.top !== window.self) return;
      fetch('version.json?ts=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (v) {
          if (!v || !v.v || v.v === pageVersion) return;
          var key = 'ngbm_reloaded_' + v.v;
          if (sessionStorage.getItem(key)) return;  // only try once per version
          sessionStorage.setItem(key, '1');
          var fresh = new URL(location.href);
          fresh.searchParams.set('_v', v.v);       // a new address skips the saved copy
          location.replace(fresh.toString());
        }).catch(function () {});
    } catch (e) {}
  })();

  /* ---------- Activity tracking ----------
     Sends small records to the log: page views, slip-finder searches and
     Reserve clicks for everyone; logins, documents, events, etc. for members.
     Uses a plain request (no login library needed) so it is light for visitors. */
  function visitorId() {
    try {
      var v = localStorage.getItem('ngbm_vid');
      if (!v) {
        v = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
        localStorage.setItem('ngbm_vid', v);
      }
      return v;
    } catch (e) { return null; }
  }
  function storedToken() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && /^sb-.*-auth-token$/.test(k)) {
          var s = JSON.parse(localStorage.getItem(k) || '{}');
          if (s && s.access_token && (!s.expires_at || s.expires_at * 1000 > Date.now() + 30000)) return s.access_token;
        }
      }
    } catch (e) {}
    return null;
  }
  function track(action, o) {
    // Pages shown inside the admin Visit Replay (an iframe) must not add to the log.
    try { if (window.top !== window.self) return Promise.resolve(); } catch (e) { return Promise.resolve(); }
    o = o || {};
    var body = JSON.stringify({
      p_action: action,
      p_target_type: o.type || null,
      p_target_id: o.id != null ? String(o.id) : null,
      p_label: o.label || null,
      p_details: o.details || {},
      p_page: (location.pathname.split('/').pop() || 'index.html'),
      p_visitor: visitorId(),
      p_device: /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'mobile' : 'desktop'
    });
    function send(withToken) {
      var h = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
      var t = withToken ? storedToken() : null;
      if (t) h.Authorization = 'Bearer ' + t;
      return fetch(SUPABASE_URL + '/rest/v1/rpc/log_event', { method: 'POST', headers: h, body: body, keepalive: true })
        .then(function (r) { if ((r.status === 401 || r.status === 403) && t) return send(false); });
    }
    return send(true).catch(function () {});
  }
  // Arrived from a member-email button (go.html adds ?t=<token>): once logged in,
  // record that this person reached the page, then tidy the address bar.
  // Without a login the token stays in the address, so it's recorded after login.
  function emailArrival() {
    var p = new URLSearchParams(location.search), t = p.get('t');
    if (!t || !/^[0-9a-f-]{36}$/i.test(t)) return;
    try { if (window.top !== window.self) return; } catch (e) { return; }
    getClient().then(function (sb) { return sb.rpc('announcement_arrived', { p_token: t }); }).then(function () {
      p.delete('t');
      var q = p.toString();
      history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
    }).catch(function () {});
  }
  // Wait for a log record briefly (e.g. before leaving the page), but never hang.
  function trackThen(action, o) {
    return Promise.race([track(action, o), new Promise(function (ok) { setTimeout(ok, 800); })]);
  }

  var clientPromise = null;
  var overlay = null;

  function slipEmail(slip) {
    return 'slip-' + slip.toLowerCase() + '@members.newberngrand.com';
  }
  function normSlip(v) {
    return String(v || '').trim().toUpperCase().replace(/\s+/g, '');
  }

  // Remove this browser's saved login, whatever state it is in.
  function clearLocalSession() {
    try {
      for (var i = localStorage.length - 1; i >= 0; i--) {
        var k = localStorage.key(i);
        if (k && /^sb-.*-auth-token/.test(k)) localStorage.removeItem(k);
      }
    } catch (e) {}
  }

  // Sign out on this device only (other devices stay signed in). The saved
  // login is always cleared, even if the server no longer knows the session.
  function signOutHere(sb) {
    return Promise.resolve()
      .then(function () { return sb.auth.signOut({ scope: 'local' }); })
      .catch(function () {})
      .then(clearLocalSession);
  }

  function getClient() {
    if (clientPromise) return clientPromise;
    clientPromise = new Promise(function (resolve, reject) {
      function make() {
        var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
          auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
        });
        if (!hasStoredSession()) return resolve(sb);
        // A saved login can go stale (expired, or ended on the server, e.g. a
        // log out elsewhere or a password change). Check it with the server
        // and drop it if it's no longer valid, so the site doesn't look
        // logged in when it isn't.
        sb.auth.getUser().then(function (r) {
          var err = r.error;
          if (err && (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404 ||
                      /session|refresh token|jwt/i.test(err.message || ''))) {
            return signOutHere(sb);
          }
        }).catch(function () {}).then(function () { resolve(sb); });
      }
      if (window.supabase && window.supabase.createClient) return make();
      var s = document.createElement('script');
      s.src = SUPABASE_JS;
      s.onload = make;
      s.onerror = function () { reject(new Error('Could not load the login service. Please check your connection and try again.')); };
      document.head.appendChild(s);
    });
    return clientPromise;
  }

  function buildModal() {
    overlay = document.createElement('div');
    overlay.className = 'member-login-overlay';
    overlay.id = 'memberLoginOverlay';
    overlay.innerHTML =
      '<div class="member-login-modal" role="dialog" aria-modal="true" aria-labelledby="memberLoginTitle">' +
        '<button type="button" class="member-login-close" aria-label="Close">&times;</button>' +
        '<div data-view="login">' +
          '<h3 id="memberLoginTitle">Marina Login</h3>' +
          '<p>Sign in with your slip number and password.</p>' +
          '<form id="memberLoginForm" class="member-form">' +
            '<input type="text" id="memberLoginSlip" placeholder="Slip (e.g. A12)" autocomplete="username" autocapitalize="characters" spellcheck="false" required>' +
            '<input type="password" id="memberLoginPassword" placeholder="Password" autocomplete="current-password" required>' +
            '<div class="member-login-error" id="memberLoginError" hidden></div>' +
            '<button type="submit" class="btn btn-gold">Log In</button>' +
            '<button type="button" class="member-login-textlink" data-go="forgot">Forgot password?</button>' +
          '</form>' +
        '</div>' +
        '<div data-view="forgot" hidden>' +
          '<h3>Reset Password</h3>' +
          '<p>Enter your slip and the email address we have on file. We\'ll email you a link to choose a new password.</p>' +
          '<form id="memberForgotForm" class="member-form">' +
            '<input type="text" id="memberForgotSlip" placeholder="Slip (e.g. A12)" autocapitalize="characters" spellcheck="false" required>' +
            '<input type="email" id="memberForgotEmail" placeholder="Email address" autocomplete="email" required>' +
            '<div class="member-login-error" id="memberForgotError" hidden></div>' +
            '<div class="member-login-note" id="memberForgotDone" hidden></div>' +
            '<button type="submit" class="btn btn-gold">Send Reset Link</button>' +
            '<button type="button" class="member-login-textlink" data-go="login">Back to login</button>' +
          '</form>' +
        '</div>' +
        '<div data-view="newpw" hidden>' +
          '<h3>Choose Your Own Password</h3>' +
          '<p>Welcome! Before you continue, please replace your starting password with one only you know.</p>' +
          '<form id="memberNewPwForm" class="member-form">' +
            '<input type="password" id="memberNewPw1" placeholder="New password (at least 8 characters)" autocomplete="new-password" minlength="8" required>' +
            '<input type="password" id="memberNewPw2" placeholder="Type the new password again" autocomplete="new-password" minlength="8" required>' +
            '<div class="member-login-error" id="memberNewPwError" hidden></div>' +
            '<button type="submit" class="btn btn-gold">Save and Continue</button>' +
            '<button type="button" class="member-login-textlink" id="memberNewPwLogout">Log out instead</button>' +
          '</form>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    wireModal();
  }

  function showView(name) {
    overlay.querySelectorAll('[data-view]').forEach(function (el) {
      el.hidden = el.getAttribute('data-view') !== name;
    });
    var first = overlay.querySelector('[data-view="' + name + '"] input');
    if (first) first.focus();
  }

  function setBusy(form, busy) {
    var btn = form.querySelector('button[type="submit"]');
    btn.disabled = busy;
    btn.style.opacity = busy ? '0.7' : '';
  }

  function showError(el, msg) {
    el.textContent = msg;
    el.hidden = !msg;
  }

  function wireModal() {
    overlay.querySelector('.member-login-close').addEventListener('click', function () { closeModal(true); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeModal(true); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && overlay.classList.contains('open')) closeModal(true);
    });

    // Required new password (slip owners still on a starting password).
    var newPwForm = document.getElementById('memberNewPwForm');
    newPwForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var p1 = document.getElementById('memberNewPw1').value, p2 = document.getElementById('memberNewPw2').value;
      var errorEl = document.getElementById('memberNewPwError');
      showError(errorEl, '');
      if (p1.length < 8) { showError(errorEl, 'Please use at least 8 characters.'); return; }
      if (p1 !== p2) { showError(errorEl, 'The two passwords don\'t match. Please type them again.'); return; }
      setBusy(newPwForm, true);
      getClient().then(function (sb) { return sb.auth.updateUser({ password: p1 }); }).then(function (res) {
        if (res.error) {
          throw new Error(/different from the old/i.test(res.error.message || '') ?
            'Please choose a password different from your starting one.' : res.error.message);
        }
        newPwForm.reset();
        return trackThen('change_password', { details: { required: true } }).then(function () {
          var done = pwDone; pwDone = null;
          overlay.classList.remove('forced');
          closeModal(false);
          if (done) done();
        });
      }).catch(function (err) {
        showError(errorEl, err.message || 'Something went wrong. Please try again.');
      }).then(function () { setBusy(newPwForm, false); });
    });
    document.getElementById('memberNewPwLogout').addEventListener('click', function () { logOut(); });
    overlay.querySelectorAll('[data-go]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.getAttribute('data-go') === 'forgot') {
          document.getElementById('memberForgotSlip').value = document.getElementById('memberLoginSlip').value;
        }
        showView(b.getAttribute('data-go'));
      });
    });

    var loginForm = document.getElementById('memberLoginForm');
    loginForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var slip = normSlip(document.getElementById('memberLoginSlip').value);
      var pwInput = document.getElementById('memberLoginPassword');
      var errorEl = document.getElementById('memberLoginError');
      showError(errorEl, '');
      if (!/^[A-Z0-9-]+$/.test(slip)) { showError(errorEl, 'Please enter a valid slip number.'); return; }
      setBusy(loginForm, true);
      getClient().then(function (sb) {
        return sb.auth.signInWithPassword({ email: slipEmail(slip), password: pwInput.value }).then(function (res) {
          if (res.error) {
            track('login_failed', { type: 'slip', id: slip, label: slip });
            throw new Error('Incorrect slip or password. Please try again.');
          }
          return sb.from('members').select('slip, active, is_admin, member_class, password_changed_at').eq('slip', slip).maybeSingle().then(function (m) {
            if (!m.data || !m.data.active) {
              return signOutHere(sb).then(function () {
                throw new Error('This slip\'s member access is not active. Please contact the marina office.');
              });
            }
            markActive(true);
            return trackThen('login', { type: 'slip', id: slip, label: slip }).then(function () {
              // Still on the starting password: choose a new one first, then straight in.
              return needsNewPassword(m.data) ? requireNewPassword() : closeModal(false);
            }).then(function () {
              if (document.body.hasAttribute('data-member-portal')) window.location.reload();
              else window.location.href = PORTAL_PAGE;
            });
          });
        });
      }).catch(function (err) {
        showError(errorEl, err.message);
        pwInput.value = '';
        pwInput.focus();
      }).then(function () { setBusy(loginForm, false); });
    });

    var forgotForm = document.getElementById('memberForgotForm');
    forgotForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var slip = normSlip(document.getElementById('memberForgotSlip').value);
      var email = document.getElementById('memberForgotEmail').value.trim();
      var errorEl = document.getElementById('memberForgotError');
      var doneEl = document.getElementById('memberForgotDone');
      showError(errorEl, '');
      doneEl.hidden = true;
      setBusy(forgotForm, true);
      track('reset_requested', { type: 'slip', id: slip, label: slip });
      fetch(SUPABASE_URL + '/functions/v1/request-password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY },
        body: JSON.stringify({ slip: slip, email: email })
      }).then(function (r) {
        return r.json().then(function (body) {
          if (!r.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
          doneEl.textContent = body.message + ' Be sure to check your spam folder. If you no longer have access to that email, please call the marina office.';
          doneEl.hidden = false;
        });
      }).catch(function (err) {
        showError(errorEl, err.message || 'Something went wrong. Please try again.');
      }).then(function () { setBusy(forgotForm, false); });
    });
  }

  function openModal(view) {
    if (!overlay) buildModal();
    overlay.classList.add('open');
    showView(view || 'login');
  }

  // Slip owners (not shared cruiser/staff logins, not the board admin account) who have
  // never chosen their own password must do so before using the member pages.
  function needsNewPassword(m) {
    return !!m && m.active && !m.is_admin && (m.member_class || 'certificated') === 'certificated' && !m.password_changed_at;
  }
  // Shows the required "choose your own password" screen; resolves once it is saved.
  var pwDone = null;
  function requireNewPassword() {
    return new Promise(function (resolve) {
      pwDone = resolve;
      openModal('newpw');
      overlay.classList.add('forced');
    });
  }
  // Already signed in (e.g. left the screen earlier without choosing): ask again on any page.
  function checkPasswordRequired(sb, user) {
    if (/reset-password\.html$/.test(location.pathname)) return;   // that page sets a new password itself
    sb.from('members').select('active, is_admin, member_class, password_changed_at').eq('user_id', user.id).maybeSingle()
      .then(function (r) { if (needsNewPassword(r.data)) requireNewPassword(); }).catch(function () {});
  }

  function closeModal(returnHome) {
    if (overlay && overlay.classList.contains('forced')) return;   // a new password is required first
    if (overlay) overlay.classList.remove('open');
    if (returnHome && document.body.hasAttribute('data-member-portal')) {
      getClient().then(function (sb) { return sb.auth.getSession(); }).then(function (r) {
        if (!r.data.session) window.location.href = 'index.html';
      }).catch(function () { window.location.href = 'index.html'; });
    }
  }

  // Shared with member-portal.html and reset-password.html.
  // Marina Chat opens in its own small window, so people can keep using the site (or other
  // programs) while they chat. Phones and blocked pop-ups just open the chat page instead.
  function openChat(e) {
    if (window.innerWidth < 700 || /[?&]popout=1/.test(location.search)) return;   // phones: normal page
    var w = window.open('', 'marinaChat', 'width=440,height=720,resizable=yes,scrollbars=yes');
    if (!w) return;   // pop-up blocked: let the link open the page
    if (e) e.preventDefault();
    try { if (!/chat\.html/.test(w.location.href)) w.location.href = 'chat.html?popout=1'; }
    catch (x) { w.location.href = 'chat.html?popout=1'; }
    w.focus();
    return w;
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="chat.html"]');
    if (a && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.button === 0) openChat(e);
  });

  window.MemberAuth = {
    openChat: openChat,
    getClient: getClient, openLogin: openModal, slipEmail: slipEmail, hasSession: hasStoredSession,
    signOut: function () { return getClient().then(signOutHere, function () { clearLocalSession(); }); },
    logOut: logOut,
    // Counts as activity for the 30-minute automatic logout. Text editors (TinyMCE) type
    // inside their own frame, which the page's own activity listeners never hear.
    stillHere: function () { markActive(false); },
    track: track,
    config: { url: SUPABASE_URL, key: SUPABASE_KEY }
  };

  function slipFromUser(user) {
    var s = (user.user_metadata && user.user_metadata.slip) || '';
    if (!s && user.email) {
      var m = /^slip-([^@]+)@/.exec(user.email);
      if (m) s = m[1];
    }
    return String(s).toUpperCase();
  }

  function logOut(reason) {
    var btn = document.getElementById('memberBarLogout');
    if (btn) { btn.disabled = true; btn.textContent = 'Logging out…'; }
    trackThen('logout')
      .then(function () { return getClient(); })
      .then(signOutHere, function () { clearLocalSession(); })
      .catch(function () { clearLocalSession(); })
      .then(function () { window.location.replace(reason === 'idle' ? 'index.html?loggedout=idle' : 'index.html'); });
  }

  /* ---------- Automatic logout after 30 minutes without activity ----------
     Activity = opening a page, clicking, typing, scrolling or touching the screen.
     The time is shared between tabs, so working in one tab keeps the others alive. */
  var IDLE_LIMIT = 30 * 60 * 1000, IDLE_KEY = 'ngbm_last_active', lastMark = 0;
  function markActive(force) {
    var now = Date.now();
    if (!force && now - lastMark < 15000) return;   // no need to write more than every 15 s
    lastMark = now;
    try { localStorage.setItem(IDLE_KEY, String(now)); } catch (e) {}
  }
  function idleTooLong() {
    var last = 0;
    try { last = +localStorage.getItem(IDLE_KEY) || 0; } catch (e) {}
    return last > 0 && Date.now() - last > IDLE_LIMIT;
  }
  function showIdleNotice() {
    if (document.getElementById('idleNotice')) return;
    var n = document.createElement('div');
    n.id = 'idleNotice';
    n.className = 'idle-notice';
    n.setAttribute('role', 'status');
    n.innerHTML = 'For your security, you were logged out after 30 minutes without activity. ' +
      '<button type="button">OK</button>';
    n.querySelector('button').addEventListener('click', function () { n.remove(); });
    document.body.appendChild(n);
    setTimeout(function () { if (n.parentNode) n.remove(); }, 15000);
  }
  function startIdleWatch() {
    ['click', 'keydown', 'scroll', 'touchstart', 'mousemove', 'input'].forEach(function (ev) {
      window.addEventListener(ev, function () { markActive(false); }, { passive: true, capture: true });
    });
    setInterval(function () {
      if (hasStoredSession() && idleTooLong()) logOut('idle');
    }, 30000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && hasStoredSession() && idleTooLong()) logOut('idle');
    });
  }

  // "Logged in as slip X" bar plus Log Out, shown on every page while signed in.
  function showSignedIn(user) {
    var slip = slipFromUser(user);
    showBackBar();
    if (!slip || document.getElementById('memberBar')) return;
    var bar = document.createElement('div');
    bar.className = 'member-bar';
    bar.id = 'memberBar';
    bar.innerHTML =
      '<div class="container">' +
        '<span id="memberBarWho">Logged in as <strong>Slip ' + slip.replace(/[^A-Z0-9-]/g, '') + '</strong></span>' +
        '<span class="member-bar-links">' +
          '<a href="member-portal.html">Member Portal</a>' +
          '<a href="chat.html" id="memberBarChat">Chat</a>' +
          '<button type="button" id="memberBarLogout">Log Out</button>' +
        '</span>' +
      '</div>';
    var header = document.querySelector('.site-header');
    if (header && header.parentNode) header.parentNode.insertBefore(bar, header);
    else document.body.insertBefore(bar, document.body.firstChild);
    document.getElementById('memberBarLogout').addEventListener('click', logOut);
    // How many people are in Marina Chat right now, beside the Chat link.
    getClient().then(function (sb) { return sb.rpc('chat_online'); }).then(function (r) {
      var n = r && r.data && r.data.count, a = document.getElementById('memberBarChat');
      if (a && n) { a.innerHTML = 'Chat <span class="member-bar-online">' + n + ' online</span>'; a.title = n + ' in Marina Chat now'; }
    }).catch(function () {});

    // Owners with several slips (same email on file) see all of them.
    getClient().then(function (sb) { return sb.rpc('my_slips'); }).then(function (r) {
      var rows = (r && r.data) || [];
      if (rows.length < 2) return;
      var list = rows.map(function (x) { return String(x.slip).replace(/[^A-Z0-9-]/g, ''); });
      var shown = list.length > 6 ? list.slice(0, 6).join(', ') + ' +' + (list.length - 6) + ' more' : list.join(', ');
      document.getElementById('memberBarWho').innerHTML = 'Logged in as <strong>Slip ' + list[0] +
        '</strong> &middot; Your slips: <strong>' + shown + '</strong>';
    }).catch(function () {});

    var trigger = document.getElementById('memberLoginTrigger');
    if (trigger) {
      var svg = trigger.querySelector('svg');
      trigger.textContent = ' Member Portal';
      if (svg) trigger.insertBefore(svg, trigger.firstChild);
    }

  }

  function hasStoredSession() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        if (/^sb-.*-auth-token$/.test(localStorage.key(i))) return true;
      }
    } catch (e) {}
    return false;
  }

  /* ---------- Back / Member Portal bar ----------
     A slim bar at the bottom of the site header (so it stays on screen while scrolling):
     "Back" when the visitor came from another page of this site, and "Member Portal" for
     anyone logged in (except on the portal itself). Hidden when there's nothing to show. */
  function backBar() {
    var header = document.querySelector('header.site-header');
    if (!header || window.top !== window.self || document.getElementById('backBar')) return;
    var cameFrom = '';
    try {
      var ref = document.referrer ? new URL(document.referrer) : null;
      if (ref && ref.origin === location.origin && ref.pathname !== location.pathname) cameFrom = ref.pathname;
    } catch (e) {}
    var onPortal = /member-portal\.html$/.test(location.pathname);
    var bar = document.createElement('nav');
    bar.className = 'back-bar';
    bar.id = 'backBar';
    bar.setAttribute('aria-label', 'Go back');
    bar.innerHTML = '<div class="container">' +
      (cameFrom ? '<a href="' + cameFrom.replace(/"/g, '') + '" class="back-pill" id="backBarBack">&larr; Back</a>' : '') +
      (!onPortal ? '<a href="' + PORTAL_PAGE + '" class="back-pill" id="backBarPortal" hidden>Member Portal</a>' : '') +
      '</div>';
    header.appendChild(bar);
    var back = document.getElementById('backBarBack');
    // Going back keeps the earlier page as it was (where you'd scrolled to, what was open).
    if (back) back.addEventListener('click', function (e) { if (history.length > 1) { e.preventDefault(); history.back(); } });
    showBackBar();
  }
  function showBackBar() {
    var bar = document.getElementById('backBar'), portal = document.getElementById('backBarPortal');
    if (!bar) return;
    if (portal) portal.hidden = !hasStoredSession();
    bar.hidden = !bar.querySelector('.back-pill:not([hidden])');
  }

  document.addEventListener('DOMContentLoaded', function () {
    backBar();
    // Public counts: every page view, Request a Slip button clicks, slip-finder searches.
    track('page_view', { type: 'page', label: document.title });
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href*="marinago.com"], a[href^="request-slip.html"]');
      if (a) track('reserve_click', { type: 'link', label: (a.textContent || '').trim().slice(0, 80) || 'Request a Slip' });
    }, true);
    window.addEventListener('slipsearch', function (e) {
      var d = e.detail || {};
      if (!d.query) return;
      track('slip_search', { type: 'slip', id: d.slip || d.query, label: d.slip || String(d.query || '').toUpperCase(),
        details: { found: !!d.found, query: d.query, from_link: !!d.fromLink } });
    });
    // Logged out for inactivity? Say so once, then tidy the address.
    if (/[?&]loggedout=idle/.test(location.search)) {
      showIdleNotice();
      history.replaceState(null, '', location.pathname + location.hash);
    }
    // A saved login that has sat unused for 30+ minutes ends before anything shows.
    if (hasStoredSession() && idleTooLong() && window.top === window.self) {
      clearLocalSession();
      showBackBar();
      getClient().then(signOutHere).catch(function () {});
      showIdleNotice();
      if (document.body.hasAttribute('data-member-portal')) { window.location.replace('index.html?loggedout=idle'); return; }
    }
    if (window.top === window.self) { markActive(true); startIdleWatch(); }
    // Only load the login service for visitors who have signed in before.
    if (hasStoredSession()) {
      getClient().then(function (sb) {
        sb.auth.onAuthStateChange(function (evt) {
          if (evt === 'SIGNED_OUT') {
            var bar = document.getElementById('memberBar');
            if (bar) bar.remove();
            showBackBar();
          }
        });
        return sb.auth.getSession();
      }).then(function (r) {
        if (r.data.session) {
          showSignedIn(r.data.session.user); emailArrival();
          if (window.top === window.self) getClient().then(function (sb) { checkPasswordRequired(sb, r.data.session.user); });
        }
      }).catch(function () {});
    }

    var trigger = document.getElementById('memberLoginTrigger');
    if (trigger) {
      trigger.addEventListener('click', function (e) {
        e.preventDefault();
        getClient().then(function (sb) { return sb.auth.getSession(); }).then(function (r) {
          if (r.data.session) window.location.href = PORTAL_PAGE;
          else openModal('login');
        }).catch(function () { openModal('login'); });
      });
    }
  });
})();
