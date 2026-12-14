/* Member Portal calendar: a month view of the same events shown under Current Events.
   PortalCalendar.render(element, events) — events are rows from the events table
   (id, title, event_type, starts_at, ends_at, location, vote_closes_at). Dates are
   shown in marina time (Eastern), like everywhere else on the site. */
(function () {
  var TZ = 'America/New_York';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MAX_CHIPS = 3;
  var keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // YYYY-MM-DD of an instant, on the marina's calendar.
  function dayKey(iso) { return keyFmt.format(new Date(iso)); }
  function keyOf(y, m, d) { return y + '-' + pad(m + 1) + '-' + pad(d); }
  function addDays(key, n) {
    var p = key.split('-'), d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return keyOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  function timeText(iso) {
    return new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(' ', '').toLowerCase();
  }
  function typeLabel(t) {
    return window.MemberData && MemberData.eventTypeLabel ? MemberData.eventTypeLabel(t) : t;
  }
  function longDay(key) {
    var p = key.split('-');
    return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }

  // Map each day (YYYY-MM-DD) to the events on it. An event spanning several
  // days appears on each of them; a vote with no start date sits on its closing day.
  function byDay(events) {
    var map = {};
    function put(key, item) { (map[key] = map[key] || []).push(item); }
    (events || []).forEach(function (ev) {
      if (ev.starts_at) {
        var first = dayKey(ev.starts_at), last = ev.ends_at ? dayKey(ev.ends_at) : first;
        if (last < first) last = first;
        for (var k = first, i = 0; k <= last && i < 62; k = addDays(k, 1), i++) {
          put(k, { ev: ev, sort: k === first ? ev.starts_at : '', time: k === first ? timeText(ev.starts_at) : '', cont: k !== first });
        }
      } else if (ev.event_type === 'vote' && ev.vote_closes_at) {
        put(dayKey(ev.vote_closes_at), { ev: ev, sort: ev.vote_closes_at, time: timeText(ev.vote_closes_at), note: 'Voting closes' });
      }
    });
    Object.keys(map).forEach(function (k) {
      map[k].sort(function (a, b) { return (a.sort || '') < (b.sort || '') ? -1 : (a.sort || '') > (b.sort || '') ? 1 : 0; });
    });
    return map;
  }

  function href(ev) { return 'event.html?id=' + encodeURIComponent(ev.id) + (ev.event_type === 'vote' ? '#ballot' : ''); }

  function chip(it) {
    var ev = it.ev;
    return '<a class="cal-chip cal-' + esc(ev.event_type) + '" href="' + href(ev) + '" title="' + esc((it.note ? it.note + ': ' : '') + ev.title) + '">' +
      (it.time ? '<span class="cal-time">' + esc(it.time) + '</span> ' : it.cont ? '<span class="cal-time">cont.</span> ' : '') +
      esc(ev.title) + '</a>';
  }

  function render(el, events) {
    if (!el) return;
    var map = byDay(events);
    var today = dayKey(new Date().toISOString());
    var tp = today.split('-');
    var state = { y: +tp[0], m: +tp[1] - 1, sel: today };

    // Types that actually appear, for the legend.
    var seen = {}, types = [];
    (events || []).forEach(function (ev) { if (!seen[ev.event_type]) { seen[ev.event_type] = 1; types.push(ev.event_type); } });

    function draw() {
      var first = new Date(Date.UTC(state.y, state.m, 1));
      var startDow = first.getUTCDay();
      var days = new Date(Date.UTC(state.y, state.m + 1, 0)).getUTCDate();
      var weeks = Math.ceil((startDow + days) / 7);
      var html = '<div class="cal-head">' +
        '<button type="button" class="cal-nav" data-cal="prev" aria-label="Previous month">&lsaquo;</button>' +
        '<div class="cal-title" aria-live="polite">' + MONTHS[state.m] + ' ' + state.y + '</div>' +
        '<button type="button" class="cal-nav" data-cal="next" aria-label="Next month">&rsaquo;</button>' +
        '<button type="button" class="cal-today" data-cal="today">Today</button></div>';
      html += '<div class="cal-grid" role="grid">';
      DOW.forEach(function (d) { html += '<div class="cal-dow" role="columnheader">' + d + '</div>'; });
      for (var i = 0; i < weeks * 7; i++) {
        var dayNum = i - startDow + 1;
        if (dayNum < 1 || dayNum > days) { html += '<div class="cal-cell cal-empty" aria-hidden="true"></div>'; continue; }
        var key = keyOf(state.y, state.m, dayNum);
        var items = map[key] || [];
        var cls = 'cal-cell' + (key === today ? ' cal-is-today' : '') + (key === state.sel ? ' cal-selected' : '') + (key < today ? ' cal-past' : '') + (items.length ? ' cal-has' : '');
        html += '<div class="' + cls + '" role="gridcell" data-day="' + key + '" tabindex="0" aria-label="' + esc(longDay(key)) + (items.length ? ', ' + items.length + ' event' + (items.length > 1 ? 's' : '') : '') + '">' +
          '<span class="cal-num">' + dayNum + '</span>' +
          '<div class="cal-chips">' + items.slice(0, MAX_CHIPS).map(chip).join('') +
          (items.length > MAX_CHIPS ? '<span class="cal-more">+' + (items.length - MAX_CHIPS) + ' more</span>' : '') + '</div>' +
          (items.length ? '<div class="cal-dots" aria-hidden="true">' + items.slice(0, 4).map(function (it) { return '<i class="cal-' + esc(it.ev.event_type) + '"></i>'; }).join('') + '</div>' : '') +
          '</div>';
      }
      html += '</div>';

      // The selected day's events, in full.
      var sel = map[state.sel] || [];
      html += '<div class="cal-day"><h4>' + esc(longDay(state.sel)) + '</h4>' + (sel.length
        ? '<ul class="cal-day-list">' + sel.map(function (it) {
            var ev = it.ev;
            return '<li><span class="badge badge-' + esc(ev.event_type) + '">' + esc(typeLabel(ev.event_type)) + '</span> ' +
              '<a href="' + href(ev) + '">' + esc(ev.title) + '</a>' +
              '<span class="note"> &middot; ' + esc(it.note ? it.note + ' ' + it.time : it.cont ? 'continues' : it.time) +
              (ev.location ? ' &middot; ' + esc(ev.location) : '') + '</span></li>';
          }).join('') + '</ul>'
        : '<p class="note" style="margin:0">Nothing on the calendar this day.</p>') + '</div>';

      if (types.length) {
        html += '<div class="cal-legend">' + types.map(function (t) {
          return '<span><i class="cal-' + esc(t) + '"></i>' + esc(typeLabel(t)) + '</span>';
        }).join('') + '</div>';
      }
      el.innerHTML = html;
    }

    function pick(key) {
      var p = key.split('-');
      state.sel = key; state.y = +p[0]; state.m = +p[1] - 1;
      draw();
      var c = el.querySelector('[data-day="' + key + '"]');
      if (c) c.focus();
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-cal]');
      if (b) {
        var a = b.getAttribute('data-cal');
        if (a === 'today') { pick(today); return; }
        state.m += a === 'next' ? 1 : -1;
        if (state.m < 0) { state.m = 11; state.y--; }
        if (state.m > 11) { state.m = 0; state.y++; }
        // Keep a day selected in the month being shown.
        state.sel = state.y === +tp[0] && state.m === +tp[1] - 1 ? today : keyOf(state.y, state.m, 1);
        draw();
        return;
      }
      if (e.target.closest('.cal-chip')) return; // follow the link
      var cell = e.target.closest('[data-day]');
      if (cell) pick(cell.getAttribute('data-day'));
    });
    el.addEventListener('keydown', function (e) {
      var cell = e.target.closest && e.target.closest('[data-day]');
      if (!cell) return;
      var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (step) { e.preventDefault(); pick(addDays(cell.getAttribute('data-day'), step)); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(cell.getAttribute('data-day')); }
    });

    draw();
  }

  window.PortalCalendar = { render: render };
})();
