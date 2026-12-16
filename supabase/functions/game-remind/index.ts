// 5 Card Poker Run reminders (migration 081_game_reminders.sql).
// pg_cron (header x-cron-token): { action: "remind" } -> emails each player who missed yesterday's
// game day and hasn't picked yet today, on games with "Email a reminder to players who miss a day" ticked.
// Needs the RESEND_API_KEY secret (the same one the other email functions use).
// Turn OFF "Verify JWT" for this function: pg_cron calls it with its own token instead.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SITE = "https://newberngrand.com";
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type Due = {
  entry_id: string; event_id: string; title: string; prize: string; name: string; email: string;
  day: number; picks_left: number; last_day: boolean; ends_at: string;
};

function wrap(name: string, body: string) {
  return `<div style="font-family:Arial,sans-serif;color:#1c2733;max-width:600px;line-height:1.55">
    <p>${name ? `Hi ${esc(name)},` : "Hello,"}</p>
    ${body}
    <p style="margin-top:24px">New Bern Grand Marina<br>134 Craven St, New Bern, NC &middot; (252) 638-0318<br><a href="${SITE}" style="color:#1c5d6e">newberngrand.com</a></p>
  </div>`;
}
const button = (href: string, text: string) =>
  `<p style="margin:22px 0"><a href="${esc(href)}" style="display:inline-block;padding:12px 20px;background:#0b2540;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold">${esc(text)} &rarr;</a></p>`;

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: sec } = await db.from("review_secrets").select("cron_token").eq("id", 1).single();
  if (!sec?.cron_token || req.headers.get("x-cron-token") !== sec.cron_token) return reply(403, { error: "Forbidden" });
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return reply(500, { error: "Email isn't set up (RESEND_API_KEY missing)." });
  const from = Deno.env.get("MAIL_FROM") ?? Deno.env.get("RESET_FROM") ?? "New Bern Grand Marina <onboarding@resend.dev>";

  const { data, error } = await db.rpc("game_reminders_due");
  if (error) return reply(500, { error: error.message });
  const rows = (data ?? []) as Due[];
  let sent = 0, failed = 0;
  for (const r of rows) {
    const link = `${SITE}/game.html?id=${r.event_id}`;
    const ends = new Date(r.ends_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
    const when = r.last_day ? `before the game ends at ${esc(ends)} today` : "before midnight tonight";
    const picks = r.picks_left === 1 ? "one slip" : `${r.picks_left} slips`;
    const subject = `Poker Run: you missed yesterday — play today to stay in`;
    const html = wrap(r.name,
      `<p>You missed yesterday in <strong>${esc(r.title)}</strong>. You're still in the game, but you need to pick <strong>${picks}</strong> ${when}.</p>` +
      `<p>Miss today too and you're out of the game.</p>` +
      (r.prize ? `<p>Prize: ${esc(r.prize)}</p>` : "") +
      button(link, "Play today's turn") +
      `<p style="color:#5a6b7b;font-size:13px">You're getting this because you signed up for this game. It's the only reminder you'll get today.</p>`);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [r.email], subject, html }),
    });
    if (!res.ok) { failed++; continue; }
    sent++;
    await db.from("game_reminders_sent").upsert({ entry_id: r.entry_id, day: r.day }, { ignoreDuplicates: true });
  }
  return reply(200, { ok: true, sent, failed });
});
