// Each user's saved games, kept on the relay's disk so a player finds them in any browser. The client side is
// app/src/workers/cloud.ts, which is the description of what this answers (the original developer's server is not
// part of this repository); app/src/game/accountGames.ts shows the lists.
//
//   <TW_DATA_DIR>/games/<user id>/<game id>/meta.json     the game as listed (below)
//                                          /current.save  the newest save, as the game writes a file
//                                          /picture.png   the card's picture
//                                          /backup-<rev>.save  up to three older revs
//                    /<user id>/tombstones.json          games deleted here, so no other browser brings one back
//
// A game has a rev (counted up with each stored save) and a writer: the device that last claimed or saved it. A
// device that is not the writer hears 409 "elsewhere" unless it forces; a device whose base rev is not the stored
// one hears 409 "moved" with the stored rev. A game over the quota is refused with 507.

import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./users.mjs";

const env = process.env;
const ROOT = path.join(DATA_DIR, "games");
export const QUOTA = Number(env.TW_QUOTA_MB ?? 300) * 1024 * 1024;
export const MAX_GAMES = Number(env.TW_MAX_GAMES ?? 40);
export const MAX_SAVE = 5 << 20, MAX_PICTURE = 512 << 10;
const BACKUPS = 3, BACKUP_GAP_S = 30 * 60;

export const ID_RE = /^[a-z0-9]{6,40}$/;
const now = () => Math.floor(Date.now() / 1000);
const fail = (status, json) => ({ status, json });

/** Writes for one user happen one after another. */
const queues = new Map();
function exclusive(uid, fn) {
  const last = queues.get(uid) ?? Promise.resolve();
  const next = last.then(fn, fn);
  queues.set(uid, next.catch(() => {}));
  return next;
}

const dirOf = (uid, id) => path.join(ROOT, uid, id);
const readJson = (file, fallback) => fs.readFile(file, "utf8").then(JSON.parse).catch(() => fallback);
async function writeFileAtomic(file, data) {
  await fs.writeFile(file + ".tmp", data);
  await fs.rename(file + ".tmp", file);
}
const tombstonesOf = (uid) => readJson(path.join(ROOT, uid, "tombstones.json"), []);

async function all(uid) {
  const out = [];
  for (const id of await fs.readdir(path.join(ROOT, uid)).catch(() => [])) {
    if (!ID_RE.test(id)) continue;
    const m = await readJson(path.join(dirOf(uid, id), "meta.json"), null);
    if (m) out.push(m);
  }
  return out;
}
const sizeOf = (g) => g.saveBytes + (g.backups ?? []).reduce((a, b) => a + b.bytes, 0);

export async function list(uid) {
  const games = await all(uid), tombstones = await tombstonesOf(uid);
  return { games, tombstones, used: games.reduce((a, g) => a + sizeOf(g), 0), limit: QUOTA, maxGames: MAX_GAMES };
}

export async function read(uid, id, what, i = 0) {
  const g = await readJson(path.join(dirOf(uid, id), "meta.json"), null);
  if (!g) return null;
  let file, rev = g.rev, savedAt = g.savedAt;
  if (what === "save") file = "current.save";
  else if (what === "picture") { if (!g.pictureRev) return null; file = "picture.png"; }
  else {
    const b = (g.backups ?? [])[i];
    if (!b) return null;
    file = `backup-${b.rev}.save`; rev = b.rev; savedAt = b.savedAt;
  }
  const bytes = await fs.readFile(path.join(dirOf(uid, id), file)).catch(() => null);
  return bytes ? { bytes, rev, savedAt } : null;
}

