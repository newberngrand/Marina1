// Google Drive copies of board review documents (Board page > Documents).
// Uses the site's Google Drive connection from Admin > Maintenance (backup_secrets). That
// connection may only touch files and folders the site made itself, so the board's folders live
// under "New Bern Grand Marina board documents" in that Drive and are listed in board_drive_folders.
//
// Board members and admins (signed in), POST { action, ... }:
//   folders                          -> { connected, account, folders: [{ id, parent_id, name, is_root, is_default }] }
//   create_folder { parent_id, name } -> makes a folder inside one of the board's folders
//   set_default { id }               -> the folder picked first on the upload page
//   copy { review_id, folder_id }    -> copies the review's file into that folder (replacing an earlier copy)
// Deploy with verify_jwt off: this file checks the caller itself.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const DRIVE = "https://www.googleapis.com/drive/v3";
const DRIVE_UP = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "application/vnd.google-apps.folder";
const ROOT_NAME = "New Bern Grand Marina board documents";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function token(): Promise<string | null> {
  const { data: s } = await db.from("backup_secrets").select("google_client_id, google_client_secret, google_refresh_token").eq("id", 1).single();
  if (!s?.google_refresh_token) return null;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: s.google_client_id, client_secret: s.google_client_secret, refresh_token: s.google_refresh_token, grant_type: "refresh_token" }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error === "invalid_grant" ? "Google Drive needs to be connected again (Admin > Maintenance)." : `Google sign-in: ${j.error_description ?? j.error ?? r.status}`);
  return j.access_token;
}
async function gfetch(tok: string, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${tok}`, ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`Google Drive ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}
async function mkFolder(tok: string, name: string, parent?: string): Promise<string> {
  const r = await gfetch(tok, `${DRIVE}/files?fields=id&supportsAllDrives=true`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
  });
  return (await r.json()).id;
}
async function alive(tok: string, id: string) {
  const r = await fetch(`${DRIVE}/files/${encodeURIComponent(id)}?fields=id,trashed&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${tok}` } });
  return r.ok && !(await r.json()).trashed;
}
async function ensureRoot(tok: string) {
  const { data: root } = await db.from("board_drive_folders").select("id").eq("is_root", true).maybeSingle();
  if (root && await alive(tok, root.id)) return root.id;
  if (root) await db.from("board_drive_folders").delete().eq("id", root.id);   // removed in Drive: start over
  const id = await mkFolder(tok, ROOT_NAME);
  await db.from("board_drive_folders").insert({ id, name: ROOT_NAME, is_root: true, is_default: true });
  return id;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return reply(400, { error: "Invalid request" }); }

  const auth = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: caller } = await db.auth.getUser(auth);
  if (!caller?.user) return reply(401, { error: "Please log in again." });
  const [{ data: isAdmin }, { data: boardSlip }] = await Promise.all([
    db.rpc("admin_by_uid", { p_uid: caller.user.id }), db.rpc("board_slip_by_uid", { p_uid: caller.user.id })]);
  if (!isAdmin && !boardSlip) return reply(403, { error: "Only board members can do that." });

  try {
    const action = String(b.action ?? "");
    const { data: s } = await db.from("backup_secrets").select("google_account").eq("id", 1).single();
    const tok = await token();
    if (!tok) return action === "folders" ? reply(200, { connected: false, folders: [] })
      : reply(409, { error: "Google Drive isn't connected yet. An admin can connect it under Admin > Maintenance." });

    if (action === "folders") {
      await ensureRoot(tok);
      const { data } = await db.from("board_drive_folders").select("id, parent_id, name, is_root, is_default").order("name");
      return reply(200, { connected: true, account: s?.google_account ?? null, folders: data ?? [] });
    }

    if (action === "create_folder") {
      const name = String(b.name ?? "").trim().replace(/[\\/]+/g, "-").slice(0, 120);
      if (!name) return reply(400, { error: "Please enter a folder name." });
      const parent = String(b.parent_id ?? "") || await ensureRoot(tok);
      const { data: p } = await db.from("board_drive_folders").select("id").eq("id", parent).maybeSingle();
      if (!p) return reply(400, { error: "Choose one of the board's folders to put it in." });
      const { data: dup } = await db.from("board_drive_folders").select("id").eq("parent_id", parent).ilike("name", name).maybeSingle();
      if (dup) return reply(200, { ok: true, id: dup.id });
      const id = await mkFolder(tok, name, parent);
      await db.from("board_drive_folders").insert({ id, parent_id: parent, name });
      return reply(200, { ok: true, id });
    }

    if (action === "set_default") {
      const id = String(b.id ?? "");
      const { data: f } = await db.from("board_drive_folders").select("id").eq("id", id).maybeSingle();
      if (!f) return reply(404, { error: "That folder isn't on the list." });
      await db.from("board_drive_folders").update({ is_default: false }).eq("is_default", true);
      await db.from("board_drive_folders").update({ is_default: true }).eq("id", id);
      return reply(200, { ok: true });
    }

    if (action === "copy") {
      const id = String(b.review_id ?? "");
      if (!UUID.test(id)) return reply(400, { error: "Invalid document" });
      const { data: rv } = await db.from("doc_reviews").select("id, board, title, storage_path, file_name, mime_type, drive_file_id, drive_folder_id").eq("id", id).maybeSingle();
      if (!rv || (!rv.board && !isAdmin)) return reply(404, { error: "That document is no longer under review." });
      const folder = String(b.folder_id ?? "") || rv.drive_folder_id || await ensureRoot(tok);
      const { data: f } = await db.from("board_drive_folders").select("id").eq("id", folder).maybeSingle();
      if (!f) return reply(400, { error: "Choose one of the board's Google Drive folders." });
      if (!await alive(tok, folder)) {
        await db.from("board_drive_folders").delete().eq("id", folder);
        return reply(409, { error: "That folder was removed from Google Drive. Please choose another folder." });
      }
      await db.from("doc_reviews").update({ drive_folder_id: folder, drive_status: "pending", drive_error: null }).eq("id", id);
      try {
        const { data: blob, error } = await db.storage.from("marina-docs").download(rv.storage_path);
        if (error || !blob) throw new Error("The file could not be read from the website's storage.");
        const type = rv.mime_type || blob.type || "application/octet-stream";
        const init = await gfetch(tok, `${DRIVE_UP}/files?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink`, {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type, "X-Upload-Content-Length": String(blob.size) },
          body: JSON.stringify({ name: rv.file_name, parents: [folder], description: `Board review: ${rv.title}` }),
        });
        const loc = init.headers.get("Location");
        await init.body?.cancel();
        if (!loc) throw new Error("Google Drive did not start the upload.");
        const up = await fetch(loc, { method: "PUT", headers: { "Content-Type": type }, body: blob });
        if (!up.ok) throw new Error(`Google Drive upload ${up.status}: ${(await up.text()).slice(0, 300)}`);
        const file = await up.json();
        // Replace an earlier copy (a new version of the file, or a move to another folder).
        if (rv.drive_file_id && rv.drive_file_id !== file.id) {
          await fetch(`${DRIVE}/files/${rv.drive_file_id}?supportsAllDrives=true`, {
            method: "PATCH", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }),
          }).catch(() => {});
        }
        await db.from("doc_reviews").update({ drive_file_id: file.id, drive_url: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`, drive_status: "copied", drive_error: null }).eq("id", id);
        return reply(200, { ok: true, url: file.webViewLink });
      } catch (ex) {
        const msg = (ex as Error).message.slice(0, 500);
        await db.from("doc_reviews").update({ drive_status: "failed", drive_error: msg }).eq("id", id);
        return reply(502, { error: msg });
      }
    }
    return reply(400, { error: "Unknown action" });
  } catch (ex) {
    return reply(500, { error: (ex as Error).message });
  }
});
