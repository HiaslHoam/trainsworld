// The routes the game's account code talks to (app/src/game/account.ts, app/src/workers/cloud.ts), answered from the
// relay's own users (users.mjs) and games (games.mjs): sign in, change password, and each user's saved games, so a
// player finds their games in any browser. The original developer's server (noritetsu sign-in, leaderboards,
// feedback, community) is not part of this repository: what is not kept here answers as an empty or switched-off
// feature, and `GET /noritetsu/config` says which are on.
//
// Public: GET /noritetsu/config, POST /noritetsu/login (the same sign-in as the door's). Everything else needs the
// signed-in user's session (the cookie or a Bearer token), and answers a bare 404 without one.

import * as users from "./users.mjs";
import * as games from "./games.mjs";

const accountOf = (u) => ({ id: u.id, logins: ["password"], username: u.name, email: "", pendingEmail: "" });
export const sessionOf = (u, token) => ({ token, account: accountOf(u) });

const CONFIG = { googleClientId: "", dev: false, password: true, signIn: true, register: false, trainworld: true, trainworldGames: true };

/** The whole request body, up to `max` bytes; null past it. */
function raw(req, max) {
  return new Promise((ok) => {
    const parts = [];
    let n = 0;
    req.on("data", (d) => { n += d.length; if (n > max) { req.destroy(); ok(null); } else parts.push(d); });
    req.on("end", () => ok(Buffer.concat(parts)));
    req.on("error", () => ok(null));
  });
}

/** Answers `path` when it is one of the account or games routes (true), else false. `h`: the server's helpers
 * (user, json, notFound, readBody, login, makeToken). */
export async function account(req, res, path, h) {
  const m = req.method;
  if (path === "/noritetsu/config" && m === "GET") { h.json(res, 200, CONFIG); return true; }
  if (path === "/noritetsu/login" && m === "POST") { await h.login(req, res); return true; }
  // /noritetsu/ is also where the original server's data files are (files.mjs): only the account routes are ours
  const acct = /^\/noritetsu\/(refresh|password|register|signin|account|email|forgot)$/.test(path);
  if (!acct && !path.startsWith("/trainworld/")) return false;
  const user = h.user(req);
  const refuse = (msg) => h.json(res, 403, { error: msg });

  // ---- the account ----
  if (acct) {
    if (!user) { h.notFound(res); return true; }
    if (path === "/noritetsu/refresh" && m === "POST") { h.json(res, 200, sessionOf(user, h.makeToken(user))); return true; }
    if (path === "/noritetsu/password" && m === "PUT") {
      const b = await h.readBody(req);
      if (!b || !users.check(user.name, b.old)) return h.json(res, 401, { error: "the current password is not right" }), true;
      try { const u = users.setPassword(user.id, b.new); h.json(res, 200, sessionOf(u, h.makeToken(u))); } catch (e) { h.json(res, e.status ?? 400, { error: e.message }); }
      return true;
    }
    if (path === "/noritetsu/register" || path === "/noritetsu/signin") { refuse("accounts are made by the administrator"); return true; }
    if (path === "/noritetsu/account" && m === "DELETE") { refuse("ask the administrator to delete the account"); return true; }
    if (path === "/noritetsu/email" || path === "/noritetsu/forgot") { refuse("this server sends no mail; ask the administrator"); return true; }
    h.notFound(res);
    return true;
  }

  // ---- the leaderboards and the rest: not kept here ----
  if (!user) { h.notFound(res); return true; }
  if (path === "/trainworld/me" && m === "GET") { h.json(res, 200, { board: { on: false, name: "" } }); return true; }
  if (path === "/trainworld/boards" && m === "GET") { h.json(res, 200, { boards: {} }); return true; }
  if (path === "/trainworld/board" && m === "GET") { h.json(res, 200, { board: "points", count: 0, rows: [] }); return true; }
  if (path.startsWith("/trainworld/score/") && m === "PUT") { res.writeHead(204); res.end(); return true; }
  if (path === "/trainworld/optin" || path === "/trainworld/name") { refuse("there are no leaderboards on this server"); return true; }

  // ---- the games ----
  if (path === "/trainworld/games" && m === "GET") { h.json(res, 200, await games.list(user.id)); return true; }
  const g = /^\/trainworld\/games\/([^/]+)(?:\/(picture|pinned|claim|backups\/(\d)))?$/.exec(path);
  if (!g || !games.ID_RE.test(g[1])) { h.notFound(res); return true; }
  const [, id, sub, backup] = g;
  const bytes = (r) => {
    if (!r) return h.json(res, 404, { error: "no such file" });
    res.writeHead(200, {
      "content-type": sub === "picture" ? "image/png" : "application/octet-stream", "content-length": r.bytes.length,
      "x-rev": r.rev, "x-saved-at": r.savedAt, "cache-control": "no-store",
    });
    res.end(r.bytes);
  };
  if (m === "GET" && !sub) { bytes(await games.read(user.id, id, "save")); return true; }
  if (m === "GET" && sub === "picture") { bytes(await games.read(user.id, id, "picture")); return true; }
  if (m === "GET" && backup !== undefined) { bytes(await games.read(user.id, id, "backup", Number(backup))); return true; }
  if (m === "GET" && sub === "pinned") { h.json(res, 404, { error: "no pinned copy" }); return true; }
  if (m === "DELETE" && !sub) {
    const r = await games.del(user.id, id);
    res.writeHead(r.status);
    res.end();
    return true;
  }
  if (m === "POST" && sub === "claim") {
    const b = await h.readBody(req);
    if (!b) { h.json(res, 400, { error: "bad request" }); return true; }
    const r = await games.claim(user.id, id, b.device, b.baseRev);
    h.json(res, r.status, r.json);
    return true;
  }
  if (m === "PUT" && !sub) {
    const body = await raw(req, games.MAX_SAVE + games.MAX_PICTURE + 64 * 1024);
    if (!body) { h.json(res, 413, { error: "too big" }); return true; }
    let form;
    try { form = await new Response(body, { headers: { "content-type": String(req.headers["content-type"] ?? "") } }).formData(); } catch { h.json(res, 400, { error: "bad request" }); return true; }
    let meta, save = form.get("save"), picture = form.get("picture");
    try { meta = JSON.parse(String(form.get("meta"))); } catch { /* checked below */ }
    if (!meta || typeof meta !== "object" || typeof save?.arrayBuffer !== "function") { h.json(res, 400, { error: "bad request" }); return true; }
    save = Buffer.from(await save.arrayBuffer());
    picture = typeof picture?.arrayBuffer === "function" ? Buffer.from(await picture.arrayBuffer()) : null;
    if (save.length > games.MAX_SAVE) { h.json(res, 413, { error: "too big" }); return true; }
    if (picture && picture.length > games.MAX_PICTURE) picture = null;
    const r = await games.put(user.id, id, meta, save, picture);
    h.json(res, r.status, r.json);
    return true;
  }
  h.notFound(res);
  return true;
}
