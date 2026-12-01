/* Request a Slip page: checks the form, then sends it to the database (slip_request_submit),
   which saves it and emails the marina office (address set on Admin > Settings). */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var form = $('rqForm');
  if (!form) return;

  function today() {   // today's date in New Bern, as YYYY-MM-DD
    var p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    return p.slice(0, 10);
  }
  $('rqArrive').min = today();
  $('rqDepart').min = today();
  $('rqArrive').addEventListener('change', function () {
    $('rqDepart').min = $('rqArrive').value || today();
    if ($('rqDepart').value && $('rqDepart').value < $('rqArrive').value) $('rqDepart').value = '';
  });

  function fail(msg, el) {
    $('rqError').textContent = msg;
    $('rqError').hidden = false;
    if (el) el.focus();
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    $('rqError').hidden = true;
    var v = function (id) { return $(id).value.trim(); };
    if ($('rqWebsite').value) return;   // filled in by a bot
    if (!v('rqLast')) return fail('Please enter your last name.', $('rqLast'));
    if (!v('rqFirst')) return fail('Please enter your first name.', $('rqFirst'));
    if (!v('rqLength')) return fail('Please enter your boat’s length.', $('rqLength'));
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v('rqEmail'))) return fail('Please enter a valid email address.', $('rqEmail'));
    if (v('rqPhone').replace(/\D/g, '').length < 10) return fail('Please enter a phone number with area code.', $('rqPhone'));
    if (!v('rqArrive')) return fail('Please choose an estimated arrival date.', $('rqArrive'));
    if (v('rqArrive') < today()) return fail('The arrival date is in the past.', $('rqArrive'));
    if (v('rqDepart') && v('rqDepart') < v('rqArrive')) return fail('The departure date is before the arrival date.', $('rqDepart'));

    var cfg = window.MemberAuth && MemberAuth.config;
    if (!cfg) return fail('Something went wrong loading this page. Please refresh and try again, or call (252) 638-0318.');
    $('rqSend').disabled = true;
    $('rqSend').textContent = 'Sending…';
    fetch(cfg.url + '/rest/v1/rpc/slip_request_submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: cfg.key, Authorization: 'Bearer ' + cfg.key },
      body: JSON.stringify({
        p_last: v('rqLast'), p_first: v('rqFirst'), p_plans: v('rqPlans'), p_vessel: v('rqVessel'),
        p_length: v('rqLength'), p_beam: v('rqBeam'), p_draft: v('rqDraft'), p_email: v('rqEmail'), p_phone: v('rqPhone'),
        p_arrival: v('rqArrive'), p_departure: v('rqDepart') || null
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok) throw new Error((body && body.message) || 'The request didn’t go through.');
      });
    }).then(function () {
      $('rqDoneName').textContent = v('rqFirst');
      $('rqDoneEmail').textContent = v('rqEmail');
      form.hidden = true;
      $('rqDone').hidden = false;
      $('rqDone').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }).catch(function (ex) {
      $('rqSend').disabled = false;
      $('rqSend').textContent = 'Send Request';
      fail(ex.message + ' If this keeps happening, please call (252) 638-0318.');
    });
  });
})();
