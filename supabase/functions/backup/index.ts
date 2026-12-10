// Backups for Admin > Maintenance: every database table, every uploaded file and the website's
// files, kept in the private "backups" bucket and, when connected, copied to Google Drive.
//
//   Admins (signed in), POST { action, ... }:
//     start {note?}              begin a backup now
//     delete {id}                remove a backup (here and in Google Drive)
//     keep {id, keep}            pin / unpin (pinned backups are never removed automatically)
//     settings {...}             schedule, how many to keep, failure email
//     drive_client {client_id, client_secret}   the Google OAuth client to use
//     drive_connect              returns the Google sign-in address
//     drive_disconnect
//     drive_copy {id}            copy (or retry copying) one backup to Google Drive
//     downloaded {id}            record a download in the Activity Log
//   pg_cron (header x-backup-token), POST { action: "work" }: continue unfinished work.
//   Google, GET /backup/oauth?code&state: finishes "Connect Google Drive".
//
// Work is done in steps of under ~100 seconds (edge functions stop at 150 s); pg_cron wakes the
// function every minute while anything is unfinished, so large backups simply take a few rounds.
// Secrets: RESEND_API_KEY and MAIL_FROM (failure emails). Deploy with verify_jwt off: this file
// checks the caller itself.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const PROJECT_URL = "https://afejychfqezorwyqfcsh.supabase.co";
const SB_URL = Deno.env.get("SUPABASE_URL") ?? PROJECT_URL;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SITE = "https://newberngrand.com";
const CALLBACK = `${PROJECT_URL}/functions/v1/backup/oauth`;
const REPO_ZIP = "https://codeload.github.com/newberngrand/Marina1/zip/refs/heads/master";
const BUCKET = "backups";
const PAGE_ROWS = 5000;
const BUDGET_MS = 100_000;
const LEASE_S = 140;
const MAX_FAILS = 3;
const DRIVE = "https://www.googleapis.com/drive/v3";
const DRIVE_UP = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "application/vnd.google-apps.folder";
const DRIVE_ROOT_NAME = "New Bern Grand Marina website backups";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}
function redirect(to: string) {
  return new Response(null, { status: 302, headers: { Location: to } });
}

const db = createClient(SB_URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const svcHeaders = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

type Task =
  | { k: "t"; n: string; o: number; c: number } // one page of a table
  | { k: "s" } // database structure
  | { k: "u" } // login accounts
  | { k: "f"; b: string; n: string; s: number } // one uploaded file
  | { k: "w" } // website files
  | { k: "z" }; // finish
type FileRec = { p: string; s: number };
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sizeOf = (x: string | Blob) => (typeof x === "string" ? new Blob([x]).size : x.size);

/* ---------------- storage ---------------- */

async function put(path: string, body: string | Blob, type: string) {
  const blob = typeof body === "string" ? new Blob([body], { type }) : body;
  const { error } = await db.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: true });
  if (error) throw new Error(`Saving ${path}: ${error.message}`);
}

async function copyIn(bucket: string, name: string, dest: string) {
  const r = await fetch(`${SB_URL}/storage/v1/object/copy`, {
    method: "POST",
    headers: { ...svcHeaders, "x-upsert": "true" },
    body: JSON.stringify({ bucketId: bucket, sourceKey: name, destinationBucket: BUCKET, destinationKey: dest }),
  });
  if (r.ok) return;
  const why = await r.text();
  // Copy refused (older storage, or the copy already exists): download and upload instead.
  const { data, error } = await db.storage.from(bucket).download(name);
  if (error || !data) throw new Error(`Copying ${bucket}/${name}: ${error?.message ?? why.slice(0, 200)}`);
  await put(dest, data, data.type || "application/octet-stream");
}

async function removePaths(paths: string[]) {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db.storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`Removing files: ${error.message}`);
  }
}
const allPaths = (b: Row) => [...(b.files as FileRec[]).map((f) => `${b.id}/${f.p}`)];