/** `meta` as the client sends it (name, facts, baseRev, device, force, level), `save` and `picture` as Buffers. */
export function put(uid, id, meta, save, picture) {
  return exclusive(uid, async () => {
    if ((await tombstonesOf(uid)).some((t) => t.id === id)) return fail(410, { error: "deleted", code: "deleted" });
    const dir = dirOf(uid, id);
    const old = await readJson(path.join(dir, "meta.json"), null);
    const device = String(meta.device ?? "").slice(0, 80), level = Number(meta.level) || 0, force = meta.force === true;
    if (old) {
      if ((old.level ?? 0) > level) return fail(409, { error: "This game was saved by a newer version of the game.", code: "newer" });
      if (!force) {
        if (old.writer && old.writer !== device) return fail(409, { error: "This game is open on another device.", code: "elsewhere" });
        if (Number(meta.baseRev) !== old.rev) return fail(409, { error: "The stored copy moved on.", code: "moved", rev: old.rev });
      }
    } else if ((await all(uid)).length >= MAX_GAMES) return fail(507, { error: "Your account is full." });
    const games = await all(uid);
    const used = games.filter((g) => g.id !== id).reduce((a, g) => a + sizeOf(g), 0) + save.length + (old ? sizeOf(old) : 0);
    if (used > QUOTA) return fail(507, { error: "Your account is full." });

    await fs.mkdir(dir, { recursive: true });
    const t = now(), backups = [...(old?.backups ?? [])];
    if (old) {
      // the copy written over is kept when it is the first, was forced over, or is old enough
      if (force || !backups.length || t - backups[0].savedAt >= BACKUP_GAP_S) {
        await fs.rename(path.join(dir, "current.save"), path.join(dir, `backup-${old.rev}.save`)).catch(() => {});
        backups.unshift({ rev: old.rev, savedAt: old.savedAt, bytes: old.saveBytes, writer: old.writer });
      }
      for (const b of backups.splice(BACKUPS)) await fs.rm(path.join(dir, `backup-${b.rev}.save`), { force: true });
    }
    await writeFileAtomic(path.join(dir, "current.save"), save);
    let pictureRev = old?.pictureRev;
    if (picture) { await writeFileAtomic(path.join(dir, "picture.png"), picture); pictureRev = (old?.rev ?? 0) + 1; }
    const g = {
      id, name: String(meta.name ?? "Saved game").slice(0, 200), rev: (old?.rev ?? 0) + 1, writer: device, writerAt: t, savedAt: t,
      facts: meta.facts && typeof meta.facts === "object" ? meta.facts : {}, saveBytes: save.length, ...(pictureRev ? { pictureRev } : {}),
      level, backups,
    };
    await writeFileAtomic(path.join(dir, "meta.json"), JSON.stringify(g));
    return { status: 200, json: { rev: g.rev, savedAt: g.savedAt } };
  });
}

/** The device opening a game: its writer from now on, as long as its copy is the stored rev. */
export function claim(uid, id, device, baseRev) {
  return exclusive(uid, async () => {
    if ((await tombstonesOf(uid)).some((t) => t.id === id)) return fail(410, { error: "deleted", code: "deleted" });
    const file = path.join(dirOf(uid, id), "meta.json"), g = await readJson(file, null);
    if (!g) return fail(404, { error: "no such game" });
    if (Number(baseRev) !== g.rev) return fail(409, { error: "The stored copy moved on.", code: "moved", rev: g.rev });
    g.writer = String(device ?? "").slice(0, 80);
    g.writerAt = now();
    await writeFileAtomic(file, JSON.stringify(g));
    return { status: 200, json: { rev: g.rev } };
  });
}

export function del(uid, id) {
  return exclusive(uid, async () => {
    const dir = dirOf(uid, id), had = await readJson(path.join(dir, "meta.json"), null);
    await fs.rm(dir, { recursive: true, force: true });
    const file = path.join(ROOT, uid, "tombstones.json"), ts = await tombstonesOf(uid);
    if (had && !ts.some((t) => t.id === id)) {
      ts.push({ id, at: now() });
      await fs.mkdir(path.join(ROOT, uid), { recursive: true });
      await writeFileAtomic(file, JSON.stringify(ts.slice(-500)));
    }
    return { status: had ? 204 : 404 };
  });
}

/** A removed user's games all go. */
export const removeAll = (uid) => exclusive(uid, () => fs.rm(path.join(ROOT, uid), { recursive: true, force: true }));

/** Games and bytes per user, for the admin page. */
export async function usage(uid) {
  const games = await all(uid);
  return { games: games.length, bytes: games.reduce((a, g) => a + sizeOf(g), 0) };
}
