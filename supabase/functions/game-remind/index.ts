// Poker Run reminders: emails players who haven't played yet today.
//   pg_cron (header x-cron-token): { action: "remind" } -> the day's automatic reminders (game_reminders_due)
//   Admin (logged in): { action: "send", event_id, who: "missed" | "all" } -> sends now, to everyone on
//        that list, even if they already had a reminder today
// The players to remind come from game_reminder_targets (migration 081).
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

type Target = { entry_id: string; name: string; email: string | null; missed: boolean; picks_left: number; day: number; reminded: boolean };
type Game = { id: string; title: string; ends_at: string; game_prize: string };

function wrap(name: string, body: string) {
  return `<div style="font-family:Arial,sans-serif;color:#1c2733;max-width:600px;line-height:1.55">
    <p>${name ? `Hi ${esc(name)},` : "Hello,"}</p>
    ${body}
    <p style="margin-top:24px">New Bern Grand Marina<br>134 Craven St, New Bern, NC &middot; (252) 638-0318<br><a href="${SITE}" style="color:#1c5d6e">newberngrand.com</a></p>
  </div>`;
}
const button = (href: string, text: string) =>
  `<p style="margin:22px 0"><a href="${esc(href)}" style="display:inline-block;padding:12px 20px;background:#0b2540;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold">${esc(text)} &rarr;</a></p>`;

// "Kevin Graham, Trustee under ..." -> "Kevin Graham"
const firstName = (n: string) => String(n ?? "").split(",")[0].trim();

function message(g: Game, t: Target) {
  const last = t.day === 5;
  const closes = last
    ? `The game ends today at ${new Date(g.ends_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" })}.`
    : "Today's picks close at midnight tonight.";
  const picks = t.picks_left === 1 ? "1 pick" : `${t.picks_left} picks`;
  const body = t.missed
    ? `<p>You missed yesterday's pick in <strong>${esc(g.title)}</strong>, so today you get ${picks} to catch up.</p>
       <p><strong>If you miss today too, you'll be out of the game</strong> (two missed days in a row).</p>`
    : `<p>You haven't made today's pick yet in <strong>${esc(g.title)}</strong>. You have ${picks} waiting for you on the marina map.</p>`;
  const subject = t.missed ? `Poker Run: pick today or you're out!` : `Poker Run: don't forget today's pick`;
  return {
    subject,
    html: wrap(firstName(t.name), body + `<p>${closes}</p>` +
      (g.game_prize ? `<p>Prize: ${esc(g.game_prize)}</p>` : "") +
      button(`${SITE}/game.html?id=${g.id}`, "Make my pick") +
      `<p style="color:#5c6b7a;font-size:13px">You'll need to log in to the Member Portal to play.</p>`),
  };
}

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
  if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });

  async function sendOne(to: string, subject: string, html: string) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, html }),
    });
    return res.ok;
  }
  async function games(ids: string[]) {
    const { data } = await db.from("events").select("id, title, ends_at, game_prize").in("id", ids);
    return new Map(((data ?? []) as Game[]).map((g) => [g.id, g]));
  }
  // Email each target and log it. Players with no email are logged too, so the scheduler doesn't retry them.
  async function send(g: Game, list: Target[], manual: boolean) {
    let sent = 0, failed = 0;
    const noEmail: string[] = [];
    for (const t of list) {
      const to = String(t.email ?? "").trim();
      if (EMAIL.test(to)) {
        const m = message(g, t);
        if (await sendOne(to, m.subject, m.html)) sent++; else { failed++; continue; }
      } else noEmail.push(t.name);
      await db.from("game_reminder_log").upsert({ entry_id: t.entry_id, day: t.day, manual, sent_at: new Date().toISOString() });
    }
    return { sent, failed, no_email: noEmail };
  }

  /* ---------- pg_cron: the day's automatic reminders ---------- */
  if (action === "remind") {
    const { data: sec } = await db.from("review_secrets").select("cron_token").eq("id", 1).single();
    if (!sec?.cron_token || req.headers.get("x-cron-token") !== sec.cron_token) return reply(403, { error: "Forbidden" });
    const { data: due, error } = await db.rpc("game_reminders_due");
    if (error) return reply(500, { error: error.message });
    const rows = (due ?? []) as { event_id: string; entry_id: string }[];
    if (!rows.length) return reply(200, { ok: true, sent: 0 });
    const byId = await games([...new Set(rows.map((r) => r.event_id))]);
    let sent = 0, failed = 0;
    for (const [eid, g] of byId) {
      const { data: ev } = await db.from("events").select("game_remind").eq("id", eid).single();
      const { data: targets } = await db.rpc("game_reminder_targets", { p_event: eid, p_who: ev?.game_remind ?? "missed" });
      const want = new Set(rows.filter((r) => r.event_id === eid).map((r) => r.entry_id));
      const r = await send(g, ((targets ?? []) as Target[]).filter((t) => want.has(t.entry_id) && !t.reminded), false);
      sent += r.sent; failed += r.failed;
    }
    return reply(200, { ok: true, sent, failed });
  }

  /* ---------- admins: send now ---------- */
  if (action === "send") {
    const auth = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: caller } = await db.auth.getUser(auth);
    if (!caller?.user) return reply(401, { error: "Please log in again." });
    const { data: isAdmin } = await db.rpc("admin_by_uid", { p_uid: caller.user.id });
    if (!isAdmin) return reply(403, { error: "Admins only." });
    const eid = String(b.event_id ?? ""), who = String(b.who ?? "");
    if (!UUID.test(eid) || !["missed", "all"].includes(who)) return reply(400, { error: "Invalid request" });
    const g = (await games([eid])).get(eid);
    if (!g) return reply(404, { error: "Game not found." });
    const { data: targets, error } = await db.rpc("game_reminder_targets", { p_event: eid, p_who: who });
    if (error) return reply(500, { error: error.message });
    const list = (targets ?? []) as Target[];
    if (!list.length) return reply(200, { ok: true, sent: 0, failed: 0, no_email: [] });
    return reply(200, { ok: true, ...(await send(g, list, true)) });
  }

  return reply(400, { error: "Unknown action" });
});