/* ---------------- activity log and email ---------------- */

async function logEvent(action: string, o: { user?: string | null; slip?: string | null; id?: string; label?: string; details?: Row }) {
  await db.from("activity_log").insert({
    user_id: o.user ?? null, slip: o.slip ?? null, is_member: !!o.slip, action,
    target_type: "backup", target_id: o.id ?? null, target_label: o.label ?? o.id ?? null, details: o.details ?? {},
  });
}

async function notify(subject: string, text: string) {
  const { data: s } = await db.from("backup_settings").select("notify_email").eq("id", 1).single();
  const to = String(s?.notify_email ?? "").split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  const key = Deno.env.get("RESEND_API_KEY");
  if (!to.length || !key) return;
  const from = Deno.env.get("MAIL_FROM") ?? Deno.env.get("RESET_FROM") ?? "New Bern Grand Marina <onboarding@resend.dev>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, text: `${text}\n\nSee Admin > Maintenance: ${SITE}/admin.html#maintenance` }),
  });
  if (!r.ok) console.log("backup notify failed", r.status, await r.text());
}

function easternStamp(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}${p.second}`;
}
const niceName = (id: string) => id.replace(/_(\d\d)(\d\d)(\d\d)$/, " $1.$2");
const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

/* ---------------- making a backup ---------------- */

async function save(id: string, fields: Row) {
  const { error } = await db.from("backups").update(fields).eq("id", id);
  if (error) throw new Error(`Saving progress: ${error.message}`);
}

async function plan(b: Row) {
  const { data: tables, error: te } = await db.rpc("backup_tables");
  if (te) throw new Error(`Listing tables: ${te.message}`);
  const { data: objs, error: oe } = await db.rpc("backup_storage_objects");
  if (oe) throw new Error(`Listing files: ${oe.message}`);
  const tasks: Task[] = [];
  let rows = 0;
  for (const t of tables as { name: string; rows: number }[]) {
    rows += Number(t.rows);
    const pages = Math.max(1, Math.ceil(Number(t.rows) / PAGE_ROWS));
    for (let c = 0; c < pages; c++) tasks.push({ k: "t", n: t.name, o: c * PAGE_ROWS, c: c + 1 });
  }
  tasks.push({ k: "s" }, { k: "u" });
  for (const o of objs as { b: string; n: string; s: number }[]) tasks.push({ k: "f", b: o.b, n: o.n, s: o.s });
  tasks.push({ k: "w" }, { k: "z" });
  const fields = {
    status: "running", tasks, task_total: tasks.length, task_fails: 0, files: [], size_bytes: 0,
    table_count: (tables as unknown[]).length, row_count: rows, file_count: (objs as unknown[]).length,
  };
  await save(b.id, fields);
  Object.assign(b, fields);
}

async function runTask(b: Row, t: Task): Promise<FileRec[]> {
  const base = `${b.id}/`;
  if (t.k === "t") {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/backup_table_page`, {
      method: "POST", headers: svcHeaders, body: JSON.stringify({ t: t.n, off: t.o, lim: PAGE_ROWS }),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`Table ${t.n}: ${text.slice(0, 200)}`);
    const p = `database/${t.n}${t.c > 1 ? `.part${t.c}` : ""}.json`;
    await put(base + p, text, "application/json");
    return [{ p, s: sizeOf(text) }];
  }
  if (t.k === "s") {
    const { data, error } = await db.rpc("backup_schema");
    if (error) throw new Error(`Database structure: ${error.message}`);
    const json = JSON.stringify(data, null, 1);
    const sql = ((data?.migrations ?? []) as Row[]).map((m) =>
      `-- ===== ${m.version} ${m.name ?? ""} =====\n${((m.statements ?? []) as string[]).map((s) => s.trim().replace(/;?$/, ";")).join("\n\n")}\n`).join("\n");
    await put(base + "database/_structure.json", json, "application/json");
    await put(base + "database/_migrations.sql", sql, "application/sql");
    return [{ p: "database/_structure.json", s: sizeOf(json) }, { p: "database/_migrations.sql", s: sizeOf(sql) }];
  }
  if (t.k === "u") {
    const users: Row[] = [];
    for (let page = 1; page < 100; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw new Error(`Login accounts: ${error.message}`);
      for (const u of data.users) {
        users.push({
          id: u.id, email: u.email, phone: u.phone, created_at: u.created_at, last_sign_in_at: u.last_sign_in_at,
          email_confirmed_at: u.email_confirmed_at, banned_until: (u as Row).banned_until ?? null,
          user_metadata: u.user_metadata, app_metadata: u.app_metadata,
        });
      }
      if (data.users.length < 1000) break;
    }
    const json = JSON.stringify(users);
    await put(base + "database/_login_accounts.json", json, "application/json");
    return [{ p: "database/_login_accounts.json", s: sizeOf(json) }];
  }
  if (t.k === "f") {
    const p = `files/${t.b}/${t.n}`;
    await copyIn(t.b, t.n, base + p);
    return [{ p, s: t.s }];
  }
  if (t.k === "w") {
    const r = await fetch(REPO_ZIP);
    if (!r.ok) throw new Error(`Website files from GitHub: ${r.status}`);
    const blob = await r.blob();
    const p = "website/Marina1-master.zip";
    await put(base + p, new Blob([blob], { type: "application/zip" }), "application/zip");
    return [{ p, s: blob.size }];
  }
  return [];
}

