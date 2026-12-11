// The relay's users: a name and a password each, added and removed by an administrator on the admin page
// (admin.mjs). Kept in <TW_DATA_DIR>/users.json (written whole, then renamed over the old file). Passwords are
// stored as scrypt hashes, never as text. A user's id never changes and names its saved games' folder.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const env = process.env;
const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
export const DATA_DIR = path.resolve(env.TW_DATA_DIR ?? path.join(here, "data"));
const FILE = path.join(DATA_DIR, "users.json");

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;
export const MIN_PASSWORD = 8;

/** id -> {id, name, hash, salt, admin, created, tv} (tv: bumped when the password changes, which ends old sessions) */
let users = new Map();

function load() {
  try {
    const o = JSON.parse(fs.readFileSync(FILE, "utf8"));
    users = new Map((o.users ?? []).map((u) => [u.id, u]));
  } catch { users = new Map(); }
}
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({ users: [...users.values()] }, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}
load();

const hashOf = (password, salt) => crypto.scryptSync(password, salt, 64).toString("base64");

/** The record without its secrets, as the admin page and the account panel see it. */
export const view = (u) => ({ id: u.id, name: u.name, admin: !!u.admin, created: u.created });
export const list = () => [...users.values()].sort((a, b) => a.name.localeCompare(b.name)).map(view);
export const byId = (id) => users.get(id) ?? null;
export const byName = (name) => [...users.values()].find((u) => u.name.toLowerCase() === String(name).toLowerCase()) ?? null;
export const adminCount = () => [...users.values()].filter((u) => u.admin).length;
export const count = () => users.size;

/** A problem with a name or a password as a sentence, or "" when both are fine. */
export function problem(name, password) {
  if (name !== undefined && !NAME_RE.test(String(name))) return "The name needs 2 to 32 letters, digits, dots, dashes or underscores.";
  if (password !== undefined && (typeof password !== "string" || password.length < MIN_PASSWORD)) return `The password needs at least ${MIN_PASSWORD} characters.`;
  return "";
}

export function add(name, password, admin = false) {
  const bad = problem(name, password);
  if (bad) throw Object.assign(new Error(bad), { status: 400 });
  if (byName(name)) throw Object.assign(new Error("That name is taken."), { status: 409 });
  const salt = crypto.randomBytes(16).toString("base64");
  const u = { id: crypto.randomBytes(9).toString("hex"), name, salt, hash: hashOf(password, salt), admin: !!admin, created: Date.now(), tv: 1 };
  users.set(u.id, u);
  save();
  return u;
}

export function setPassword(id, password) {
  const u = users.get(id);
  if (!u) throw Object.assign(new Error("No such user."), { status: 404 });
  const bad = problem(undefined, password);
  if (bad) throw Object.assign(new Error(bad), { status: 400 });
  u.salt = crypto.randomBytes(16).toString("base64");
  u.hash = hashOf(password, u.salt);
  u.tv++;
  save();
  return u;
}

export function setAdmin(id, admin) {
  const u = users.get(id);
  if (!u) throw Object.assign(new Error("No such user."), { status: 404 });
  if (!admin && u.admin && adminCount() <= 1) throw Object.assign(new Error("There must be one administrator."), { status: 409 });
  u.admin = !!admin;
  save();
  return u;
}

export function remove(id) {
  const u = users.get(id);
  if (!u) throw Object.assign(new Error("No such user."), { status: 404 });
  if (u.admin && adminCount() <= 1) throw Object.assign(new Error("There must be one administrator."), { status: 409 });
  users.delete(id);
  save();
  return u;
}

/** The user for a name and password, or null. A wrong name costs the same time as a wrong password. */
export function check(name, password) {
  const u = byName(name);
  const salt = u?.salt ?? "x";
  const got = Buffer.from(hashOf(String(password ?? ""), salt)), want = Buffer.from(u?.hash ?? hashOf("", salt));
  return u && got.length === want.length && crypto.timingSafeEqual(got, want) ? u : null;
}

/** The first administrator, made from TW_ADMIN_NAME and TW_ADMIN_PASSWORD (a random password, logged once, without
 * the latter) when there is none yet. */
export function ensureAdmin() {
  if (adminCount() > 0) return;
  const name = env.TW_ADMIN_NAME || "admin";
  let password = env.TW_ADMIN_PASSWORD, made = false;
  if (!password) { password = crypto.randomBytes(12).toString("base64url"); made = true; }
  const old = byName(name);
  if (old) { setPassword(old.id, password); setAdmin(old.id, true); } else add(name, password, true);
  console.log(`first administrator "${name}" made${made ? ` with the password ${password} (change it on the admin page)` : ""}`);
}
