/* Document Library (library.html), for the board and admins.
   Documents have versions, approvals (approvers, how many must approve, due date, reminders),
   an owner and a "review by" date with reminder emails, and can be published to Marina Documents.
   Documents can be edited online (Word and text files are converted): saved as a new version, or as
   a suggestion under the person's name that others can compare, accept or decline.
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
    reminder_added: 'Reminder added', reminder_removed: 'Reminder removed',
    suggested: 'Suggested edits', suggestion_updated: 'Updated suggested edits', suggestion_accepted: 'Accepted suggested edits',
    suggestion_declined: 'Declined suggested edits', suggestion_withdrawn: 'Withdrew suggested edits',
    categories: 'Categories', editable: 'Online editing', imported: 'Moved from the Board page', earlier_review: 'Earlier review response'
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

  // Reading versions. Word files are converted to HTML (some formatting is lost); text files become
  // paragraphs; versions written online are stored as HTML. Comparing works on the text of the HTML,
  // so a Word version and an online version compare cleanly.
  function T() { return window.MinutesTools; }
  function isOnline(v) { return /\.html$/i.test(v.file_name || ''); }
  function canEditOnline(v) { return /\.(docx|txt|md|html)$/i.test(v.file_name || ''); }
  function canCompare(v) { return /\.(docx|txt|csv|md|html)$/i.test(v.file_name || ''); }
  function textToHtml(s) {
    return String(s || '').replace(/\r/g, '').split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean)
      .map(function (x) { return '<p>' + esc(x) + '</p>'; }).join('');
  }
  // The text of some HTML, one line per paragraph, heading, list item or table cell.
  function htmlToText(html) {
    var doc = new DOMParser().parseFromString('<div>' + (html || '') + '</div>', 'text/html'), root = doc.body.firstChild;
    root.querySelectorAll('script,style,template').forEach(function (x) { x.remove(); });
    root.querySelectorAll('br').forEach(function (b) { b.replaceWith('\n'); });
    root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,td,th,div,blockquote,pre').forEach(function (el) { el.append('\n'); });
    return root.textContent;
  }
  function versionHtml(v) {
    return sb.storage.from('library').download(v.storage_path).then(function (r) {
      if (r.error) throw new Error('Couldn’t read version ' + v.version + ': ' + r.error.message);
      if (/\.docx$/i.test(v.file_name)) return T().wordToHtml(r.data);
      return r.data.text().then(function (s) { return isOnline(v) ? s : textToHtml(s); });
    });
  }
  function versionText(v) { return versionHtml(v).then(htmlToText); }
  // The latest version of a document open for online editing (not archived) can be edited here.
  function canEditHere(d, v) { return d.status !== 'archived' && d.editable && v.version === d.current_version && canEditOnline(v); }
  function isPdf(v) { return /\.pdf$/i.test(v.file_name || ''); }

  // PDFs: their text is read with pdf.js and rebuilt into paragraphs (a PDF only stores lines of
  // text at positions on the page). Larger text becomes headings, bullet lines become lists, and
  // page numbers are dropped. Scanned PDFs are pictures with no text: those are read with text
  // recognition instead (see "Photos and scanned PDFs" below).
  var PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/', pdfLoading = null;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfLoading) pdfLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = function () { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; resolve(window.pdfjsLib); };
      s.onerror = function () { pdfLoading = null; reject(new Error('Couldn’t load the PDF reader. Check your internet connection.')); };
      document.head.appendChild(s);
    });
    return pdfLoading;
  }
  function pdfToHtml(blob) {
    return loadPdfJs().then(function (lib) {
      return blob.arrayBuffer().then(function (buf) { return lib.getDocument({ data: buf }).promise; });
    }).then(function (pdf) {
      var all = [], chain = Promise.resolve();
      for (var n = 1; n <= pdf.numPages; n++) (function (n) {
        chain = chain.then(function () { return pdf.getPage(n); }).then(function (pg) {
          return pg.getTextContent().then(function (tc) { all.push({ items: tc.items, height: pg.view[3] - pg.view[1] }); });
        });
      })(n);
      return chain.then(function () { return pdfItemsToHtml(all); });
    });
  }
  function pdfItemsToHtml(pages, emptyMsg) {
    var lines = [];
    pages.forEach(function (pgx, pi) {
      var items = pgx.items, cur = null, start = lines.length;
      items.forEach(function (it) {
        if (typeof it.str !== 'string') return;
        var y = it.transform[5], x = it.transform[4], h = Math.abs(it.transform[3]) || it.height || 0;
        if (cur && it.str.trim() && Math.abs(cur.y - y) > Math.max(2, Math.min(h, cur.h) * 0.5)) { lines.push(cur); cur = null; }
        if (!cur) cur = { text: '', y: y, h: 0, page: pi, endX: null };
        if (cur.text && it.str && !/\s$/.test(cur.text) && !/^\s/.test(it.str) && cur.endX != null && x - cur.endX > h * 0.15) cur.text += ' ';
        cur.text += it.str;
        if (it.str.trim()) cur.h = Math.max(cur.h, h);
        cur.endX = x + (it.width || 0);
        if (it.hasEOL) { lines.push(cur); cur = null; }
      });
      if (cur) lines.push(cur);
      // Top to bottom (the text order inside a PDF isn't always the reading order), and note which
      // lines sit in the page's top or bottom margin, where headers and footers go.
      var mine = lines.splice(start).sort(function (a, b) { return b.y - a.y; });
      mine.forEach(function (l) { l.edge = l.y > pgx.height * 0.9 || l.y < pgx.height * 0.1; });
      Array.prototype.push.apply(lines, mine);
    });
    // Drop headers and footers: margin lines that repeat on most pages, and page numbers.
    var seen = {};
    lines.forEach(function (l) {
      l.key = l.text.replace(/\s+/g, ' ').trim().replace(/\d+/g, '#');
      if (l.edge && l.key) (seen[l.key] = seen[l.key] || {})[l.page] = 1;
    });
    var need = Math.max(2, Math.ceil(pages.length / 2));
    lines = lines.filter(function (l) {
      if (!l.edge) return true;
      if (/\bpage\s*#\s*(of|\/)\s*#/i.test(l.key)) return false;
      return !(pages.length > 1 && Object.keys(seen[l.key] || {}).length >= need);
    });
    lines = lines.filter(function (l) {
      l.text = l.text.replace(/\s+/g, ' ').trim();
      return l.text && !/^(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?$/i.test(l.text);
    });
    if (lines.reduce(function (s, l) { return s + l.text.length; }, 0) < 20) {
      var e = new Error(emptyMsg || 'This PDF has no text to convert.');
      e.noText = true;
      throw e;
    }
    // Body text size: the size most of the text is in. Line spacing: the usual gap between lines.
    var sizes = {};
    lines.forEach(function (l) { var k = Math.round(l.h * 2) / 2; sizes[k] = (sizes[k] || 0) + l.text.length; });
    var body = +Object.keys(sizes).sort(function (a, b) { return sizes[b] - sizes[a]; })[0] || 10;
    var gaps = [];
    for (var i = 1; i < lines.length; i++) {
      var g = lines[i - 1].y - lines[i].y;
      if (lines[i].page === lines[i - 1].page && g > 0 && g < body * 3) gaps.push(g);
    }
    gaps.sort(function (a, b) { return a - b; });
    var step = gaps.length ? gaps[Math.floor(gaps.length / 2)] : body * 1.3;
    var lens = lines.filter(function (l) { return Math.abs(l.h - body) < 1; }).map(function (l) { return l.text.length; }).sort(function (a, b) { return a - b; });
    var full = lens.length ? lens[Math.floor(lens.length * 0.85)] : 80;
    var BULLET = /^([•●▪◦‣·■]|[-–*](?=\s))\s*/;
    var NUMBERED = /^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,5}[.)]|(Section|Article|ARTICLE|SECTION)\s+[\dIVXivx]+)\s/;
    var blocks = [], prev = null;
    lines.forEach(function (l) {
      var head = l.h >= body * 1.2 && l.text.length < 150;
      var bullet = BULLET.test(l.text), last = blocks[blocks.length - 1];
      var gap = prev && prev.page === l.page ? prev.y - l.y : null;
      var fresh = !last || bullet || NUMBERED.test(l.text);
      if (!fresh) {
        if (head !== (last.tag !== 'p' && last.tag !== 'li')) fresh = true;
        else if (head) fresh = Math.abs(l.h - prev.h) > 1 || gap == null || gap > step * 1.8;
        else if (gap == null) fresh = /[.!?:;]["”)]?$/.test(last.text);
        else fresh = gap > step * 1.45 || gap < 0 || (prev.text.length < full * 0.7 && /[.!?:]["”)]?$/.test(prev.text));
      }
      if (fresh) blocks.push({ tag: head ? (l.h >= body * 1.45 ? 'h2' : 'h3') : bullet ? 'li' : 'p', text: l.text.replace(BULLET, '') });
      else if (/[a-z]-$/.test(last.text) && /^[a-z]/.test(l.text)) last.text = last.text.slice(0, -1) + l.text;
      else last.text += ' ' + l.text;
      prev = l;
    });
    var html = '', inList = false;
    blocks.forEach(function (b) {
      if (b.tag === 'li' && !inList) { html += '<ul>'; inList = true; }
      if (b.tag !== 'li' && inList) { html += '</ul>'; inList = false; }
      html += '<' + b.tag + '>' + esc(b.text) + '</' + b.tag + '>';
    });
    return html + (inList ? '</ul>' : '');
  }
  /* Photos and scanned PDFs: the text is recognized from the picture (OCR) with Tesseract.js, right in
     the browser. It's free and nothing is sent anywhere, but it can misread things, so the copy always
     gets checked before it's saved. Works best on a flat, well-lit, straight-on page of printed text.
     The recognized lines go through the same paragraph/heading/list rebuilding as PDF text. */
  function isImage(v) { return /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif)$/i.test(v.file_name || ''); }
  function canConvert(v) { return isPdf(v) || isImage(v); }
  var TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js', tessLoading = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!tessLoading) tessLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = TESS;
      s.onload = function () { resolve(window.Tesseract); };
      s.onerror = function () { tessLoading = null; reject(new Error('Couldn’t load text recognition. Check your internet connection.')); };
      document.head.appendChild(s);
    });
    return tessLoading;
  }
  // A photo, drawn onto a canvas (the browser turns it the right way up), at most 3000 pixels across.
  function imageToCanvas(blob, name) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob), img = new Image();
      img.onload = function () {
        var k = Math.min(1, 3000 / Math.max(img.naturalWidth, img.naturalHeight));
        var c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        var g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error(/\.hei[cf]$/i.test(name || '')
          ? 'This photo is in Apple’s HEIC format, which this browser can’t open. Try again on an iPhone, iPad or Mac, or upload the photo as a JPG.'
          : 'Couldn’t open this picture.'));
      };
      img.src = url;
    });
  }
  // Read pages one at a time: getPage(n) gives page n's canvas (1-based). progress(text) shows how far along.
  function ocrPages(count, getPage, progress) {
    var worker = null, cur = 1, pages = [];
    var label = function (pct) { return 'Reading ' + (count > 1 ? 'page ' + cur + ' of ' + count : 'the picture') + (pct != null ? '… ' + pct + '%' : '…'); };
    progress('Loading text recognition…');
    return loadTesseract().then(function (T) {
      return T.createWorker('eng', 1, { logger: function (m) {
        if (m.status === 'recognizing text') progress(label(Math.round((m.progress || 0) * 100)));
      } });
    }).then(function (w) {
      worker = w;
      var chain = Promise.resolve();
      for (var n = 1; n <= count; n++) (function (n) {
        chain = chain.then(function () { cur = n; progress(label()); return getPage(n); }).then(function (c) {
          return worker.recognize(c, {}, { blocks: true }).then(function (r) {
            var H = c.height, items = [];
            (r.data.blocks || []).forEach(function (b) {
              (b.paragraphs || []).forEach(function (pa) {
                (pa.lines || []).forEach(function (l) {
                  // Bullet dots are often read as », «, +, *, © or a lone e/o: put the dot back.
                  var t = (l.text || '').replace(/\s+/g, ' ').trim()
                    .replace(/^[»«+*·●▪■◦©®°](?= \S)/, '•').replace(/^[eo](?= [A-Z])/, '•');
                  if (!t || l.confidence < 30) return;
                  var h = (l.rowAttributes && l.rowAttributes.row_height) || (l.bbox.y1 - l.bbox.y0);
                  // In the same shape as PDF text: y counts up from the bottom of the page.
                  items.push({ str: t, transform: [1, 0, 0, h, l.bbox.x0, H - l.bbox.y1], width: l.bbox.x1 - l.bbox.x0, hasEOL: true });
                });
              });
            });
            pages.push({ items: items, height: H });
            c.width = c.height = 0;
          });
        });
      })(n);
      return chain;
    }).then(function () {
      worker.terminate();
      return pages;
    }, function (e) {
      if (worker) worker.terminate();
      throw e;
    });
  }
  var OCR_EMPTY = 'No text could be read from this. Try a clearer photo: flat, well lit, straight on, with the whole page in view.';
  function imageToHtml(blob, name, progress) {
    return ocrPages(1, function () { return imageToCanvas(blob, name); }, progress)
      .then(function (pages) { return pdfItemsToHtml(pages, OCR_EMPTY); });
  }
  // A PDF with no text (a scan): draw each page and read it.
  function scannedPdfToHtml(blob, progress) {
    var pdf;
    return loadPdfJs().then(function (lib) {
      return blob.arrayBuffer().then(function (buf) { return lib.getDocument({ data: buf }).promise; });
    }).then(function (doc) {
      pdf = doc;
      if (pdf.numPages > 40) throw new Error('This scanned PDF has ' + pdf.numPages + ' pages; text recognition is limited to 40. Split it into smaller files, or upload a Word copy.');
      return ocrPages(pdf.numPages, function (n) {
        return pdf.getPage(n).then(function (pg) {
          var vp = pg.getViewport({ scale: Math.min(2.5, 2500 / Math.max(pg.view[2], pg.view[3])) });
          var c = document.createElement('canvas');
          c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
          var g = c.getContext('2d');
          g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          return pg.render({ canvasContext: g, viewport: vp }).promise.then(function () { return c; });
        });
      }, progress);
    }).then(function (pages) { return pdfItemsToHtml(pages, OCR_EMPTY); });
  }
  // Text of a PDF or picture version -> { html, how: 'pdf' | 'scan' | 'photo' }.
  function convertVersion(v, progress) {
    return sb.storage.from('library').download(v.storage_path).then(function (r) {
      if (r.error) throw new Error('Couldn’t read version ' + v.version + ': ' + r.error.message);
      if (isImage(v)) return imageToHtml(r.data, v.file_name, progress).then(function (h) { return { html: h, how: 'photo' }; });
      progress('Converting…');
      return pdfToHtml(r.data).then(function (h) { return { html: h, how: 'pdf' }; }, function (e) {
        if (!e.noText) throw e;
        return scannedPdfToHtml(r.data, progress).then(function (h) { return { html: h, how: 'scan' }; });
      });
    });
  }
  // Make an editable copy of a PDF or picture version: convert it, and open it in the editor to check and save.
  function makeEditable(d, v, btn) {
    var err = $('loError');
    if (err) showErr(err, '');
    if (btn) btn.disabled = true;
    var progress = function (t) { if (btn && btn.isConnected) btn.textContent = t; };
    return convertVersion(v, progress).then(function (res) {
      openEditor(d, { html: res.html, base: v.version, converted: res.how, versionOnly: true });
    }).catch(function (e) {
      if (err) showErr(err, e.message || 'Couldn’t convert it.'); else alert(e.message);
    }).then(function () { if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'Make an editable copy'; } });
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
  // A document can be in several categories; category is the first of them.
  function docCats(d) { return d.categories && d.categories.length ? d.categories : [d.category]; }
  function catBoxes(name, chosen) {
    return '<div class="lib-cats">' + CATS.map(function (c) {
      return '<label class="check"><input type="checkbox" name="' + name + '" value="' + c[0] + '"' + (chosen.indexOf(c[0]) > -1 ? ' checked' : '') + '> ' + esc(c[1]) + '</label>';
    }).join('') + '</div>';
  }
  function checkedCats(root, name) {
    return Array.prototype.map.call(root.querySelectorAll('input[name="' + name + '"]:checked'), function (x) { return x.value; });
  }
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
        return rpc('lib_people').then(function (p) { people = p || []; return load(); }).then(function () {
          // library.html?new=1 (the Board page's upload button): open the add form straight away.
          if (!openId && /[?&]new=1\b/.test(location.search)) {
            history.replaceState(null, '', location.pathname);
            $('libNewBtn').click();
          }
        });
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
      .select('*, lib_versions(*), lib_approvers(*), lib_history(*), lib_reminders(*), lib_responses(*), lib_suggestions(*)')
      .order('updated_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw new Error(r.error.message);
        docs = r.data || [];
        docs.forEach(function (d) {
          d.lib_versions.sort(function (a, b) { return b.version - a.version; });
          d.lib_history.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
          d.lib_responses.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
          d.lib_reminders.sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
          d.lib_suggestions.sort(function (a, b) { return a.updated_at < b.updated_at ? 1 : -1; });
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
      if (c && docCats(d).indexOf(c) === -1) return false;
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
    // Laid out like Marina Documents: a box per category, each listing its documents. A document in
    // several categories is listed in each. Ones waiting for my approval are listed only at the top
    // (until I respond), so they don't look like duplicates.
    function row(d, inCat) {
      var rs = reviewState(d), a = myApproval(d);
      var others = docCats(d).filter(function (x) { return x !== inCat; }).map(catLabel);
      return '<div class="lib-row' + (waitingOnMe(d) ? ' lib-todo' : '') + '" data-open="' + d.id + '" tabindex="0" role="link">' +
        '<div class="lib-row-main"><strong>' + esc(d.title) + '</strong>' +
          '<div class="note">' + (others.length ? (inCat ? 'Also in ' : '') + esc(others.join(', ')) + ' &middot; ' : '') + 'v' + d.current_version +
            (d.owner_slip ? ' &middot; Owner: ' + esc(personName(d.owner_slip)) : '') +
            (d.published_document_id ? ' &middot; Published' : '') + '</div></div>' +
        '<div class="lib-row-tags">' +
          (d.visibility === 'board' ? '<span class="lib-tag lib-board">Board only</span>' : '') +
          '<span class="lib-tag lib-st-' + d.status + '">' + STATUS[d.status] + '</span>' +
          (waitingOnMe(d) ? '<span class="lib-tag lib-you">Needs your approval</span>' : a && a.decision && d.status === 'in_review' ? '<span class="lib-tag">You: ' + esc(DECISION[a.decision]) + '</span>' : '') +
          (rs === 'overdue' ? '<span class="lib-tag lib-overdue">Review overdue</span>' : rs === 'soon' ? '<span class="lib-tag lib-soon">Review by ' + esc(D.fmtDay(d.review_by)) + '</span>' : '') +
        '</div></div>';
    }
    function section(cls, label, docsIn, inCat) {
      return '<div class="doc-section ' + cls + '"><div class="doc-head"><h4>' + esc(label) + '</h4><span class="doc-count">' + docsIn.length + '</span></div>' +
        '<div class="doc-body lib-list">' + docsIn.map(function (d) { return row(d, inCat); }).join('') + '</div></div>';
    }
    var waiting = f === 'mine' ? [] : list.filter(waitingOnMe);
    $('libList').innerHTML = '<div class="doc-grid">' +
      (waiting.length ? section('doc-todo', 'Waiting for your approval', waiting, '') : '') +
      CATS.map(function (cat) {
        if (c && cat[0] !== c) return '';
        var inCat = list.filter(function (d) { return docCats(d).indexOf(cat[0]) > -1 && waiting.indexOf(d) === -1; });
        return inCat.length ? section('doc-' + cat[0], cat[1], inCat, cat[0]) : '';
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
    $('lnCats').innerHTML = catBoxes('lnCat', []);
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
      var file = $('lnFile').files[0], cats = checkedCats($('libNewForm'), 'lnCat');
      if (!cats.length) return showErr($('lnError'), 'Tick at least one category.');
      if (!vis) return showErr($('lnError'), 'Choose who can see it: Board only, or Board and admins.');
      if (!file) return showErr($('lnError'), 'Choose the file to upload.');
      if (file.size > 50 * 1024 * 1024) return showErr($('lnError'), 'That file is over 50 MB.');
      showErr($('lnError'), '');
      $('lnSave').disabled = true; $('lnSave').textContent = 'Uploading…';
      var row = {
        title: $('lnTitle').value.trim(), category: cats[0], categories: cats, description: $('lnDesc').value.trim(),
        visibility: vis, owner_slip: $('lnOwner').value || null,
        effective_date: $('lnEffective').value || null, review_by: $('lnReviewBy').value || null,
        editable: $('lnEditable').checked
      };
      var newId = null;
      sb.from('lib_docs').insert(row).select('id').single().then(function (r) {
        if (r.error) throw new Error(r.error.message);
        newId = r.data.id;
        return uploadVersion(newId, file, $('lnNote').value);
      }).then(function () {
        $('libNewForm').hidden = true;
        return load().then(function () {
          go(newId);
          // Open for editing and it's a PDF: make the editable copy now, for the uploader to check.
          var nd = byId(newId);
          if (row.editable && nd && nd.lib_versions[0] && canConvert(nd.lib_versions[0])) makeEditable(nd, nd.lib_versions[0], document.querySelector('[data-act="make-editable"]'));
        });
      }).catch(function (err) {
        // Don't leave an empty document behind if the file didn't make it.
        if (newId) sb.from('lib_docs').delete().eq('id', newId).then(function () {}, function () {});
        fail($('lnError'))(err);
      }).then(function () { $('lnSave').disabled = false; $('lnSave').textContent = 'Upload'; });
    });
  }

  function uploadVersion(docId, file, note, keep) {
    var path = docId + '/' + Date.now() + '-' + safeName(file.name);
    var ct = /\.html$/i.test(file.name) ? 'text/plain;charset=utf-8' : file.type || 'application/octet-stream';
    return sb.storage.from('library').upload(path, file, { contentType: ct, upsert: false }).then(function (r) {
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
    var cur = d.lib_versions[0] || null, needKind = d.status === 'in_review' || d.status === 'approved';
    var sugg = d.lib_suggestions || [], openS = sugg.filter(function (s) { return s.status === 'open'; });
    function kindRadios(name) {
      return '<fieldset class="lib-vis lib-kind"><legend>What kind of change is this?</legend>' +
        '<label class="check"><input type="radio" name="' + name + '" value="small"> <span><strong>Small fix</strong> &mdash; keep the approvals given so far' + (d.status === 'approved' ? ' (it stays approved)' : '') + ', and email the approvers what changed</span></label>' +
        '<label class="check"><input type="radio" name="' + name + '" value="big"> <span><strong>Big change</strong> &mdash; ' + (d.status === 'approved' ? 'it needs approving again' : 'everyone must approve again') + '</span></label></fieldset>';
    }
    function suggItem(s) {
      var mine = s.slip === mySlip, isOpen = s.status === 'open', stale = isOpen && s.base_version < d.current_version;
      var st = { accepted: 'Accepted' + (s.accepted_version ? ' as version ' + s.accepted_version : ''), declined: 'Declined', withdrawn: 'Withdrawn' }[s.status];
      return '<li><div><strong>' + esc(s.name || personName(s.slip)) + '</strong> &middot; edits to version ' + s.base_version +
        ' &middot; <span class="note">' + esc(D.fmtWhen(s.updated_at)) + '</span>' +
        (st ? ' <span class="lib-tag' + (s.status === 'accepted' ? ' lib-st-approved' : '') + '">' + esc(st) + '</span>' : '') +
        (s.note ? '<div class="lib-comment">' + esc(s.note) + '</div>' : '') +
        (s.status === 'declined' ? '<div class="note">Declined by ' + esc(s.decided_by_name || '') + (s.decline_reason ? ': ' + esc(s.decline_reason) : '') + '</div>'
          : s.status === 'accepted' ? '<div class="note">Accepted by ' + esc(s.decided_by_name || '') + ', ' + esc(D.fmtWhen(s.decided_at)) + '</div>' : '') +
        (stale ? '<div class="lib-warn">Version ' + d.current_version + ' was added after these edits were made. Accepting them makes a new version from this edited copy of version ' + s.base_version + ', so anything changed since would be lost unless it’s in here too.</div>' : '') +
        '<div class="portal-actions"><button type="button" class="btn-sm" data-sugg-view="' + s.id + '">View</button>' +
          '<button type="button" class="btn-sm" data-sugg-compare="' + s.id + '">Compare with v' + s.base_version + '</button>' +
          (isOpen && !locked ? '<button type="button" class="btn-sm btn-primary-sm" data-sugg-accept="' + s.id + '">Accept…</button>' +
            (mine ? '<button type="button" class="btn-sm" data-sugg-edit="' + s.id + '">Edit</button><button type="button" class="btn-sm btn-danger" data-sugg-withdraw="' + s.id + '">Withdraw</button>'
                  : '<button type="button" class="btn-sm btn-danger" data-sugg-decline="' + s.id + '">Decline</button>') : '') +
        '</div>' +
        (isOpen && !locked ? '<form class="lib-sub" data-accept-form="' + s.id + '" hidden>' + (needKind ? kindRadios('lk-' + s.id) : '') +
          '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Accept as version ' + (d.current_version + 1) + '</button></div></form>' : '') +
        '</div></li>';
    }

    var html = '<div class="portal-card lib-detail">' +
      '<p style="margin:0 0 10px"><button type="button" class="btn-sm" data-back>&larr; All documents</button></p>' +
      '<div class="lib-detail-head"><h3 style="margin:0">' + esc(d.title) + '</h3><div class="lib-row-tags">' +
        (d.visibility === 'board' ? '<span class="lib-tag lib-board">Board only</span>' : '<span class="lib-tag">Board and admins</span>') +
        '<span class="lib-tag lib-st-' + d.status + '">' + STATUS[d.status] + '</span>' +
        (d.published_document_id ? '<span class="lib-tag lib-st-approved">Published</span>' : '') + '</div></div>' +
      (d.description ? '<p style="margin:8px 0 0;white-space:pre-wrap">' + esc(d.description) + '</p>' : '') +
      '<dl class="portal-details lib-facts">' +
        '<dt>' + (docCats(d).length > 1 ? 'Categories' : 'Category') + '</dt><dd>' + esc(docCats(d).map(catLabel).join(', ')) + '</dd>' +
        '<dt>Owner</dt><dd>' + esc(d.owner_slip ? personName(d.owner_slip) : 'No one named (reminders go to ' + (d.created_by_name || 'whoever added it') + ')') + '</dd>' +
        '<dt>Effective</dt><dd>' + (d.effective_date ? esc(D.fmtDay(d.effective_date)) : '<span class="note">Not set</span>') + '</dd>' +
        '<dt>Review by</dt><dd>' + (d.review_by ? esc(D.fmtDay(d.review_by)) + (rs === 'overdue' ? ' <span class="lib-tag lib-overdue">Overdue</span>' : rs === 'soon' ? ' <span class="lib-tag lib-soon">Coming up</span>' : '') : '<span class="note">Not set</span>') + '</dd>' +
        '<dt>Online editing</dt><dd>' + (d.editable ? 'Open &mdash; people can edit it and suggest changes online' : 'Off') + '</dd>' +
        '<dt>Added by</dt><dd>' + esc(d.created_by_name || '') + ' &middot; ' + esc(D.fmtWhen(d.created_at)) + '</dd>' +
      '</dl>' +
      '<div class="portal-actions"><button type="button" class="btn-sm" data-act="edit">Edit details</button></div>' +
      '<form class="admin-form lib-sub" id="ldEdit" hidden><div class="admin-grid">' +
        '<label class="full">Title<input type="text" id="leTitle" maxlength="200" required value="' + esc(d.title) + '"></label>' +
        '<fieldset class="full lib-vis"><legend>Categories &mdash; tick every one it belongs in</legend>' + catBoxes('leCat', docCats(d)) + '</fieldset>' +
        '<label>Owner<select id="leOwner"></select></label>' +
        '<label class="full">Description<textarea id="leDesc" rows="3" maxlength="2000">' + esc(d.description) + '</textarea></label>' +
        (me.is_board ? '<label>Who can see it<select id="leVis"><option value="board"' + (d.visibility === 'board' ? ' selected' : '') + '>Board only</option>' +
          '<option value="board_admins"' + (d.visibility === 'board_admins' ? ' selected' : '') + '>Board and admins</option></select></label>' : '') +
        '<label>Effective date<input type="date" id="leEffective" value="' + esc(d.effective_date || '') + '"></label>' +
        '<label>Review by<input type="date" id="leReviewBy" value="' + esc(d.review_by || '') + '"></label>' +
        '<label class="check full"><input type="checkbox" id="leEditable"' + (d.editable ? ' checked' : '') + '> Open for editing online &mdash; people can edit it in their browser and approvers can suggest changes</label>' +
      '</div><div class="member-login-error" id="leError" hidden></div>' +
      '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm">Save</button><button type="button" class="btn-sm" data-act="edit">Cancel</button></div></form>' +
    '</div>';

    // Waiting for my approval: put that first.
    if (waitingOnMe(d)) {
      html += '<div class="portal-card lib-respond"><h3>Your approval</h3>' +
        '<p class="note" style="margin:-4px 0 10px">Open version ' + d.current_version + ' below, then respond.' + (d.review_due ? ' Due ' + esc(D.fmtDay(d.review_due)) + '.' : '') + '</p>' +
        '<form class="admin-form" id="ldRespond"><label class="full">Comment (needed if you ask for changes or reject)<textarea id="lrComment" rows="3" maxlength="4000"></textarea></label>' +
        // A marked-up copy only where the document can't be worked on online; otherwise approvers
        // suggest their wording changes online, on this document.
        (d.editable && (!cur || canEditOnline(cur) || canConvert(cur)) ? '' :
        '<label class="full">Your marked-up copy (optional) &mdash; e.g. the Word file with your Track Changes. It\u2019s attached to your response and doesn\u2019t replace the document.<input type="file" id="lrMarkup"></label>') +
        '<div class="member-login-error" id="lrError" hidden></div>' +
        '<div class="portal-actions"><button type="button" class="btn-sm btn-primary-sm" data-respond="approved">Approve</button>' +
        '<button type="button" class="btn-sm" data-respond="changes">Ask for changes</button>' +
        '<button type="button" class="btn-sm btn-danger" data-respond="rejected">Reject</button></div></form>' +
        (d.editable && cur && canEditOnline(cur) ? '<p class="note" style="margin:12px 0 0">Want to change the wording? <button type="button" class="btn-sm" data-act="suggest">Suggest edits online</button> Your edits are saved under your name and don’t change the document until someone accepts them.</p>' : '') +
        '</div>';
    }

    // Versions
    html += '<div class="portal-card"><h3>Versions</h3>' +
      (d.lib_versions.length ? '<div class="admin-table-wrap"><table class="admin-table"><tbody>' + d.lib_versions.map(function (v) {
        return '<tr><td><strong>v' + v.version + '</strong>' + (v.version === d.approved_version ? ' <span class="lib-tag lib-st-approved">Approved</span>' : '') + '</td>' +
          '<td>' + (isOnline(v) ? 'Edited online' : esc(v.file_name)) + (v.note ? '<div class="note">' + esc(v.note) + '</div>' : '') + '</td>' +
          '<td class="note">' + esc(v.uploaded_by_name || '') + '<br>' + esc(D.fmtWhen(v.uploaded_at)) + '</td>' +
          '<td class="lib-vbtns">' + (isOnline(v) ? '<button type="button" class="btn-sm btn-primary-sm" data-view-version="' + v.version + '">Open</button>'
            : '<button type="button" class="btn-sm btn-primary-sm" data-file="' + esc(v.storage_path) + '">Open</button>') +
            (v.version === d.current_version && canEditHere(d, v) ? '<button type="button" class="btn-sm" data-act="edit-online">Edit</button>' : '') +
            (v.version > 1 && canCompare(v) && prevOf(v) && canCompare(prevOf(v)) ? '<button type="button" class="btn-sm" data-compare="' + v.version + '">Compare with v' + prevOf(v).version + '</button>' : '') + '</td></tr>' +
          (v.kept_approvals ? '<tr class="lib-vnote"><td></td><td colspan="3" class="note">Small fix: approvals were kept.</td></tr>' : '');
      }).join('') + '</tbody></table></div>' : '<p class="note">No file yet.</p>') +
      '<div class="lib-compare" id="ldCompare" hidden></div>' +
      (locked ? '' : '<div class="lib-online">' + (!d.editable
        ? '<span class="note">Not open for editing online. To allow it, tick “Open for editing online” in Edit details.</span>'
        : cur && canConvert(cur) ? '<button type="button" class="btn-sm btn-primary-sm" data-act="make-editable">Make an editable copy</button> <span class="note">Version ' + cur.version + ' is ' + (isPdf(cur) ? 'a PDF' : 'a picture') + ', which can’t be edited directly. This ' + (isPdf(cur) ? 'converts its text' : 'reads the text in it') + ' into an editable copy for you to check and save as version ' + (cur.version + 1) + '; the ' + (isPdf(cur) ? 'PDF' : 'picture') + ' stays as version ' + cur.version + '.' + (isPdf(cur) ? ' A scanned PDF is read with text recognition, which takes longer.' : ' Text recognition takes a little while and can misread things, so check the copy carefully.') + '</span>'
        : cur
        ? (canEditOnline(cur) ? '<button type="button" class="btn-sm btn-primary-sm" data-act="edit-online">Edit online</button> <span class="note">Edit version ' + cur.version + ' in your browser, then save it as a new version or as a suggestion for others to accept.' + (/\.docx$/i.test(cur.file_name) ? ' Word files are converted, so some formatting (headers, footers, page layout) won’t carry over.' : '') + '</span>'
          : '<span class="note">Online editing works with Word (.docx), PDF, text files and photos of documents. To edit this one online, upload it as one of those.</span>')
        : '<button type="button" class="btn-sm btn-primary-sm" data-act="write-online">Write it online</button> <span class="note">Or type the document here instead of uploading a file.</span>') + '<div class="member-login-error" id="loError" hidden></div></div>') +
      // Uploading a replacement file is only offered when the document can't be worked on online
      // (online editing is off, or a file type that can't be edited or converted). Otherwise the
      // work happens on this document online; a different document is added as one of its own.
      (locked || (d.editable && (!cur || canEditOnline(cur) || canConvert(cur))) ? '' : '<form class="admin-form lib-sub" id="ldVersion"><div class="admin-grid">' +
        '<label>Upload an updated file<input type="file" id="lvFile" required></label>' +
        '<label>What changed (optional)<input type="text" id="lvNote" maxlength="1000"></label></div>' +
        (needKind ? kindRadios('lvKind') : '') +
        '<div class="member-login-error" id="lvError" hidden></div>' +
        '<div class="portal-actions"><button type="submit" class="btn-sm btn-primary-sm" id="lvSave">Upload version ' + (d.current_version + 1) + '</button></div></form>') +
      '</div>';

    // Suggested edits
    if (sugg.length) {
      var closedS = sugg.filter(function (s) { return s.status !== 'open'; });
      html += '<div class="portal-card"><h3>Suggested edits' + (openS.length ? ' <span class="board-count">' + openS.length + '</span>' : '') + '</h3>' +
        '<p class="note" style="margin:-4px 0 10px">Edits people made online without changing the document. Compare one with the version it was based on, then accept it as the next version or decline it.</p>' +
        (openS.length ? '<ul class="lib-suggs">' + openS.map(suggItem).join('') + '</ul>' : '<p class="note">No open suggestions.</p>') +
        '<div class="lib-compare" id="lsCompare" hidden></div>' +
        (closedS.length ? '<details class="lib-sub"><summary class="btn-sm">Earlier suggestions (' + closedS.length + ')</summary><ul class="lib-suggs">' + closedS.map(suggItem).join('') + '</ul></details>' : '') +
        '<div class="member-login-error" id="lsError" hidden></div></div>';
    }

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
          (cur && isOnline(cur) ? '<p class="note" style="margin:0 0 8px">This version was written online, so it’s published as a PDF.</p>' : '') +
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

    root.onsubmit = function (e) {
      var sid = e.target.getAttribute && e.target.getAttribute('data-accept-form');
      if (!sid) return;
      e.preventDefault();
      var s = suggById(d, sid), form = e.target;
      var kindEl = form.querySelector('input[type="radio"]:checked');
      if (form.querySelector('input[type="radio"]') && !kindEl) return showErr($('lsError'), 'Choose whether this is a small fix or a big change.');
      var keep = !!kindEl && kindEl.value === 'small', wasReview = d.status === 'in_review';
      form.querySelector('button').disabled = true;
      lastNotice = '';
      after(acceptSuggestion(d, s, keep).then(function () {
        if (keep) return smallFixEmails(d);
        if (wasReview) return notify(d.id);
      }), $('lsError'), function () { return lastNotice || 'Accepted as version ' + (d.current_version + 1) + '.'; })
        .then(function () { if (form.isConnected) form.querySelector('button').disabled = false; });
    };

    root.onclick = function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      if (t.hasAttribute('data-file')) return openFile(t.getAttribute('data-file'), t);
      if (t.hasAttribute('data-respond')) {
        var dec = t.getAttribute('data-respond');
        if (dec === 'rejected' && !confirm('Reject "' + d.title + '"?')) return;
        var mk = $('lrMarkup') ? $('lrMarkup').files[0] : null, mkPath = null;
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
      if (t.hasAttribute('data-view-version')) {
        var vv = versionByNo(d, +t.getAttribute('data-view-version'));
        t.disabled = true;
        return versionHtml(vv).then(function (h) {
          viewHtml(d.title, 'Version ' + vv.version + (vv.uploaded_by_name ? ', by ' + vv.uploaded_by_name : ''), h,
            canEditHere(d, vv) ? function () { openEditor(d, { html: h, base: vv.version }); } : null);
        })
          .catch(function (err) { alert(err.message); }).then(function () { t.disabled = false; });
      }
      var sid = t.getAttribute('data-sugg-view') || t.getAttribute('data-sugg-compare') || t.getAttribute('data-sugg-accept') ||
                t.getAttribute('data-sugg-edit') || t.getAttribute('data-sugg-withdraw') || t.getAttribute('data-sugg-decline');
      if (sid) {
        var s = suggById(d, sid);
        if (!s) return;
        if (t.hasAttribute('data-sugg-view')) return viewHtml(d.title, (s.name || personName(s.slip)) + '’s suggested edits to version ' + s.base_version, s.content);
        if (t.hasAttribute('data-sugg-compare')) {
          var bv = versionByNo(d, s.base_version);
          if (!bv) return showErr($('lsError'), 'Version ' + s.base_version + ' isn’t there any more.');
          return compareInto($('lsCompare'), 'Version ' + s.base_version, versionText(bv), (s.name || personName(s.slip)) + '’s edits', Promise.resolve(htmlToText(s.content)), t);
        }
        if (t.hasAttribute('data-sugg-accept')) {
          var af = root.querySelector('[data-accept-form="' + sid + '"]');
          af.hidden = !af.hidden;
          if (!af.hidden && !needsKind(d)) af.querySelector('button').focus();
          return;
        }
        if (t.hasAttribute('data-sugg-edit')) return openEditor(d, { html: s.content, base: s.base_version, suggestion: s });
        if (t.hasAttribute('data-sugg-withdraw')) {
          if (!confirm('Withdraw your suggested edits?')) return;
          return after(rpc('lib_withdraw_suggestion', { p_id: sid }), $('lsError'));
        }
        var why = prompt('Decline ' + (s.name || 'these') + '’s suggested edits? You can add a reason (optional):', '');
        if (why === null) return;
        return after(rpc('lib_decline_suggestion', { p_id: sid, p_reason: why }), $('lsError'));
      }
      if (t.hasAttribute('data-del-rem')) {
        if (!confirm('Remove this reminder?')) return;
        return after(rpc('lib_delete_reminder', { p_id: t.getAttribute('data-del-rem') }), $('rmDelError'));
      }
      var act = t.getAttribute('data-act');
      if (act === 'edit') { $('ldEdit').hidden = !$('ldEdit').hidden; return; }
      if (act === 'edit-online' || act === 'suggest') return editOnline(d, t, act === 'suggest');
      if (act === 'write-online') return openEditor(d, { html: '', base: 0 });
      if (act === 'make-editable') return makeEditable(d, d.lib_versions[0], t);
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
      var cats = checkedCats(e.target, 'leCat');
      if (!cats.length) return showErr($('leError'), 'Tick at least one category.');
      var row = {
        title: $('leTitle').value.trim(), category: cats[0], categories: cats, description: $('leDesc').value.trim(),
        owner_slip: $('leOwner').value || null, effective_date: $('leEffective').value || null,
        review_by: $('leReviewBy').value || null, editable: $('leEditable').checked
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
        if (keep) return smallFixEmails(d);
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
      var cv = d.lib_versions[0], btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      var pdf = cv && isOnline(cv) ? versionHtml(cv).then(function (h) { return makePdf(d.title, h); }).then(function (blob) {
        var pp = d.id + '/pub/' + Date.now() + '.pdf';
        return sb.storage.from('library').upload(pp, blob, { contentType: 'application/pdf', upsert: false }).then(function (r) {
          if (r.error) throw new Error('Couldn’t prepare the PDF: ' + r.error.message);
          return pp;
        });
      }) : Promise.resolve(null);
      after(pdf.then(function (pp) { return invoke({ action: 'publish', doc_id: d.id, category: $('lpCat').value, is_public: pub, pdf_path: pp }); }), $('lpError'))
        .then(function () { if (btn.isConnected) btn.disabled = false; });
    };
  }

  function showCompare(d, version, btn) {
    var nv = null, ov = null;
    d.lib_versions.forEach(function (v) { if (v.version === version) nv = v; else if (v.version < version && (!ov || v.version > ov.version)) ov = v; });
    if (!nv || !ov) return;
    compareInto($('ldCompare'), 'Version ' + ov.version, versionText(ov), 'version ' + nv.version, versionText(nv), btn);
  }
  function compareInto(box, labelA, textA, labelB, textB, btn) {
    btn.disabled = true;
    box.hidden = false;
    box.innerHTML = '<p class="note">Comparing…</p>';
    Promise.all([textA, textB]).then(function (txt) {
      var c = compareHtml(txt[0], txt[1]);
      box.innerHTML = '<div class="lib-compare-head"><strong>' + esc(labelA) + ' &rarr; ' + esc(labelB) + '</strong> ' +
        '<span class="note">' + (c.changes ? c.changes + ' place' + (c.changes === 1 ? '' : 's') + ' changed: <ins>added text</ins> &middot; <del>removed text</del>' : 'No changes to the text.') + '</span>' +
        '<button type="button" class="btn-sm" data-close-compare>Close</button></div>' +
        '<label class="check lib-only-changes"><input type="checkbox" data-only checked> Show only what changed</label>' +
        '<div class="lib-compare-body only-changes">' + c.html + '</div>' +
        '<p class="note" style="margin:8px 0 0">This compares the words only; formatting changes don’t show.</p>';
      box.querySelector('[data-only]').onchange = function () { box.querySelector('.lib-compare-body').classList.toggle('only-changes', this.checked); };
      box.querySelector('[data-close-compare]').onclick = function () { box.hidden = true; };
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }).catch(function (e) {
      box.innerHTML = '<p class="member-login-error">' + esc(e.message || 'Couldn’t compare these.') + '</p>';
    }).then(function () { btn.disabled = false; });
  }

  function versionByNo(d, n) { for (var i = 0; i < d.lib_versions.length; i++) if (d.lib_versions[i].version === n) return d.lib_versions[i]; return null; }
  function suggById(d, id) { for (var i = 0; i < d.lib_suggestions.length; i++) if (d.lib_suggestions[i].id === id) return d.lib_suggestions[i]; return null; }
  function needsKind(d) { return d.status === 'in_review' || d.status === 'approved'; }
  function fileBase(title) { return String(title || 'document').replace(/[^A-Za-z0-9 ._-]+/g, '').trim().slice(0, 100) || 'document'; }
  function htmlFile(d, html) { return new File([html], fileBase(d.title).replace(/\s+/g, '-') + '.html', { type: 'text/html' }); }

  // After a small fix: tell the approvers what changed, and send "Approved" if it completed the approval.
  function smallFixEmails(d) {
    return invoke({ action: 'changed', doc_id: d.id }).then(function (r) {
      lastNotice = r.sent ? 'Emailed ' + r.sent + ' approver' + (r.sent === 1 ? '' : 's') + ' about the small fix.' : '';
    }, function () {}).then(function () {
      return invoke({ action: 'responded', doc_id: d.id }).catch(function () {});
    });
  }

  function acceptSuggestion(d, s, keep) {
    var file = htmlFile(d, s.content), path = d.id + '/' + Date.now() + '-' + safeName(file.name);
    return sb.storage.from('library').upload(path, file, { contentType: 'text/plain;charset=utf-8', upsert: false }).then(function (r) {
      if (r.error) throw new Error('The upload failed: ' + r.error.message);
      return sb.rpc('lib_accept_suggestion', { p_id: s.id, p_path: path, p_size: file.size, p_keep_approvals: !!keep });
    }).then(function (r) {
      if (r.error) { sb.storage.from('library').remove([path]); throw new Error(r.error.message); }
      return r.data;
    });
  }

  /* ---------- viewing and editing online ---------- */
  var DOC_CSS = 'body{font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1c2733;max-width:860px;margin:20px auto;padding:0 16px}' +
    'h1{font-size:1.5em;color:#0e2a4a}h2{font-size:1.25em;color:#0e2a4a}table{border-collapse:collapse;width:100%}' +
    'td,th{border:1px solid #9aa7b5;padding:4px 6px;vertical-align:top}th{background:#eef2f6}';

  function overlay(inner, label) {
    var w = document.createElement('div');
    w.className = 'lib-overlay';
    w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-label', label);
    w.innerHTML = '<div class="lib-overlay-box">' + inner + '</div>';
    document.body.appendChild(w);
    document.body.classList.add('lib-noscroll');
    return { el: w, box: w.firstChild, close: function () { w.remove(); document.body.classList.remove('lib-noscroll'); } };
  }
  function saveBlob(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function downloadWord(title, html) {
    saveBlob(new Blob(['<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">' +
      '<head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + DOC_CSS + '</style></head><body>' + html + '</body></html>'], { type: 'application/msword' }),
      fileBase(title) + '.doc');
  }
  function makePdf(title, html) { return T().toPdf(html, { title: title, org: 'New Bern Grand Marina', footerText: 'Document Library' }); }

  // Read-only view in a sandboxed frame (nothing in the document can run), with downloads.
  // onEdit (optional): offered as "Edit this version" when it's the latest version and can be edited.
  function viewHtml(title, sub, html, onEdit) {
    var o = overlay('<div class="lib-overlay-head"><div><strong>' + esc(title) + '</strong><div class="note">' + esc(sub) + '</div></div>' +
      '<div class="lib-overlay-btns">' + (onEdit ? '<button type="button" class="btn-sm btn-primary-sm" data-edit>Edit this version</button>' : '') +
      '<button type="button" class="btn-sm" data-dl="word">Download for Word</button>' +
      '<button type="button" class="btn-sm" data-dl="pdf">Download PDF</button>' +
      '<button type="button" class="btn-sm' + (onEdit ? '' : ' btn-primary-sm') + '" data-close>Close</button></div></div>' +
      '<div class="member-login-error" data-err hidden></div><iframe class="lib-view-frame" sandbox title="' + esc(title) + '"></iframe>', title);
    o.el.querySelector('iframe').srcdoc = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + DOC_CSS + '</style></head><body>' + html + '</body></html>';
    function key(e) { if (e.key === 'Escape') done(); }
    function done() { document.removeEventListener('keydown', key); o.close(); }
    document.addEventListener('keydown', key);
    o.el.onclick = function (e) {
      if (e.target === o.el) return done();
      var b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-close')) return done();
      if (b.hasAttribute('data-edit')) { done(); return onEdit(); }
      if (b.getAttribute('data-dl') === 'word') return downloadWord(title, html);
      b.disabled = true;
      makePdf(title, html).then(function (blob) { saveBlob(blob, fileBase(title) + '.pdf'); })
        .catch(function (err) { showErr(o.el.querySelector('[data-err]'), err.message); })
        .then(function () { b.disabled = false; });
    };
    o.el.querySelector('[data-close]').focus();
  }

  function editOnline(d, btn, preferSuggest) {
    var v = d.lib_versions[0];
    if (!v) return;
    btn.disabled = true;
    versionHtml(v).then(function (h) {
      openEditor(d, { html: h, base: v.version, converted: /\.docx$/i.test(v.file_name), preferSuggest: preferSuggest });
    }).catch(function (err) { alert(err.message); }).then(function () { btn.disabled = false; });
  }

  // o: { html, base (version it starts from; 0 for a new document), suggestion (my open one, when editing it),
  //      converted (came from Word), preferSuggest }
  function openEditor(d, o) {
    var mine = null;
    (d.lib_suggestions || []).forEach(function (s) { if (s.status === 'open' && s.slip === mySlip) mine = s; });
    var owner = (d.owner_slip || d.created_by_slip) === mySlip;
    var suggestFirst = !!o.base && !o.versionOnly && (o.suggestion || o.preferSuggest || !owner);
    var stale = o.suggestion && o.base < d.current_version;
    var bSuggest = o.base && !o.versionOnly ? '<button type="button" class="btn-sm' + (suggestFirst ? ' btn-primary-sm' : '') + '" data-save="suggest">' +
      (o.suggestion ? 'Update my suggestion' : mine ? 'Replace my earlier suggestion' : 'Save as a suggestion') + '</button>' : '';
    var bVersion = o.suggestion ? '' : '<button type="button" class="btn-sm' + (suggestFirst ? '' : ' btn-primary-sm') + '" data-save="version">Save as version ' + (d.current_version + 1) + '</button>';
    var o2 = overlay('<div class="lib-overlay-head"><div><strong>Editing: ' + esc(d.title) + '</strong><div class="note">' +
        (o.versionOnly ? 'Editable copy of version ' + o.base + ' (PDF)' : o.suggestion ? 'Your suggested edits to version ' + o.base : o.base ? 'Starting from version ' + o.base : 'New document') + '</div></div>' +
        '<div class="lib-overlay-btns"><button type="button" class="btn-sm" data-cancel>Close</button></div></div>' +
      (o.converted === 'pdf' ? '<p class="lib-ed-note">Converted from the PDF. A PDF doesn’t keep paragraphs, lists or tables, so check this against the original (version ' + o.base + ') and fix anything that came out wrong, then save it as version ' + (d.current_version + 1) + '. The PDF stays as version ' + o.base + '. Once saved, people can edit it and suggest changes online.</p>' :
       o.converted === 'photo' || o.converted === 'scan' ? '<p class="lib-ed-note">Read from the ' + (o.converted === 'photo' ? 'picture' : 'scanned PDF') + ' with text recognition. It can misread letters and numbers, especially on angled, shadowed or blurry pages, so check this carefully against the original (version ' + o.base + '), above all names, dates and amounts. Fix anything that came out wrong, then save it as version ' + (d.current_version + 1) + '. The ' + (o.converted === 'photo' ? 'picture' : 'PDF') + ' stays as version ' + o.base + '. Once saved, people can edit it and suggest changes online.</p>' :
       o.converted ? '<p class="lib-ed-note">Converted from Word so it can be edited here. Text, headings, lists and simple tables come across; headers, footers, page layout and some formatting don’t. Anyone who needs the exact Word layout can still upload a Word file.</p>' : '') +
      (stale ? '<p class="lib-warn">Version ' + d.current_version + ' was added after you made these edits. If your edits are accepted they replace it, so add anything important from version ' + d.current_version + ' too.</p>' : '') +
      '<div class="lib-ed-body"><textarea id="lxBody"></textarea></div>' +
      '<div class="admin-form lib-ed-foot"><label class="full">What did you change? (optional)<input type="text" id="lxNote" maxlength="1000" value="' + esc(o.suggestion ? o.suggestion.note : o.converted === 'pdf' ? 'Editable copy converted from the PDF' : o.converted === 'photo' ? 'Editable copy read from the picture' : o.converted === 'scan' ? 'Editable copy read from the scanned PDF' : '') + '"></label>' +
      (needsKind(d) && !o.suggestion ? '<div class="lib-ed-kind">' + '<fieldset class="lib-vis lib-kind"><legend>If you save it as a new version, what kind of change is it?</legend>' +
        '<label class="check"><input type="radio" name="lxKind" value="small"> <span><strong>Small fix</strong> &mdash; keep the approvals given so far' + (d.status === 'approved' ? ' (it stays approved)' : '') + '</span></label>' +
        '<label class="check"><input type="radio" name="lxKind" value="big"> <span><strong>Big change</strong> &mdash; ' + (d.status === 'approved' ? 'it needs approving again' : 'everyone must approve again') + '</span></label></fieldset></div>' : '') +
      '<p class="note" style="margin:8px 0 0">' + (o.base && !o.versionOnly ? 'A suggestion is saved under your name and doesn’t change the document; others can compare it and accept or decline it. ' : '') +
        (o.suggestion ? '' : 'A new version replaces the current one for everyone.') + '</p>' +
      '<div class="member-login-error" id="lxError" hidden></div>' +
      '<div class="portal-actions">' + (suggestFirst ? bSuggest + bVersion : bVersion + bSuggest) + '</div></div>', 'Edit ' + d.title);
    var editor = null, dirty = false, busy = false;
    function close() {
      if (dirty && !confirm('Close without saving your changes?')) return;
      if (editor) window.tinymce.remove(editor);
      o2.close();
    }
    T().load('tinymce').then(function () {
      return window.tinymce.init({
        target: $('lxBody'), license_key: 'gpl',
        base_url: 'https://cdn.jsdelivr.net/npm/tinymce@7.6.0', suffix: '.min',
        height: Math.max(320, window.innerHeight - 330), menubar: 'edit insert format table',
        plugins: 'lists table link searchreplace wordcount',
        toolbar: 'undo redo | blocks | bold italic underline | bullist numlist outdent indent | alignleft aligncenter alignright | table | link | removeformat',
        table_default_attributes: { border: '1' },
        table_default_styles: { 'border-collapse': 'collapse', width: '100%' },
        content_style: DOC_CSS,
        branding: false, promotion: false, browser_spellcheck: true, contextmenu: false,
        setup: function (ed) {
          ed.on('init', function () { ed.setContent(o.html || ''); ed.undoManager.clear(); ed.focus(); });
          ed.on('input change undo redo ExecCommand keyup', function () { dirty = true; });
          // Typing in the editor keeps you logged in (its frame hides these from the page).
          ed.on('keydown input mousedown mousemove touchstart ScrollContent', function () { MemberAuth.stillHere(); });
        }
      });
    }).then(function (eds) { editor = eds[0]; }).catch(function (err) { showErr($('lxError'), err.message || 'Couldn’t load the editor.'); });

    o2.el.onclick = function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-cancel')) return close();
      var kind = b.getAttribute('data-save');
      if (!kind || !editor || busy) return;
      var err = $('lxError'), html = editor.getContent(), note = $('lxNote').value, p;
      showErr(err, '');
      if (!htmlToText(html).trim()) return showErr(err, 'The document is empty.');
      if (kind === 'suggest') {
        p = rpc('lib_suggest', { p_doc: d.id, p_base: o.base, p_content: html, p_note: note }).then(function () {
          lastNotice = 'Your suggested edits are saved. They don’t change the document until someone accepts them.';
        });
      } else {
        var kindEl = o2.el.querySelector('input[name="lxKind"]:checked');
        if (o2.el.querySelector('input[name="lxKind"]') && !kindEl) return showErr(err, 'Choose whether this is a small fix or a big change.');
        var keep = !!kindEl && kindEl.value === 'small', wasReview = d.status === 'in_review';
        lastNotice = 'Saved as version ' + (d.current_version + 1) + '.';
        p = uploadVersion(d.id, htmlFile(d, html), note, keep).then(function () {
          if (keep) return smallFixEmails(d);
          if (wasReview) return notify(d.id);
        });
      }
      busy = true;
      o2.el.querySelectorAll('[data-save]').forEach(function (x) { x.disabled = true; });
      var msg;
      p.then(function () {
        msg = lastNotice;
        dirty = false; close();
        return load();
      }).then(function () {
        if (msg && $('laDone')) { $('laDone').textContent = msg; $('laDone').hidden = false; }
        else if (msg) alert(msg);
      }).catch(function (e2) {
        busy = false;
        o2.el.querySelectorAll('[data-save]').forEach(function (x) { x.disabled = false; });
        showErr(err, e2.message || 'Couldn’t save. Please try again.');
      });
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