async function finish(b: Row, files: FileRec[], size: number) {
  const now = new Date().toISOString();
  const tables = files.filter((f) => /^database\/[^_].*\.json$/.test(f.p)).length;
  const manifest = {
    backup: b.id, kind: b.kind, started: b.created_at, finished: now, started_by_slip: b.started_by_slip, note: b.note,
    tables: b.table_count, table_files: tables, rows: b.row_count, uploaded_files: b.file_count, bytes: size, files,
  };
  const readme = [
    `New Bern Grand Marina website backup ${niceName(b.id)} (Eastern time)`,
    `${b.kind === "manual" ? `Made by hand${b.started_by_slip ? ` (slip ${b.started_by_slip})` : ""}` : "Scheduled"}${b.note ? `: ${b.note}` : ""}`,
    "",
    "database/          every table in the Supabase database, one JSON file per table",
    "                   (big tables are split into .part2, .part3 ... files of 5,000 rows)",
    "database/_structure.json   tables, columns, keys, indexes, security policies, functions, triggers",
    "database/_migrations.sql   every database change ever applied, in order (rebuilds the structure)",
    "database/_login_accounts.json   member login accounts (no passwords: members reset theirs after a full restore)",
    "files/             every uploaded file (documents, photos, videos), by storage bucket",
    "website/           the website's own files from GitHub (pages, scripts, images, edge functions)",
    "manifest.json      what is in this backup",
    "",
    "Restoring is done with care, usually with Claude's help: see Admin > Maintenance.",
  ].join("\n");
  const m = JSON.stringify(manifest, null, 1);
  await put(`${b.id}/manifest.json`, m, "application/json");
  await put(`${b.id}/README.txt`, readme, "text/plain");
  files = [...files, { p: "manifest.json", s: sizeOf(m) }, { p: "README.txt", s: sizeOf(readme) }];
  size += sizeOf(m) + sizeOf(readme);
  const { data: sec } = await db.from("backup_secrets").select("google_refresh_token").eq("id", 1).single();
  await save(b.id, {
    status: "done", finished_at: now, tasks: [], files, size_bytes: size, task_fails: 0, error: null,
    drive_status: sec?.google_refresh_token ? "pending" : "off",
  });
  await logEvent("backup_done", { id: b.id, label: niceName(b.id), details: { kind: b.kind, bytes: size, files: b.file_count, rows: b.row_count } });
  await retention();
}

