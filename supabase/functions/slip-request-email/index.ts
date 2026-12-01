// Emails the marina office about a new slip request from the public Request a Slip page (called by
// the database right after a request is saved, with { id }). Sends to site_settings.slip_request_email
// (one or more addresses, separated by commas), or the Help Requests default address
// (site_settings.help_notify_email) when that is blank. Each request is emailed at most once.
// Replying to the email goes to the person who sent the request.
// The person who sent the request also gets a confirmation email with a copy of what they sent;
// replying to that one goes to the marina office (OFFICE_EMAIL below).
//
// Secrets: RESEND_API_KEY (required); MAIL_FROM or RESET_FROM for the sender.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const row = (k: string, v: string) =>
  `<tr><td style="padding:6px 12px 6px 0;color:#5c6b7a;vertical-align:top">${k}</td><td style="padding:6px 0;font-weight:bold">${v}</td></tr>`;
const OFFICE_EMAIL = "newberngrand@f3marina.com";
const day = (d: string | null) => d
  ? new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })
  : "";

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  let id = "";
  try { id = String((await req.json()).id ?? ""); } catch { return json(400, { error: "Invalid request" }); }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json(400, { error: "Invalid request" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from("slip_requests").select("*").eq("id", id).maybeSingle();
  if (!s) return json(404, { error: "No such request" });
  if (s.notified_at) return json(200, { already: true });

  const { data: settings } = await db.from("site_settings").select("key, value").in("key", ["slip_request_email", "help_notify_email"]);
  const map: Record<string, string> = {};
  for (const x of settings ?? []) map[x.key] = x.value;
  const list = (v: unknown) => String(v ?? "").split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  const to = list(map.slip_request_email).length ? list(map.slip_request_email) : list(map.help_notify_email);
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return json(500, { error: "RESEND_API_KEY not set" });

  // Claim the request so a repeat call can't send it twice.
  const { data: claimed } = await db.from("slip_requests").update({ notified_at: new Date().toISOString() })
    .eq("id", id).is("notified_at", null).select("id");
  if (!claimed?.length) return json(200, { already: true });

  const name = `${s.first_name} ${s.last_name}`.trim();
  const tel = s.phone.replace(/[^\d+]/g, "");
  const nights = s.arrival && s.departure ? Math.round((Date.parse(s.departure) - Date.parse(s.arrival)) / 86400000) : null;
  const details = `<table style="border-collapse:collapse;margin:12px 0">
      ${row("Name", esc(s.last_name) + ", " + esc(s.first_name))}
      ${row("Email", esc(s.email))}
      ${s.phone ? row("Phone", esc(s.phone)) : ""}
      ${s.vessel_name ? row("Vessel", esc(s.vessel_name)) : ""}
      ${s.length ? row("Length", esc(s.length)) : ""}
      ${s.beam ? row("Beam", esc(s.beam)) : ""}
      ${s.draft ? row("Draft", esc(s.draft)) : ""}
      ${s.arrival ? row("Arriving", esc(day(s.arrival))) : ""}
      ${s.departure ? row("Departing", esc(day(s.departure)) + (nights !== null ? ` (${nights} night${nights === 1 ? "" : "s"})` : "")) : ""}
    </table>
    ${s.plans ? `<p style="margin:14px 0 6px;color:#5c6b7a">Your plans:</p><div style="white-space:pre-wrap;background:#f4f6f8;border-radius:8px;padding:12px 14px;line-height:1.5">${esc(s.plans)}</div>` : ""}`;
  const confirmHtml = `<div style="font-family:Arial,sans-serif;color:#1c2733;max-width:560px">
    <h2 style="color:#0b2540;margin:0 0 6px">Thanks, ${esc(s.first_name)}! We received your slip request.</h2>
    <p style="line-height:1.5">The marina office will check availability and get back to you by email or phone. This is not a booking yet: your slip is confirmed once we contact you.</p>
    <p style="margin:16px 0 0;color:#5c6b7a">Here is what you sent:</p>
    ${details}
    <p style="line-height:1.5;margin-top:16px">Need to change something or have a question? Just reply to this email, or call us at <a href="tel:+12526380318">(252) 638-0318</a>, open daily 8:30 AM &ndash; 5:00 PM.</p>
    <p style="color:#5c6b7a;font-size:13px;margin-top:16px">New Bern Grand Marina &middot; 134 Craven St, New Bern, NC 28560 &middot; <a href="https://newberngrand.com">newberngrand.com</a></p>
  </div>`;
  const html = `<div style="font-family:Arial,sans-serif;color:#1c2733;max-width:560px">
    <h2 style="color:#0b2540;margin:0 0 6px">Slip request from ${esc(name)}</h2>
    <table style="border-collapse:collapse;margin:12px 0">
      ${row("Name", esc(s.last_name) + ", " + esc(s.first_name))}
      ${row("Email", `<a href="mailto:${esc(s.email)}">${esc(s.email)}</a>`)}
      ${s.phone ? row("Phone", `${esc(s.phone)} &nbsp;<a href="tel:${esc(tel)}">Call</a> &middot; <a href="sms:${esc(tel)}">Text</a>`) : ""}
      ${s.vessel_name ? row("Vessel", esc(s.vessel_name)) : ""}
      ${s.length ? row("Length", esc(s.length)) : ""}
      ${s.beam ? row("Beam", esc(s.beam)) : ""}
      ${s.draft ? row("Draft", esc(s.draft)) : ""}
      ${s.arrival ? row("Arriving", esc(day(s.arrival))) : ""}
      ${s.departure ? row("Departing", esc(day(s.departure)) + (nights !== null ? ` (${nights} night${nights === 1 ? "" : "s"})` : "")) : ""}
      ${row("Sent", esc(new Date(s.created_at).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })))}
    </table>
    ${s.plans ? `<p style="margin:14px 0 6px;color:#5c6b7a">Their plans:</p><div style="white-space:pre-wrap;background:#f4f6f8;border-radius:8px;padding:12px 14px;line-height:1.5">${esc(s.plans)}</div>` : ""}
    <p style="color:#5c6b7a;font-size:13px;margin-top:16px">Sent from the Request a Slip page on newberngrand.com. Reply to this email to answer ${esc(s.first_name)} directly.</p>
  </div>`;
  const from = Deno.env.get("MAIL_FROM") ?? Deno.env.get("RESET_FROM") ?? "New Bern Grand Marina <onboarding@resend.dev>";
  const send = (body: Record<string, unknown>) => fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, ...body }),
  });
  if (to.length) {
    const r = await send({ to, subject: `Slip request: ${name}${s.vessel_name ? " (" + s.vessel_name + ")" : ""}${s.arrival ? ", arriving " + day(s.arrival) : ""}`, html, reply_to: s.email });
    if (!r.ok) {
      await db.from("slip_requests").update({ notified_at: null }).eq("id", id);
      const t = await r.text();
      console.log("slip-request-email failed", id, r.status, t);
      return json(502, { error: `${r.status} ${t}` });
    }
  }
  // Confirmation to the person who sent the request (only after the office email, so a retry can't send it twice).
  const c = await send({ to: [s.email], subject: "We received your slip request - New Bern Grand Marina", html: confirmHtml, reply_to: OFFICE_EMAIL });
  if (!c.ok) console.log("slip-request confirmation failed", id, c.status, await c.text());
  return json(200, { sent: to.length, confirmation: c.ok });
});
