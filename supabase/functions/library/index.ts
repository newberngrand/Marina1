// Document Library (library.html): emails and publishing.
// Board member or admin (logged in), only for documents they can see:
//   { action: "notify", doc_id }   -> emails approvers who haven't been asked yet for this round
//   { action: "publish", doc_id, category, is_public, pdf_path? }
//        -> copies the approved current version into Marina Documents (members, or public too);
//           a version written online is published as the PDF at pdf_path (library/<doc>/pub/...)
//   { action: "unpublish", doc_id } -> takes it out of Marina Documents
//   { action: "responded", doc_id } -> after the caller responds: emails the sender and owner on a
//        rejection or request for changes, and when the document is fully approved
//   { action: "changed", doc_id }   -> after a "small fix" version: tells the approvers what changed
//   { action: "import_review", review_id } -> (board) moves an open Board page review into the Library
// pg_cron (header x-cron-token): { action: "remind" } -> approval reminders and "time to review" reminders
// Board-only documents are never shown or emailed to anyone who isn't on the board.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SITE = "https://newberngrand.com";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLISH_CATS = ["bylaws", "rules", "financials", "permits", "insurance", "forms", "other"];
const DOC_MIME = new Set([
  "application/pdf", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain", "text/csv", "application/rtf",
  "image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif", "image/tiff", "image/bmp",
  "application/zip", "application/octet-stream",
]);

type Doc = {
  id: string; title: string; description: string; category: string; visibility: string; status: string;
  review_due: string | null; review_by: string | null; current_version: number; approved_version: number | null;
  effective_date: string | null; published_document_id: string | null;
  owner_slip: string | null; created_by_slip: string | null; review_started_by: string | null;
  approved_at: string | null; approved_emailed_at: string | null;
};
const DECIDED: Record<string, string> = { approved: "approved", changes: "asked for changes to", rejected: "rejected" };

function fmtDay(d: string | null) {
  if (!d) return "";
  return new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}
const docLink = (id: string) => `${SITE}/library.html?doc=${id}`;