async function failBackup(b: Row, msg: string) {
  try { await removePaths([...allPaths(b), `${b.id}/manifest.json`, `${b.id}/README.txt`]); } catch (e) { console.log("cleanup", errText(e)); }
  await save(b.id, { status: "failed", finished_at: new Date().toISOString(), tasks: [], stored: false, error: msg.slice(0, 1000) });
  await logEvent("backup_failed", { id: b.id, label: niceName(b.id), details: { kind: b.kind, error: msg.slice(0, 300) } });
  await notify("Website backup failed", `The ${b.kind} website backup started ${niceName(b.id)} (Eastern) did not finish.\n\nReason: ${msg}`);
}

async function runBackup(b: Row, deadline: number) {
  if (Date.now() - new Date(b.created_at).getTime() > 6 * 3600_000) return failBackup(b, "It was still unfinished after 6 hours.");
  if (b.status === "queued") await plan(b);
  let tasks = b.tasks as Task[];
  let files = b.files as FileRec[];
  let size = Number(b.size_bytes) || 0;
  while (tasks.length && Date.now() < deadline) {
    if (tasks[0].k === "z") return finish(b, files, size);
    // Uploaded files go six at a time; everything else one at a time.
    const batch: Task[] = [];
    for (const t of tasks) {
      if (batch.length && (t.k !== "f" || batch[0].k !== "f" || batch.length >= 6)) break;
      batch.push(t);
    }
    try {
      const done = (await Promise.all(batch.map((t) => runTask(b, t)))).flat();
      files = files.concat(done);
      size += done.reduce((a, f) => a + f.s, 0);
      tasks = tasks.slice(batch.length);
      await save(b.id, { tasks, files, size_bytes: size, task_fails: 0 });
      b.files = files;
    } catch (e) {
      const fails = (b.task_fails ?? 0) + 1;
      console.log("backup step failed", b.id, fails, errText(e));
      b.files = files;
      if (fails >= MAX_FAILS) return failBackup(b, errText(e));
      await save(b.id, { task_fails: fails, error: errText(e).slice(0, 1000) });
      return; // try again on the next round
    }
  }
}

/* ---------------- keeping only the newest N ---------------- */

async function retention() {
  const { data: s } = await db.from("backup_settings").select("keep_count, drive_keep").eq("id", 1).single();
  const keep = s?.keep_count ?? 8, driveKeep = s?.drive_keep ?? 12;
  // Copies here: newest `keep` unpinned, finished backups stay.
  const { data: here } = await db.from("backups").select("id, files, drive_status, keep")
    .eq("status", "done").eq("stored", true).eq("keep", false).order("created_at", { ascending: false });
  for (const b of (here ?? []).slice(keep)) {
    if (b.drive_status === "pending" || b.drive_status === "running") continue; // wait for the Drive copy
    await removePaths(allPaths(b));
    if (b.drive_status === "off" || b.drive_status === "removed") await db.from("backups").delete().eq("id", b.id);
    else await save(b.id, { stored: false });
  }
  // Copies in Google Drive.
  const { data: there } = await db.from("backups").select("id, drive_folder_id, stored")
    .eq("drive_status", "done").eq("keep", false).order("created_at", { ascending: false });
  const old = (there ?? []).slice(driveKeep);
  if (old.length) {
    const token = await driveToken().catch(() => null);
    for (const b of old) {
      if (token && b.drive_folder_id) await driveTrash(token, b.drive_folder_id).catch((e) => console.log("drive trash", errText(e)));
      if (b.stored) await save(b.id, { drive_status: "removed", drive_folder_id: null, drive_folders: {} });
      else await db.from("backups").delete().eq("id", b.id);
    }
  }
  // Failed attempts: keep the latest 10 as a record.
  const { data: failed } = await db.from("backups").select("id").eq("status", "failed").order("created_at", { ascending: false });
  const drop = (failed ?? []).slice(10).map((x) => x.id);
  if (drop.length) await db.from("backups").delete().in("id", drop);
}

