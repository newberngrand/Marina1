// Document Library (library.html): emails and publishing.
// Board member or admin (logged in), only for documents they can see:
//   { action: "notify", doc_id }   -> emails approvers who haven't been asked yet for this round
//   { action: "publish", doc_id, category, is_public }
//        -> copies the approved current version into Marina Documents (members, or public too)
//   { action: "unpublish", doc_id } -> takes it out of Marina Documents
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
};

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

  /* ---------- pg_cron: reminders ---------- */
  if (action === "remind") {
    const { data: sec } = await db.from("review_secrets").select("cron_token").eq("id", 1).single();
    if (!sec?.cron_token || req.headers.get("x-cron-token") !== sec.cron_token) return reply(403, { error: "Forbidden" });
    if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });
    const { data: due, error } = await db.rpc("lib_reminders_due");
    if (error) return reply(500, { error: error.message });
    type Due = { doc_id: string; kind: string; slip: string; key: string; label: string };
    const rows = (due ?? []) as Due[];
    if (!rows.length) return reply(200, { ok: true, sent: 0 });
    const { data: docs } = await db.from("lib_docs").select("id, title, visibility, review_due, review_by").in("id", [...new Set(rows.map((r) => r.doc_id))]);
    const docById = new Map((docs ?? []).map((d) => [d.id, d]));
    const who = await people([...new Set(rows.map((r) => r.slip))]);
    // One email per person, listing everything that came due for them.
    const bySlip = new Map<string, Due[]>();
    for (const r of rows) (bySlip.get(r.slip) ?? bySlip.set(r.slip, []).get(r.slip)!).push(r);
    let sent = 0, failed = 0, skipped = 0;
    for (const [slip, list] of bySlip) {
      const p = who.get(slip);
      // Several reminders for the same document at once: keep only the latest.
      const items = new Map<string, Due>();
      for (const r of list) items.set(r.doc_id + r.kind, r);
      const ok = [...items.values()].filter((r) => { const d = docById.get(r.doc_id); return d && (d.visibility !== "board" || p?.is_board); });
      if (!p || !EMAIL.test(p.email) || !ok.length) { skipped++; }
      else {
        const lines = ok.map((r) => {
          const d = docById.get(r.doc_id)!;
          const what = r.kind === "review" ? `waiting for your approval, ${esc(r.label)}${d.review_due ? ` (${esc(fmtDay(d.review_due))})` : ""}`
                                           : `${esc(r.label)}${d.review_by ? ` (review by ${esc(fmtDay(d.review_by))})` : ""}. You're listed as the person who keeps it up to date`;
          return `<li style="margin-bottom:8px"><a href="${esc(docLink(d.id))}" style="color:#1c5d6e;font-weight:bold">${esc(d.title)}</a> &mdash; ${what}.</li>`;
        }).join("");
        const reviewOnly = ok.every((r) => r.kind === "review"), one = ok.length === 1 ? docById.get(ok[0].doc_id)!.title : "";
        const subject = reviewOnly ? `Reminder: please review ${one || "documents in the Document Library"}`
                                   : `Reminder: ${one ? one + " is" : "documents are"} due for review`;
        const html = wrap(p.name, `<p>This is a reminder from the marina's Document Library:</p><ul style="padding-left:20px">${lines}</ul>` +
          button(ok.length === 1 ? docLink(ok[0].doc_id) : `${SITE}/library.html`, "Open the Document Library"));
        if (await sendOne(p.email, subject, html)) sent++; else { failed++; continue; }
      }
      // Record them as handled (also when there's no one to email), so they aren't retried every hour.
      await db.from("lib_reminders_sent").upsert(list.map((r) => ({ doc_id: r.doc_id, kind: r.kind, slip: r.slip, key: r.key })), { ignoreDuplicates: true });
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

  if (action === "publish") {
    if (d.status !== "approved" || d.approved_version !== d.current_version) return reply(409, { error: "Only an approved document can be published. Get the latest version approved first." });
    const category = String(b.category ?? "");
    if (!PUBLISH_CATS.includes(category)) return reply(400, { error: "Pick a Marina Documents section." });
    const isPublic = !!b.is_public;
    const { data: v } = await db.from("lib_versions").select("*").eq("doc_id", id).eq("version", d.current_version).single();
    if (!v) return reply(404, { error: "The file for this version is missing." });
    const { data: blob, error: de } = await db.storage.from("library").download(v.storage_path);
    if (de || !blob) return reply(500, { error: "Couldn't read the file: " + (de?.message ?? "unknown error") });
    const safe = String(v.file_name).replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120) || "document";
    const dest = `library/${id}/v${v.version}-${Date.now()}-${safe}`;
    const mime = DOC_MIME.has(v.mime_type) ? v.mime_type : "application/octet-stream";
    const { error: ue } = await db.storage.from("marina-docs").upload(dest, blob, { contentType: mime, upsert: false });
    if (ue) return reply(500, { error: "Couldn't copy the file: " + ue.message });
    const row = {
      category, title: d.title, description: d.description, doc_date: d.effective_date, storage_path: dest,
      file_name: v.file_name, mime_type: mime, size_bytes: v.size_bytes, is_public: isPublic, active: true,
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