function wrap(name: string, body: string) {
  return `<div style="font-family:Arial,sans-serif;color:#1c2733;max-width:600px;line-height:1.55">
    <p>${name ? `Dear ${esc(name)},` : "Hello,"}</p>
    ${body}
    <p style="color:#5c6b7a;font-size:13px">You'll need to log in with your slip to open the Document Library.</p>
    <p style="margin-top:24px">New Bern Grand Marina<br>134 Craven St, New Bern, NC &middot; (252) 638-0318<br><a href="${SITE}" style="color:#1c5d6e">newberngrand.com</a></p>
  </div>`;
}
const button = (href: string, text: string) =>
  `<p style="margin:22px 0"><a href="${esc(href)}" style="display:inline-block;padding:12px 20px;background:#0b2540;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold">${esc(text)} &rarr;</a></p>`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return reply(400, { error: "Invalid request" }); }
  const action = String(b.action ?? "");
  const from = Deno.env.get("MAIL_FROM") ?? Deno.env.get("RESET_FROM") ?? "New Bern Grand Marina <onboarding@resend.dev>";
  const key = Deno.env.get("RESEND_API_KEY");

  async function people(slips: string[]) {
    if (!slips.length) return new Map<string, { email: string; name: string; is_board: boolean }>();
    const { data } = await db.from("members").select("slip, email, owner_name, board_name, is_board, active").in("slip", slips);
    return new Map((data ?? []).filter((m) => m.active).map((m) => [m.slip, {
      email: String(m.email ?? "").trim(),
      name: (m.board_name || String(m.owner_name ?? "").split(",")[0] || "").trim(),
      is_board: !!m.is_board,
    }]));
  }
  async function sendOne(to: string, subject: string, html: string) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, html }),
    });
    return res.ok;
  }

  // Move an open board review (doc_reviews, the older review system) into the Library: copy its
  // file into the library bucket, then lib_import_review makes the document as the person moving it.
  async function importReview(reviewId: string, byUid: string) {
    if (!UUID.test(reviewId)) return reply(400, { error: "Invalid review" });
    const { data: r } = await db.from("doc_reviews").select("id, storage_path, file_name, mime_type, board, status").eq("id", reviewId).maybeSingle();
    if (!r || !r.board) return reply(404, { error: "That board review doesn't exist." });
    if (r.status !== "open") return reply(409, { error: "Only open reviews can be moved into the Library." });
    const docId = crypto.randomUUID();
    const safe = String(r.file_name || "document").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120) || "document";
    const path = `${docId}/${Date.now()}-${safe}`;
    const { data: blob, error: de } = await db.storage.from("marina-docs").download(r.storage_path);
    if (de || !blob) return reply(500, { error: "Couldn't read the review's file: " + (de?.message ?? "unknown error") });
    const { error: ue } = await db.storage.from("library").upload(path, blob, { contentType: r.mime_type || "application/octet-stream", upsert: false });
    if (ue) return reply(500, { error: "Couldn't copy the file: " + ue.message });
    const { error } = await db.rpc("lib_import_review", { p_review: reviewId, p_doc: docId, p_path: path, p_by: byUid });
    if (error) { await db.storage.from("library").remove([path]); return reply(400, { error: error.message }); }
    return reply(200, { ok: true, doc_id: docId });
  }

  /* ---------- pg_cron: reminders ---------- */
  if (action === "remind") {
    const { data: sec } = await db.from("review_secrets").select("cron_token").eq("id", 1).single();
    if (!sec?.cron_token || req.headers.get("x-cron-token") !== sec.cron_token) return reply(403, { error: "Forbidden" });
    if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });
    const { data: due, error } = await db.rpc("lib_reminders_due");
    if (error) return reply(500, { error: error.message });
    type Due = { doc_id: string; reminder_id: string; slip: string; key: string; anchor: string; anchor_date: string; offset_days: number; message: string; pending: boolean };
    const rows = (due ?? []) as Due[];
    if (!rows.length) return reply(200, { ok: true, sent: 0 });
    const { data: docs } = await db.from("lib_docs").select("id, title, visibility, review_due, review_by, owner_slip, created_by_slip")
      .in("id", [...new Set(rows.map((r) => r.doc_id))]);
    const docById = new Map((docs ?? []).map((d) => [d.id, d]));
    const who = await people([...new Set(rows.map((r) => r.slip))]);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
    // What one reminder says, in plain words.
    const line = (r: Due) => {
      const d = docById.get(r.doc_id)!;
      const owner = (d.owner_slip ?? d.created_by_slip) === r.slip;
      let what = "";
      if (r.anchor === "review_due") {
        what = r.pending ? `is waiting for your approval, due ${esc(fmtDay(r.anchor_date))}` : `has approvals due ${esc(fmtDay(r.anchor_date))}`;
      } else if (r.anchor === "review_by") {
        what = (r.anchor_date < today ? `was due for review on ${esc(fmtDay(r.anchor_date))} and is overdue`
                                      : `is due for review by ${esc(fmtDay(r.anchor_date))}`) +
               (owner ? ". You're listed as the person who keeps it up to date" : "");
      } else what = "has a reminder for you";
      return `<li style="margin-bottom:10px"><a href="${esc(docLink(d.id))}" style="color:#1c5d6e;font-weight:bold">${esc(d.title)}</a> ${what}.` +
        (r.message ? `<div style="border-left:3px solid #c9a24a;padding:2px 0 2px 10px;margin-top:6px">${esc(r.message).replace(/\n/g, "<br>")}</div>` : "") + `</li>`;
    };
    // One email per person, listing everything that came due for them.
    const bySlip = new Map<string, Due[]>();
    for (const r of rows) (bySlip.get(r.slip) ?? bySlip.set(r.slip, []).get(r.slip)!).push(r);
    let sent = 0, failed = 0, skipped = 0;
    for (const [slip, list] of bySlip) {
      const p = who.get(slip);
      // Several reminders for the same document and date at once: send one line for it.
      const items = new Map<string, Due>();
      for (const r of list) { const k = r.doc_id + r.anchor + (r.message || ""); if (!items.has(k)) items.set(k, r); }
      const ok = [...items.values()].filter((r) => { const d = docById.get(r.doc_id); return d && (d.visibility !== "board" || p?.is_board); });
      if (!p || !EMAIL.test(p.email) || !ok.length) { skipped++; }
      else {
        const one = new Set(ok.map((r) => r.doc_id)).size === 1 ? docById.get(ok[0].doc_id)!.title : "";
        const approvals = ok.every((r) => r.anchor === "review_due" && r.pending);
        const subject = approvals ? `Reminder: please review ${one || "documents in the Document Library"}`
                                  : `Reminder: ${one || "Document Library"}`;
        const html = wrap(p.name, `<p>This is a reminder from the marina's Document Library:</p><ul style="padding-left:20px">${ok.map(line).join("")}</ul>` +
          button(one ? docLink(ok[0].doc_id) : `${SITE}/library.html`, "Open the Document Library"));
        if (await sendOne(p.email, subject, html)) sent++; else { failed++; continue; }
      }
      // Record them as handled (also when there's no one to email), so they aren't retried.
      await db.from("lib_reminder_log").upsert(list.map((r) => ({ reminder_id: r.reminder_id, slip: r.slip, key: r.key })), { ignoreDuplicates: true });
    }
    return reply(200, { ok: true, sent, failed, skipped });
  }

  /* ---------- logged-in board members and admins ---------- */
  const auth = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: caller } = await db.auth.getUser(auth);
  if (!caller?.user) return reply(401, { error: "Please log in again." });
  const { data: me } = await db.from("members").select("slip, active, owner_name, board_name").eq("user_id", caller.user.id).maybeSingle();
  const { data: isAdmin } = await db.rpc("admin_by_uid", { p_uid: caller.user.id });
  const { data: boardSlip } = await db.rpc("board_slip_by_uid", { p_uid: caller.user.id });
  if (!me?.active || (!isAdmin && !boardSlip)) return reply(403, { error: "The Document Library is for the board and admins." });
  const mySlip = (boardSlip as string | null) ?? me.slip;
  const myName = (me.board_name || String(me.owner_name ?? "").split(",")[0] || mySlip).trim();
  const log = (doc: string, act: string, detail = "") =>
    db.from("lib_history").insert({ doc_id: doc, slip: mySlip, name: myName, action: act, detail });

  if (action === "import_review") {
    if (!boardSlip) return reply(403, { error: "Only board members can move board reviews into the Library." });
    return importReview(String(b.review_id ?? ""), caller.user.id);
  }

  const id = String(b.doc_id ?? "");
  if (!UUID.test(id)) return reply(400, { error: "Invalid document" });
  const { data: doc } = await db.from("lib_docs").select("*").eq("id", id).maybeSingle();
  const d = doc as Doc | null;
  if (!d || !(boardSlip || (isAdmin && d.visibility === "board_admins"))) return reply(404, { error: "That document doesn't exist or you can't see it." });

  if (action === "notify") {
    if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });
    if (d.status !== "in_review") return reply(409, { error: "This document isn't under review." });
    const { data: list } = await db.from("lib_approvers").select("id, slip, decision, notified_at").eq("doc_id", id);
    const todo = (list ?? []).filter((a) => !a.decision && !a.notified_at);
    const who = await people(todo.map((a) => a.slip));
    let sent = 0;
    const noEmail: string[] = [];
    for (const a of todo) {
      const p = who.get(a.slip);
      if (!p || !EMAIL.test(p.email) || (d.visibility === "board" && !p.is_board)) { noEmail.push(a.slip); continue; }
      const html = wrap(p.name, `<p>${esc(myName)} has asked you to review and approve <strong>${esc(d.title)}</strong> (version ${d.current_version}) in the marina's Document Library.</p>` +
        (d.review_due ? `<p>Please respond by <strong>${esc(fmtDay(d.review_due))}</strong>.</p>` : "") +
        `<p>You can approve it, ask for changes, or reject it, with a comment.</p>` + button(docLink(id), "Open the document"));
      if (await sendOne(p.email, `Please review: ${d.title}`, html)) {
        sent++;
        await db.from("lib_approvers").update({ notified_at: new Date().toISOString() }).eq("id", a.id);
      } else noEmail.push(a.slip);
    }
    return reply(200, { ok: true, sent, noEmail });
  }

  // Email whoever sent it for approval and the owner (not the person who just acted), only people
  // who can see the document.
  async function tellSenderAndOwner(subject: string, body: string) {
    const slips = [...new Set([d!.review_started_by, d!.owner_slip ?? d!.created_by_slip].filter((s): s is string => !!s && s !== mySlip))];
    const who = await people(slips);
    let n = 0;
    for (const s of slips) {
      const p = who.get(s);
      if (!p || !EMAIL.test(p.email)) continue;
      if (d!.visibility === "board" && !p.is_board) continue;
      if (await sendOne(p.email, subject, wrap(p.name, body + button(docLink(id), "Open the document")))) n++;
    }
    return n;
  }

  // After an approver responds: email on rejection or a request for changes, and when the
  // document becomes fully approved. Each response / approval is emailed once.
  if (action === "responded") {
    if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });
    let sent = 0;
    const { data: resp } = await db.from("lib_responses").select("*").eq("doc_id", id).eq("slip", mySlip)
      .is("emailed_at", null).order("at", { ascending: false }).limit(1).maybeSingle();
    if (resp) {
      await db.from("lib_responses").update({ emailed_at: new Date().toISOString() }).eq("id", resp.id);
      if (resp.decision !== "approved") {
        sent += await tellSenderAndOwner(`${resp.decision === "rejected" ? "Rejected" : "Changes requested"}: ${d.title}`,
          `<p><strong>${esc(myName)}</strong> has ${DECIDED[resp.decision]} <strong>${esc(d.title)}</strong> (version ${resp.version}).</p>` +
          (resp.comment ? `<div style="border-left:3px solid #c9a24a;padding:2px 0 2px 12px;margin:14px 0">${esc(resp.comment).replace(/\n/g, "<br>")}</div>` : "") +
          (resp.markup_path ? `<p>They attached a marked-up copy (${esc(resp.markup_name)}), which you can open on the document's page.</p>` : ""));
      }
    }
    if (d.status === "approved" && d.approved_at && (!d.approved_emailed_at || d.approved_emailed_at < d.approved_at)) {
      await db.from("lib_docs").update({ approved_emailed_at: new Date().toISOString() }).eq("id", id);
      sent += await tellSenderAndOwner(`Approved: ${d.title}`,
        `<p><strong>${esc(d.title)}</strong> (version ${d.approved_version}) has been approved by the approvers.</p>` +
        `<p>If it should go to members, you can publish it to Marina Documents from the document's page.</p>`);
    }
    return reply(200, { ok: true, sent });
  }

  // A "small fix" version: tell the approvers what changed (their approvals still stand).
  if (action === "changed") {
    if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });
    const { data: v } = await db.from("lib_versions").select("*").eq("doc_id", id).eq("version", d.current_version).maybeSingle();
    if (!v || !v.kept_approvals || v.change_emailed_at) return reply(200, { ok: true, sent: 0 });
    await db.from("lib_versions").update({ change_emailed_at: new Date().toISOString() }).eq("id", v.id);
    const { data: list } = await db.from("lib_approvers").select("slip, decision").eq("doc_id", id);
    const slips = (list ?? []).map((a) => a.slip).filter((s) => s !== mySlip);
    const who = await people(slips);
    let sent = 0;
    for (const s of slips) {
      const p = who.get(s);
      if (!p || !EMAIL.test(p.email) || (d.visibility === "board" && !p.is_board)) continue;
      const html = wrap(p.name, `<p>${esc(myName)} uploaded version ${v.version} of <strong>${esc(d.title)}</strong> as a small fix, so approvals given so far still stand.</p>` +
        (v.note ? `<p>What changed: ${esc(v.note)}</p>` : "") +
        `<p>You can compare it with the previous version on the document's page.</p>` + button(docLink(id), "See what changed"));
      if (await sendOne(p.email, `Small fix to ${d.title}`, html)) sent++;
    }
    return reply(200, { ok: true, sent });
  }

  if (action === "publish") {
    if (d.status !== "approved" || d.approved_version !== d.current_version) return reply(409, { error: "Only an approved document can be published. Get the latest version approved first." });
    const category = String(b.category ?? "");
    if (!PUBLISH_CATS.includes(category)) return reply(400, { error: "Pick a Marina Documents section." });
    const isPublic = !!b.is_public;
    const { data: v } = await db.from("lib_versions").select("*").eq("doc_id", id).eq("version", d.current_version).single();
    if (!v) return reply(404, { error: "The file for this version is missing." });
    // A version written online (.html) is published as the PDF the page made from it, uploaded
    // to library/<doc>/pub/...pdf just before this call.
    const online = /\.html?$/i.test(String(v.file_name));
    let src = v.storage_path, fileName = String(v.file_name), srcMime = String(v.mime_type);
    if (online) {
      const pp = String(b.pdf_path ?? "");
      if (!pp.startsWith(`${id}/pub/`) || !/^[0-9A-Za-z._-]+\.pdf$/.test(pp.slice(id.length + 5))) {
        return reply(400, { error: "This version was written online and needs to be turned into a PDF first. Please try again." });
      }
      src = pp; srcMime = "application/pdf";
      fileName = (String(d.title).replace(/[^A-Za-z0-9 ._-]+/g, "").trim().slice(0, 100) || "document") + ".pdf";
    }
    const { data: blob, error: de } = await db.storage.from("library").download(src);
    if (online) await db.storage.from("library").remove([src]);
    if (de || !blob) return reply(500, { error: "Couldn't read the file: " + (de?.message ?? "unknown error") });
    const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120) || "document";
    const dest = `library/${id}/v${v.version}-${Date.now()}-${safe}`;
    const mime = DOC_MIME.has(srcMime) ? srcMime : "application/octet-stream";
    const { error: ue } = await db.storage.from("marina-docs").upload(dest, blob, { contentType: mime, upsert: false });
    if (ue) return reply(500, { error: "Couldn't copy the file: " + ue.message });
    const row = {
      category, title: d.title, description: d.description, doc_date: d.effective_date, storage_path: dest,
      file_name: fileName, mime_type: mime, size_bytes: blob.size, is_public: isPublic, active: true,
      approval_status: "approved", published_at: new Date().toISOString(), submitted_by: mySlip,
    };
    let oldPath: string | null = null, docId = d.published_document_id;
    if (docId) {
      const { data: old } = await db.from("documents").select("storage_path").eq("id", docId).maybeSingle();
      if (old) oldPath = old.storage_path; else docId = null;
    }
    if (docId) {
      const { error } = await db.from("documents").update(row).eq("id", docId);
      if (error) { await db.storage.from("marina-docs").remove([dest]); return reply(500, { error: error.message }); }
    } else {
      const { data: ins, error } = await db.from("documents").insert(row).select("id").single();
      if (error) { await db.storage.from("marina-docs").remove([dest]); return reply(500, { error: error.message }); }
      docId = ins.id;
      await db.from("lib_docs").update({ published_document_id: docId }).eq("id", id);
    }
    if (oldPath && oldPath !== dest) await db.storage.from("marina-docs").remove([oldPath]);
    await log(id, "published", `Version ${v.version} published to Marina Documents${isPublic ? " (public on the website)" : " (slip owners)"}`);
    return reply(200, { ok: true, document_id: docId });
  }

  if (action === "unpublish") {
    if (!d.published_document_id) return reply(200, { ok: true });
    const { data: old } = await db.from("documents").select("storage_path").eq("id", d.published_document_id).maybeSingle();
    await db.from("documents").delete().eq("id", d.published_document_id);
    if (old?.storage_path) await db.storage.from("marina-docs").remove([old.storage_path]);
    await db.from("lib_docs").update({ published_document_id: null }).eq("id", id);
    await log(id, "unpublished", "Removed from Marina Documents");
    return reply(200, { ok: true });
  }

  return reply(400, { error: "Unknown action" });
});