/* ---------------- Google Drive ---------------- */

async function secrets(): Promise<Row> {
  const { data, error } = await db.from("backup_secrets").select("*").eq("id", 1).single();
  if (error) throw new Error(error.message);
  return data;
}

async function driveToken(): Promise<string> {
  const s = await secrets();
  if (!s.google_refresh_token) throw new Error("Google Drive is not connected.");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: s.google_client_id, client_secret: s.google_client_secret,
      refresh_token: s.google_refresh_token, grant_type: "refresh_token",
    }),
  });
  const j = await r.json();
  if (!r.ok) {
    const e = new Error(j.error === "invalid_grant"
      ? "Google Drive no longer accepts this connection. Press Connect Google Drive again."
      : `Google sign-in: ${j.error_description ?? j.error ?? r.status}`);
    (e as Row).fatal = j.error === "invalid_grant" || j.error === "invalid_client";
    throw e;
  }
  return j.access_token;
}

async function gfetch(token: string, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`Google Drive ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}

async function mkFolder(token: string, name: string, parent?: string): Promise<string> {
  const r = await gfetch(token, `${DRIVE}/files?fields=id&supportsAllDrives=true`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
  });
  return (await r.json()).id;
}

async function driveTrash(token: string, id: string) {
  await gfetch(token, `${DRIVE}/files/${id}?supportsAllDrives=true`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }),
  });
}

async function ensureRoot(token: string): Promise<string> {
  const s = await secrets();
  if (s.drive_root_id) {
    const r = await fetch(`${DRIVE}/files/${s.drive_root_id}?fields=id,trashed&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok && !(await r.json()).trashed) return s.drive_root_id;
  }
  const id = await mkFolder(token, DRIVE_ROOT_NAME);
  await db.from("backup_secrets").update({ drive_root_id: id }).eq("id", 1);
  return id;
}

async function driveUpload(token: string, name: string, parent: string, blob: Blob) {
  const type = blob.type || "application/octet-stream";
  const init = await gfetch(token, `${DRIVE_UP}/files?uploadType=resumable&supportsAllDrives=true`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type, "X-Upload-Content-Length": String(blob.size) },
    body: JSON.stringify({ name, parents: [parent] }),
  });
  const loc = init.headers.get("Location");
  await init.body?.cancel();
  if (!loc) throw new Error("Google Drive did not start the upload.");
  const r = await fetch(loc, { method: "PUT", headers: { "Content-Type": type }, body: blob });
  if (!r.ok) throw new Error(`Google Drive upload ${r.status}: ${(await r.text()).slice(0, 300)}`);
  await r.body?.cancel();
}

