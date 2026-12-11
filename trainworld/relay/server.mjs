// A private co-op relay and lobby for trainsworld.
//
// - Nothing is visible without a session cookie: every unknown or unauthorised request answers a bare 404.
// - Friends log in with the name and password an administrator gave them (users.mjs); the admin page (admin.mjs) adds
//   and removes users. The same sign-in is the game's account, which keeps each user's saved games (accounts.mjs,
//   games.mjs), so they play from any browser.
// - A game is a room. Its host (a browser tab) creates it over HTTP, then every member joins the room's WebSocket;
//   the relay forwards each frame to every other member and stores nothing.
// - The proxy in front (nginx/Caddy) sends /api and /ws here, and asks /api/auth before serving any game file.
//
// Settings (environment): PORT (8787), BIND (127.0.0.1), TW_SECRET (signs the cookie; random per start
// if unset), TW_LOGIN_PATH (/login: make it a secret), TW_ADMIN_PATH (the admin page, the login path + /admin),
// TW_ADMIN_NAME and TW_ADMIN_PASSWORD (the first administrator, made when there is none), TW_DATA_DIR (users and
// saved games, ./data), TW_QUOTA_MB and TW_MAX_GAMES (per user, 300 and 40), TW_SECURE=1 (cookie only over https), TW_TRUST_PROXY=1 (take
// the client address from X-Forwarded-For), TW_ORIGINS (extra browser origins allowed to call the API, for a dev
// page on another port), TW_GRACE_S (how long a room outlives its host's connection, 90). With TW_STATIC_DIR the
// relay serves the built game and the cached game data too (files.mjs), so a router-only proxy needs one service.

import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { serveGame } from "./files.mjs";
import * as users from "./users.mjs";
import { account, sessionOf } from "./accounts.mjs";
import { admin, ADMIN_PAGE } from "./admin.mjs";

const env = process.env;
const PORT = Number(env.PORT ?? 8787), BIND = env.BIND ?? "127.0.0.1";
const LOGIN_PATH = env.TW_LOGIN_PATH ?? "/login";
const ADMIN_PATH = env.TW_ADMIN_PATH ?? LOGIN_PATH.replace(/\/+$/, "") + "/admin";
const SECRET = env.TW_SECRET || crypto.randomBytes(32).toString("hex");
const SECURE = env.TW_SECURE === "1", TRUST_PROXY = env.TW_TRUST_PROXY === "1";
const ORIGINS = (env.TW_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const GRACE_MS = Number(env.TW_GRACE_S ?? 90) * 1000;
const COOKIE = "tw_session", COOKIE_S = 30 * 24 * 3600;
const MAX_FRAME = 64 * 1024 * 1024;

users.ensureAdmin();

// ---- sessions: a signed token (the cookie's value, or a Bearer header's), user + expiry + password version ----

const b64 = (s) => Buffer.from(s).toString("base64url");
const mac = (s) => crypto.createHmac("sha256", SECRET).update(s).digest("base64url");
const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
function makeToken(u) {
  const p = b64(JSON.stringify({ u: u.id, v: u.tv, x: Date.now() + COOKIE_S * 1000 }));
  return p + "." + mac(p);
}
/** The user a token names while it is valid and its password is the one it was made with; else null. */
function readToken(tok) {
  if (!tok) return null;
  const [p, m] = tok.split(".");
  if (!p || !m || !same(m, mac(p))) return null;
  try {
    const o = JSON.parse(Buffer.from(p, "base64url").toString()), u = users.byId(o.u);
    return o.x > Date.now() && u && u.tv === o.v ? u : null;
  } catch {
    return null;
  }
}
/** The signed-in user of a request: its Bearer token, else its session cookie. */
function who(req) {
  const a = String(req.headers.authorization ?? "");
  if (a.startsWith("Bearer ")) return readToken(a.slice(7));
  const c = req.headers.cookie ?? "";
  for (const part of c.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return readToken(v.join("="));
  }
  return null;
}
const cookieOf = (token) => `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${COOKIE_S}${SECURE ? "; Secure" : ""}`;
const ipOf = (req) => (TRUST_PROXY && String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim()) || req.socket.remoteAddress || "?";

// ---- failed logins: five misses block an address for ten minutes ----

const misses = new Map();
function blocked(ip) {
  const m = misses.get(ip);
  return !!m && m.until > Date.now();
}
function miss(ip) {
  const m = misses.get(ip) ?? { n: 0, until: 0 };
  m.n++;
  if (m.n >= 5) { m.until = Date.now() + 10 * 60 * 1000; m.n = 0; }
  misses.set(ip, m);
}

// ---- rooms ----

/** id -> {id, title, city, host, hostWs, guests, created, timer} */
const rooms = new Map();
function closeRoom(r, why) {
  clearTimeout(r.timer);
  rooms.delete(r.id);
  for (const ws of [r.hostWs, ...r.guests]) {
    try { ws?.close(4000, why); } catch { /* gone */ }
  }
}
const listing = () => [...rooms.values()].map((r) => ({
  id: r.id, title: r.title, city: r.city, host: r.host, players: 1 + r.guests.size, online: !!r.hostWs, created: r.created,
}));

// ---- http ----

function readBody(req, max = 16384) {
  return new Promise((ok) => {
    let s = "";
    req.on("data", (d) => { s += d; if (s.length > max) { req.destroy(); ok(null); } });
    req.on("end", () => {
      try { ok(JSON.parse(s || "{}")); } catch { ok(null); }
    });
  });
}
const notFound = (res) => { res.writeHead(404, { "content-length": 0 }); res.end(); };
function json(res, code, o, extra = {}) {
  const b = JSON.stringify(o);
  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(b), "cache-control": "no-store", ...extra });
  res.end(b);
}
function cors(req, res) {
  const o = req.headers.origin;
  if (o && ORIGINS.includes(o)) {
    res.setHeader("access-control-allow-origin", o);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-headers", "content-type,authorization");
    res.setHeader("access-control-allow-methods", "GET,POST,PUT,DELETE,OPTIONS");
    res.setHeader("access-control-expose-headers", "x-rev,x-saved-at");
    res.setHeader("vary", "origin");
  }
}