async function runDrive(b: Row, deadline: number) {
  const folders: Record<string, string> = b.drive_folders ?? {};
  const files = b.files as FileRec[];
  let i = b.drive_done ?? 0;
  try {
    const token = await driveToken();
    if (!folders[""]) {
      const root = await ensureRoot(token);
      folders[""] = await mkFolder(token, `${niceName(b.id)} ${b.kind === "manual" ? "manual" : "scheduled"}`, root);
      await save(b.id, { drive_status: "running", drive_folder_id: folders[""], drive_folders: folders, drive_error: null });
    } else await save(b.id, { drive_status: "running" });
    const dirOf = async (dir: string): Promise<string> => {
      if (folders[dir]) return folders[dir];
      const cut = dir.lastIndexOf("/");
      const parent = await dirOf(cut < 0 ? "" : dir.slice(0, cut));
      folders[dir] = await mkFolder(token, dir.slice(cut + 1), parent);
      return folders[dir];
    };
    while (i < files.length && Date.now() < deadline) {
      const f = files[i];
      const cut = f.p.lastIndexOf("/");
      const parent = await dirOf(cut < 0 ? "" : f.p.slice(0, cut));
      const { data, error } = await db.storage.from(BUCKET).download(`${b.id}/${f.p}`);
      if (error || !data) throw new Error(`Reading ${f.p}: ${error?.message ?? "missing"}`);
      await driveUpload(token, f.p.slice(cut + 1), parent, data);
      i++;
      await save(b.id, { drive_done: i, drive_folders: folders, task_fails: 0 });
    }
    if (i >= files.length) {
      await save(b.id, { drive_status: "done", drive_finished_at: new Date().toISOString(), drive_error: null });
      await logEvent("backup_drive_copied", { id: b.id, label: niceName(b.id), details: { files: files.length } });
      await retention();
    }
  } catch (e) {
    const fails = (b.task_fails ?? 0) + 1;
    console.log("drive step failed", b.id, fails, errText(e));
    if (fails >= MAX_FAILS || (e as Row).fatal) {
      await save(b.id, { drive_status: "failed", drive_error: errText(e).slice(0, 1000), drive_done: i, drive_folders: folders, task_fails: 0 });
      await notify("Backup copy to Google Drive failed", `Backup ${niceName(b.id)} could not be copied to Google Drive.\n\nReason: ${errText(e)}`);
    } else await save(b.id, { task_fails: fails, drive_error: errText(e).slice(0, 1000), drive_done: i, drive_folders: folders });
  }
}

/* ---------------- the worker ---------------- */

async function work() {
  const { data: got } = await db.rpc("backup_take_lease", { secs: LEASE_S });
  if (!got) return;
  const deadline = Date.now() + BUDGET_MS;
  try {
    const { data: q } = await db.from("backups").select("*").in("status", ["queued", "running"]).order("created_at").limit(1);
    if (q?.length) await runBackup(q[0], deadline);
    if (Date.now() < deadline - 10_000) {
      const { data: d } = await db.from("backups").select("*").eq("status", "done").eq("stored", true)
        .in("drive_status", ["pending", "running"]).order("created_at").limit(1);
      if (d?.length) await runDrive(d[0], deadline);
    }
  } catch (e) {
    console.log("backup work error", errText(e));
  } finally {
    await db.rpc("backup_release_lease");
  }
}
const background = (p: Promise<unknown>) => EdgeRuntime.waitUntil(p.catch((e) => console.log("background", errText(e))));

/* ---------------- Google sign-in callback ---------------- */

async function oauthCallback(url: URL) {
  const back = (q: string) => redirect(`${SITE}/admin.html?${q}#maintenance`);
  const s = await secrets();
  const state = url.searchParams.get("state"), code = url.searchParams.get("code");
  if (url.searchParams.get("error")) return back(`drive_error=${encodeURIComponent(url.searchParams.get("error")!)}`);
  if (!state || state !== s.oauth_state || !s.oauth_state_until || new Date(s.oauth_state_until) < new Date() || !code) {
    return back("drive_error=" + encodeURIComponent("The Google sign-in link expired. Press Connect Google Drive again."));
  }
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: s.google_client_id, client_secret: s.google_client_secret, redirect_uri: CALLBACK, grant_type: "authorization_code" }),
  });
  const j = await r.json();
  if (!r.ok) return back("drive_error=" + encodeURIComponent(`Google: ${j.error_description ?? j.error ?? r.status}`));
  if (!j.refresh_token) return back("drive_error=" + encodeURIComponent("Google did not give a lasting connection. Remove this app's access in your Google Account, then connect again."));
  let account = "";
  try { account = JSON.parse(atob(j.id_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).email ?? ""; } catch { /* not needed */ }
  await db.from("backup_secrets").update({
    google_refresh_token: j.refresh_token, google_account: account || null, drive_root_id: null, oauth_state: null, oauth_state_until: null,
  }).eq("id", 1);
  try { await ensureRoot(j.access_token); } catch (e) { console.log("drive root", errText(e)); }
  const { data: m } = s.oauth_by ? await db.from("members").select("slip").eq("user_id", s.oauth_by).maybeSingle() : { data: null };
  await logEvent("backup_drive_connected", { user: s.oauth_by, slip: m?.slip, label: account || "Google Drive" });
  return back("drive=connected");
}

/* ---------------- requests ---------------- */

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname.endsWith("/oauth")) {
    try { return await oauthCallback(url); } catch (e) {
      return redirect(`${SITE}/admin.html?drive_error=${encodeURIComponent(errText(e))}#maintenance`);
    }
  }
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  let body: Row;
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid request" }); }
  const action = String(body.action ?? "");

  // pg_cron
  const cronTok = req.headers.get("x-backup-token");
  if (cronTok) {
    const s = await secrets();
    if (cronTok !== s.cron_token) return reply(403, { error: "Bad token" });
    if (action === "work") background(work());
    return reply(202, { ok: true });
  }

  // Admins
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: caller, error: callerErr } = await db.auth.getUser(token);
  if (callerErr || !caller?.user) return reply(401, { error: "Please log in again." });
  const { data: me } = await db.from("members").select("slip, active").eq("user_id", caller.user.id).maybeSingle();
  const { data: isAdmin } = await db.rpc("admin_by_uid", { p_uid: caller.user.id });
  if (!me?.active || !isAdmin) return reply(403, { error: "Only board administrators can do this." });
  const who = { user: caller.user.id, slip: me.slip as string };
  const id = String(body.id ?? "");
  const getBackup = async () => {
    const { data } = await db.from("backups").select("*").eq("id", id).maybeSingle();
    return data;
  };

  try {
    if (action === "start") {
      const { data: busy } = await db.from("backups").select("id").in("status", ["queued", "running"]).limit(1);
      if (busy?.length) return reply(409, { error: "A backup is already running. Wait for it to finish." });
      const newId = easternStamp();
      const note = String(body.note ?? "").trim().slice(0, 200) || null;
      const { error } = await db.from("backups").insert({ id: newId, kind: "manual", started_by: who.user, started_by_slip: who.slip, note });
      if (error) return reply(400, { error: error.message });
      await logEvent("backup_started", { ...who, id: newId, label: niceName(newId), details: note ? { note } : {} });
      background(work());
      return reply(200, { ok: true, id: newId });
    }

    if (action === "delete") {
      const b = await getBackup();
      if (!b) return reply(404, { error: "That backup is already gone." });
      if (b.status === "queued" || b.status === "running") return reply(409, { error: "Wait for this backup to finish first." });
      if (b.drive_status === "running") return reply(409, { error: "This backup is being copied to Google Drive right now. Try again in a few minutes." });
      if (b.stored) await removePaths([...allPaths(b), `${b.id}/manifest.json`, `${b.id}/README.txt`]);
      let driveNote = "";
      if (b.drive_folder_id) {
        try { await driveTrash(await driveToken(), b.drive_folder_id); } catch (e) { driveNote = ` The Google Drive copy could not be removed (${errText(e)}); delete it in Drive.`; }
      }
      await db.from("backups").delete().eq("id", id);
      await logEvent("backup_deleted", { ...who, id, label: niceName(id), details: { kind: b.kind, bytes: b.size_bytes } });
      return reply(200, { ok: true, message: `Backup deleted.${driveNote}` });
    }

    if (action === "keep") {
      const b = await getBackup();
      if (!b) return reply(404, { error: "That backup is gone." });
      await save(id, { keep: !!body.keep });
      await logEvent(body.keep ? "backup_kept" : "backup_unkept", { ...who, id, label: niceName(id) });
      if (!body.keep) await retention();
      return reply(200, { ok: true });
    }

    if (action === "downloaded") {
      await logEvent("backup_downloaded", { ...who, id, label: niceName(id) });
      return reply(200, { ok: true });
    }

    if (action === "settings") {
      const n = (v: unknown, lo: number, hi: number, d: number) => {
        const x = Math.round(Number(v));
        return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
      };
      const emails = String(body.notify_email ?? "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
      const bad = emails.find((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
      if (bad) return reply(400, { error: `"${bad}" is not an email address.` });
      const fields = {
        enabled: !!body.enabled,
        frequency: body.frequency === "daily" ? "daily" : "weekly",
        weekday: n(body.weekday, 0, 6, 0),
        hour: n(body.hour, 0, 23, 2),
        keep_count: n(body.keep_count, 1, 60, 8),
        drive_keep: n(body.drive_keep, 1, 520, 12),
        notify_email: emails.join(", ") || null,
        updated_at: new Date().toISOString(),
        updated_by_slip: who.slip,
      };
      const { error } = await db.from("backup_settings").update(fields).eq("id", 1);
      if (error) return reply(400, { error: error.message });
      await db.rpc("backup_reset_slot");
      await logEvent("backup_settings", { ...who, label: "Backup schedule", details: fields });
      await retention();
      return reply(200, { ok: true });
    }

    if (action === "drive_client") {
      const cid = String(body.client_id ?? "").trim(), csec = String(body.client_secret ?? "").trim();
      if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(cid)) return reply(400, { error: "The Client ID should end in .apps.googleusercontent.com" });
      if (csec.length < 10) return reply(400, { error: "Please paste the Client secret." });
      await db.from("backup_secrets").update({
        google_client_id: cid, google_client_secret: csec, google_refresh_token: null, google_account: null, drive_root_id: null,
      }).eq("id", 1);
      await logEvent("backup_drive_client", { ...who, label: "Google Drive client saved" });
      return reply(200, { ok: true });
    }

    if (action === "drive_connect") {
      const s = await secrets();
      if (!s.google_client_id || !s.google_client_secret) return reply(400, { error: "Save the Google Client ID and secret first." });
      const state = Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, "0")).join("");
      await db.from("backup_secrets").update({ oauth_state: state, oauth_state_until: new Date(Date.now() + 15 * 60_000).toISOString(), oauth_by: who.user }).eq("id", 1);
      const q = new URLSearchParams({
        client_id: s.google_client_id, redirect_uri: CALLBACK, response_type: "code",
        scope: "openid email https://www.googleapis.com/auth/drive.file", access_type: "offline", prompt: "consent", state,
      });
      return reply(200, { ok: true, url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` });
    }

    if (action === "drive_disconnect") {
      const s = await secrets();
      if (s.google_refresh_token) {
        await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(s.google_refresh_token)}`, { method: "POST" }).catch(() => {});
      }
      await db.from("backup_secrets").update({ google_refresh_token: null, google_account: null, drive_root_id: null }).eq("id", 1);
      await db.from("backups").update({ drive_status: "off" }).in("drive_status", ["pending", "running"]);
      await logEvent("backup_drive_disconnected", { ...who, label: s.google_account ?? "Google Drive" });
      return reply(200, { ok: true });
    }

    if (action === "drive_copy") {
      const b = await getBackup();
      if (!b || b.status !== "done" || !b.stored) return reply(400, { error: "Only a finished backup that is still kept here can be copied." });
      const s = await secrets();
      if (!s.google_refresh_token) return reply(400, { error: "Connect Google Drive first." });
      const retry = b.drive_status === "failed" && b.drive_folder_id;
      await save(id, retry ? { drive_status: "pending", drive_error: null, task_fails: 0 }
        : { drive_status: "pending", drive_error: null, drive_done: 0, drive_folders: {}, drive_folder_id: null, task_fails: 0 });
      background(work());
      return reply(200, { ok: true });
    }

    return reply(400, { error: "Unknown action" });
  } catch (e) {
    console.log("backup action failed", action, errText(e));
    return reply(500, { error: errText(e) });
  }
});