const LOGIN_PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Sign in</title>
<style>body{font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f3ee;color:#222}
form{display:grid;gap:10px;width:min(320px,86vw)}input,button{font:inherit;padding:10px;border:1px solid #bbb;border-radius:6px}
button{background:#222;color:#fff;cursor:pointer}p{margin:0;min-height:1.2em;color:#a22}</style>
<form id=f><input id=n placeholder=Name autocomplete=username autofocus><input id=c type=password placeholder=Password autocomplete=current-password><button>Enter</button><p id=m></p></form>
<script>f.onsubmit=async e=>{e.preventDefault();m.textContent='';const r=await fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:n.value,password:c.value})});
if(r.ok){const j=await r.json();try{localStorage.setItem('noritetsu.auth.v1',JSON.stringify({token:j.token,account:j.account}))}catch(e){}location.href='/'}else m.textContent=r.status===429?'Try again later.':'Not valid.'}</script>`;

/** A sign-in by name and password (the door's and the game's account panel's): the session, and its cookie. */
async function login(req, res) {
  const ip = ipOf(req);
  if (blocked(ip)) return json(res, 429, { error: "try again later" });
  const b = await readBody(req);
  const u = b && typeof b.password === "string" ? users.check(b.name ?? b.username, b.password) : null;
  if (!u) { miss(ip); return json(res, 401, { error: "the name or the password is not right" }); }
  const token = makeToken(u);
  json(res, 200, { ...sessionOf(u, token), name: u.name }, { "set-cookie": cookieOf(token) });
}
const helpers = { user: who, json, notFound, readBody, login, makeToken };

const server = http.createServer(async (req, res) => {
  cors(req, res);
  const url = new URL(req.url ?? "/", "http://x"), path = url.pathname;
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (req.method === "GET" && path === LOGIN_PATH) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(LOGIN_PAGE);
  }
  if (req.method === "GET" && path === ADMIN_PATH) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(ADMIN_PAGE);
  }
  if (req.method === "POST" && path === "/api/login") return login(req, res);
  if (path === "/api/logout" && req.method === "POST") {
    return json(res, 200, {}, { "set-cookie": `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${SECURE ? "; Secure" : ""}` });
  }
  if (await account(req, res, path, helpers)) return;
  if (await admin(req, res, path, helpers)) return;
  const me = who(req)?.name ?? null;
  // the proxy's auth_request: 204 for a friend, 401 for anyone else (the proxy turns that into its own 404)
  if (path === "/api/auth") { res.writeHead(me ? 204 : 401); return res.end(); }
  if (!me) return path === "/api/me" ? json(res, 401, { error: "login" }) : notFound(res);
  if (path === "/api/me" && req.method === "GET") return json(res, 200, { name: me });
  if (path === "/api/games" && req.method === "GET") return json(res, 200, { games: listing() });
  if (path === "/api/games" && req.method === "POST") {
    const b = await readBody(req);
    if (!b) return json(res, 400, { error: "bad" });
    for (const r of [...rooms.values()]) if (r.host === me) closeRoom(r, "host started another game");
    const id = crypto.randomBytes(6).toString("hex");
    const r = {
      id, title: String(b.title ?? "").slice(0, 60) || me + "'s game", city: String(b.city ?? "").slice(0, 60),
      host: me, hostWs: null, guests: new Set(), created: Date.now(), timer: null,
    };
    // nobody has connected yet: a room whose host never arrives goes away too
    r.timer = setTimeout(() => closeRoom(r, "host never connected"), GRACE_MS);
    rooms.set(id, r);
    return json(res, 200, { id });
  }
  const del = path.match(/^\/api\/games\/([0-9a-f]+)$/);
  if (del && req.method === "DELETE") {
    const r = rooms.get(del[1]);
    if (!r || r.host !== me) return notFound(res);
    closeRoom(r, "closed by host");
    return json(res, 200, {});
  }
  // the game itself and its data (files.mjs), for friends only
  if (await serveGame(req, res, path)) return;
  notFound(res);
});

// ---- websocket: /ws?room=ID&role=host|guest ----

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
server.on("upgrade", (req, socket, head) => {
  const deny = (code) => {
    socket.write(`HTTP/1.1 ${code}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    socket.destroy();
  };
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname !== "/ws") return deny("404 Not Found");
  // a page of some other site may not open this socket with a friend's cookie
  const o = req.headers.origin;
  if (o) {
    let h = "";
    try { h = new URL(o).host; } catch { /* bad */ }
    if (h !== req.headers.host && !ORIGINS.includes(o)) return deny("403 Forbidden");
  }
  const me = who(req)?.name ?? null;
  const r = rooms.get(url.searchParams.get("room") ?? "");
  const role = url.searchParams.get("role");
  if (!me || !r || (role !== "host" && role !== "guest") || (role === "host" && r.host !== me)) return deny("404 Not Found");
  wss.handleUpgrade(req, socket, head, (ws) => join(ws, r, role));
});

function join(ws, r, role) {
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });
  if (role === "host") {
    try { r.hostWs?.close(4001, "host connected again"); } catch { /* gone */ }
    r.hostWs = ws;
    clearTimeout(r.timer);
  } else {
    r.guests.add(ws);
  }
  ws.on("message", (data, isBinary) => {
    for (const other of [r.hostWs, ...r.guests]) {
      if (other && other !== ws && other.readyState === 1) other.send(data, { binary: isBinary });
    }
  });
  ws.on("close", () => {
    if (role === "guest") { r.guests.delete(ws); return; }
    if (r.hostWs !== ws) return; // replaced by a newer connection of the same host
    r.hostWs = null;
    // a host's page reloads for a sync: keep the room a while
    r.timer = setTimeout(() => closeRoom(r, "host gone"), GRACE_MS);
  });
  ws.on("error", () => { /* the close handler runs next */ });
}

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000).unref();

server.listen(PORT, BIND, () => console.log(`trainsworld relay on http://${BIND}:${PORT} (${users.count()} users; the sign-in and admin paths are not logged)`));
