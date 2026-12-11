// Starts the relay on a spare port and checks login, hiding, rooms and relaying. Run: npm test
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// a stand-in for the original server's data, and a built game to serve
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tw-relay-test-"));
fs.mkdirSync(path.join(tmp, "dist", "assets"), { recursive: true });
fs.writeFileSync(path.join(tmp, "dist", "index.html"), "<!doctype html><html><head><title>game</title></head><body>game</body></html>");
fs.writeFileSync(path.join(tmp, "dist", "assets", "a.js"), "console.log(1)");
let originHits = 0;
const origin = http.createServer((req, res) => {
  originHits++;
  const body = Buffer.from("0123456789abcdef");
  if (req.url !== "/trainworld/v1/nyc.json") { res.writeHead(404); return res.end(); }
  const m = /bytes=([0-9]+)-([0-9]+)/.exec(req.headers.range ?? "");
  if (m) { res.writeHead(206, { "content-range": `bytes ${m[1]}-${m[2]}/16`, "content-type": "application/json" }); return res.end(body.subarray(+m[1], +m[2] + 1)); }
  res.writeHead(200, { "content-type": "application/json" }); res.end(body);
}).listen(18788, "127.0.0.1");
const PORT = 18787, BASE = `http://127.0.0.1:${PORT}`;
const proc = spawn(process.execPath, ["server.mjs"], {
  cwd: new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
  env: { ...process.env, PORT: String(PORT), TW_ADMIN_NAME: "root", TW_ADMIN_PASSWORD: "rootpassword", TW_DATA_DIR: path.join(tmp, "data"), TW_QUOTA_MB: "1", TW_MAX_GAMES: "3",
    TW_SECRET: "test", TW_LOGIN_PATH: "/secret-door", TW_GRACE_S: "1",
    TW_STATIC_DIR: path.join(tmp, "dist"), TW_DATA_ORIGIN: "http://127.0.0.1:18788", TW_DATA_VERSION: "v1", TW_DATA_CACHE: path.join(tmp, "cache") },
  stdio: "inherit",
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log("ok   ", name); } catch (e) { failed++; console.log("FAIL ", name, "\n     ", e.message); }
}
const api = (path, { cookie, method = "GET", body } = {}) =>
  fetch(BASE + path, { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
async function login(name, password) {
  const r = await api("/api/login", { method: "POST", body: { name, password } });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  const j = r.ok ? await r.json() : null;
  return { r, cookie, token: j?.token, account: j?.account };
}
const bearer = (token) => ({ authorization: "Bearer " + token });
const call = (path, token, { method = "GET", body, headers = {} } = {}) =>
  fetch(BASE + path, { method, headers: { ...bearer(token), ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}), ...headers }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
/** a game upload as the client sends it (workers/cloud.ts) */
function upload(id, token, meta, bytes, picture) {
  const fd = new FormData();
  fd.append("meta", JSON.stringify({ name: "Test game", facts: { at: 1, day: 2 }, baseRev: 0, device: "dev1", force: false, level: 1, ...meta }));
  fd.append("save", new Blob([bytes]), "game.save");
  if (picture) fd.append("picture", new Blob([picture], { type: "image/png" }), "game.png");
  return call(`/trainworld/games/${id}`, token, { method: "PUT", body: fd });
}
const open = (path, cookie, headers = {}) => new Promise((ok, no) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`, { headers: { cookie, ...headers } });
  ws.on("open", () => ok(ws));
  ws.on("error", no);
  ws.on("unexpected-response", (_q, res) => no(new Error("http " + res.statusCode)));
});
const next = (ws) => new Promise((ok) => ws.once("message", (d, bin) => ok({ d, bin })));

for (let i = 0; i < 50; i++) { try { await api("/nothing"); break; } catch { await sleep(100); } }

try {
  let alice, bob;
  await check("everything is a bare 404 without a session", async () => {
    for (const p of ["/", "/api/games", "/index.html", "/ws", "/api/logout-nope"]) assert.equal((await api(p)).status, 404, p);
    assert.equal((await api("/api/auth")).status, 401);
  });
  await check("the login page is only at the secret path", async () => {
    assert.equal((await api("/login")).status, 404);
    assert.equal((await api("/secret-door")).status, 200);
  });
  let root;
  await check("the first administrator signs in and adds the friends", async () => {
    root = await login("root", "rootpassword");
    assert.equal(root.r.status, 200);
    assert.equal((await login("root", "wrong")).r.status, 401);
    for (const [name, password] of [["alice", "alicepass1"], ["bob", "bobpass123"]]) {
      const r = await api("/api/admin/users", { cookie: root.cookie, method: "POST", body: { name, password } });
      assert.equal(r.status, 200, name);
    }
    assert.equal((await api("/api/admin/users", { cookie: root.cookie, method: "POST", body: { name: "Alice", password: "another-pass" } })).status, 409);
    assert.equal((await api("/api/admin/users", { cookie: root.cookie, method: "POST", body: { name: "carol", password: "short" } })).status, 400);
    assert.equal((await api("/api/admin/users", { cookie: root.cookie, method: "POST", body: { name: "bad name!", password: "longenough1" } })).status, 400);
  });
  await check("a wrong password is refused, a right one names the friend", async () => {
    assert.equal((await login("alice", "nope")).r.status, 401);
    alice = await login("alice", "alicepass1"); bob = await login("BOB", "bobpass123");
    assert.equal(alice.r.status, 200);
    assert.equal((await (await api("/api/me", { cookie: alice.cookie })).json()).name, "alice");
    assert.equal((await api("/api/auth", { cookie: bob.cookie })).status, 204);
  });
  await check("the admin page and calls are for administrators only", async () => {
    assert.equal((await api("/secret-door/admin")).status, 200);
    assert.equal((await api("/api/admin/users")).status, 404);
    assert.equal((await api("/api/admin/users", { cookie: alice.cookie })).status, 404);
    const list = (await (await api("/api/admin/users", { cookie: root.cookie })).json()).users;
    assert.deepEqual(list.map((u) => u.name), ["alice", "bob", "root"]);
    assert.ok(!JSON.stringify(list).includes("hash"));
  });
  await check("a forged cookie is refused", async () => {
    assert.equal((await api("/api/auth", { cookie: alice.cookie.slice(0, -2) + "xx" })).status, 401);
  });
  let room;
  await check("a game is listed once created", async () => {
    const r = await api("/api/games", { cookie: alice.cookie, method: "POST", body: { title: "Test run", city: "Sendai" } });
    room = (await r.json()).id;
    const list = (await (await api("/api/games", { cookie: bob.cookie })).json()).games;
    assert.equal(list.length, 1); assert.equal(list[0].host, "alice"); assert.equal(list[0].players, 1);
  });
  await check("a guest cannot connect as host, an outsider cannot connect at all", async () => {
    await assert.rejects(open(`/ws?room=${room}&role=host`, bob.cookie));
    await assert.rejects(open(`/ws?room=${room}&role=guest`, ""));
    await assert.rejects(open(`/ws?room=${room}&role=guest`, bob.cookie, { origin: "http://evil.example" }));
  });
  await check("frames reach the others only, text and binary", async () => {
    const host = await open(`/ws?room=${room}&role=host`, alice.cookie);
    const g1 = await open(`/ws?room=${room}&role=guest`, bob.cookie);
    const g2 = await open(`/ws?room=${room}&role=guest`, bob.cookie);
    const a = next(g1), b = next(g2);
    host.send(JSON.stringify({ k: "hello" }));
    assert.equal((await a).d.toString(), '{"k":"hello"}');
    assert.equal((await b).bin, false);
    const bytes = Buffer.from(Array.from({ length: 3_000_000 }, (_, i) => i % 251));
    const got = next(host);
    g1.send(bytes);
    const r = await got;
    assert.equal(r.bin, true); assert.ok(Buffer.compare(Buffer.from(r.d), bytes) === 0);
    assert.equal((await (await api("/api/games", { cookie: bob.cookie })).json()).games[0].players, 3);
    host.close(); g1.close(); g2.close();
  });
  await check("a room goes when its host stays away", async () => {
    await sleep(1600);
    assert.equal((await (await api("/api/games", { cookie: bob.cookie })).json()).games.length, 0);
  });
  await check("the game is served to friends only, with the relay meta added", async () => {
    assert.equal((await api("/")).status, 404);
    assert.equal((await api("/assets/a.js")).status, 404);
    const home = await api("/", { cookie: alice.cookie });
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.ok(html.includes('<meta name="tw-relay" content="">') && html.includes("<title>game"));
    const js = await api("/assets/a.js", { cookie: alice.cookie });
    assert.equal(js.status, 200); assert.match(js.headers.get("content-type"), /javascript/);
    assert.equal((await (await api("/some/page", { cookie: alice.cookie })).text()), html);
    assert.equal((await api("/missing.png", { cookie: alice.cookie })).status, 404);
    assert.equal((await api("/..%2f..%2fserver.mjs", { cookie: alice.cookie })).status, 404);
    assert.equal((await api("/api/unknown", { cookie: alice.cookie })).status, 404);
  });
  await check("game data is fetched once, ranges too, friends only", async () => {
    assert.equal((await api("/packs/nyc.json")).status, 404);
    const a = await api("/packs/nyc.json", { cookie: bob.cookie });
    assert.equal(await a.text(), "0123456789abcdef");
    await api("/packs/nyc.json", { cookie: bob.cookie });
    assert.equal(originHits, 1);
    const r = await fetch(BASE + "/packs/nyc.json", { headers: { cookie: bob.cookie, range: "bytes=2-5" } });
    assert.equal(r.status, 206); assert.equal(await r.text(), "2345");
    const r2 = await fetch(BASE + "/packs/nyc.json", { headers: { cookie: bob.cookie, range: "bytes=2-5" } });
    assert.equal(await r2.text(), "2345"); assert.equal(originHits, 2);
    assert.equal((await api("/packs/none.json", { cookie: bob.cookie })).status, 404);
  });
  await check("the account routes: config, sign in by name, refresh, no registration", async () => {
    const hits = originHits;
    const cfg = await (await fetch(BASE + "/noritetsu/config")).json();
    assert.equal(cfg.signIn, true); assert.equal(cfg.trainworld, true); assert.equal(cfg.trainworldGames, true); assert.equal(cfg.register, false);
    const r = await fetch(BASE + "/noritetsu/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "alice", password: "alicepass1" }) });
    const j = await r.json();
    assert.equal(r.status, 200); assert.equal(j.account.username, "alice"); assert.deepEqual(j.account.logins, ["password"]);
    const again = await (await call("/noritetsu/refresh", j.token, { method: "POST" })).json();
    assert.equal(again.account.id, j.account.id);
    assert.equal((await call("/noritetsu/refresh", "garbage", { method: "POST" })).status, 404);
    assert.equal((await call("/noritetsu/register", j.token, { method: "POST", body: { username: "x", password: "yyyyyyyy" } })).status, 403);
    assert.equal(originHits, hits); // none of these went to the data server
  });
  const G1 = "abcdefgh", G2 = "game2222", G3 = "game3333", G4 = "game4444";
  await check("a game goes up, is listed, and comes back as it was", async () => {
    assert.equal((await (await call("/trainworld/games", alice.token)).json()).games.length, 0);
    const a = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 200));
    const r = await upload(G1, alice.token, { name: "My game" }, a, Buffer.from("PNGDATA"));
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(await r.json()).sort(), ["rev", "savedAt"]);
    const list = await (await call("/trainworld/games", alice.token)).json();
    assert.equal(list.games.length, 1);
    assert.equal(list.games[0].name, "My game"); assert.equal(list.games[0].rev, 1); assert.equal(list.games[0].writer, "dev1");
    assert.equal(list.games[0].saveBytes, 5000); assert.ok(list.games[0].pictureRev); assert.equal(list.games[0].facts.day, 2);
    assert.ok(list.limit > 0 && list.maxGames === 3 && list.used >= 5000);
    const back = await call(`/trainworld/games/${G1}`, alice.token);
    assert.equal(back.headers.get("x-rev"), "1"); assert.ok(Number(back.headers.get("x-saved-at")) > 0);
    assert.ok(Buffer.compare(Buffer.from(await back.arrayBuffer()), a) === 0);
    assert.equal(await (await call(`/trainworld/games/${G1}/picture`, alice.token)).text(), "PNGDATA");
  });
  await check("games are private to their user", async () => {
    assert.equal((await (await call("/trainworld/games", bob.token)).json()).games.length, 0);
    assert.equal((await call(`/trainworld/games/${G1}`, bob.token)).status, 404);
    assert.equal((await call(`/trainworld/games/${G1}`, "")).status, 404);
  });
  await check("a second device is told elsewhere until it claims; a stale base is moved", async () => {
    const b = Buffer.from("second save");
    let r = await upload(G1, alice.token, { baseRev: 1, device: "dev2" }, b);
    assert.equal(r.status, 409); assert.equal((await r.json()).code, "elsewhere");
    r = await call(`/trainworld/games/${G1}/claim`, alice.token, { method: "POST", body: { device: "dev2", baseRev: 0 } });
    assert.equal(r.status, 409);
    r = await call(`/trainworld/games/${G1}/claim`, alice.token, { method: "POST", body: { device: "dev2", baseRev: 1 } });
    assert.equal(r.status, 200);
    r = await upload(G1, alice.token, { baseRev: 0, device: "dev2" }, b);
    const j = await r.json();
    assert.equal(r.status, 409); assert.equal(j.code, "moved"); assert.equal(j.rev, 1);
    r = await upload(G1, alice.token, { baseRev: 1, device: "dev2" }, b);
    assert.equal(r.status, 200); assert.equal((await r.json()).rev, 2);
    r = await upload(G1, alice.token, { baseRev: 2, device: "dev1" }, Buffer.from("third"));
    assert.equal(r.status, 409); assert.equal((await r.json()).code, "elsewhere");
  });
  await check("forcing writes over and keeps the copy written over as a backup", async () => {
    const r = await upload(G1, alice.token, { baseRev: 1, device: "dev1", force: true }, Buffer.from("forced"));
    assert.equal(r.status, 200); assert.equal((await r.json()).rev, 3);
    const g = (await (await call("/trainworld/games", alice.token)).json()).games[0];
    assert.equal(g.backups[0].rev, 2);
    const old = await call(`/trainworld/games/${G1}/backups/0`, alice.token);
    assert.equal(old.headers.get("x-rev"), "2"); assert.equal(await old.text(), "second save");
    assert.equal((await call(`/trainworld/games/${G1}/backups/2`, alice.token)).status, 404);
    assert.equal((await call(`/trainworld/games/${G1}/pinned`, alice.token)).status, 404);
  });
  await check("a newer build's game is not written over by an older one", async () => {
    assert.equal((await upload(G2, alice.token, { level: 5 }, Buffer.from("x"))).status, 200);
    const r = await upload(G2, alice.token, { level: 4, baseRev: 1 }, Buffer.from("y"));
    assert.equal(r.status, 409); assert.equal((await r.json()).code, "newer");
  });
  await check("the game count and the quota are enforced", async () => {
    assert.equal((await upload(G3, alice.token, {}, Buffer.from("x"))).status, 200);
    assert.equal((await upload(G4, alice.token, {}, Buffer.from("x"))).status, 507);
    assert.equal((await upload(G3, alice.token, { baseRev: 1, force: true }, Buffer.alloc(2 << 20))).status, 507);
  });
  await check("a deleted game stays deleted: a tombstone, and 410 for an upload", async () => {
    assert.equal((await call(`/trainworld/games/${G2}`, alice.token, { method: "DELETE" })).status, 204);
    assert.equal((await call(`/trainworld/games/${G2}`, alice.token, { method: "DELETE" })).status, 404);
    const list = await (await call("/trainworld/games", alice.token)).json();
    assert.deepEqual(list.games.map((g) => g.id).sort(), [G1, G3]); assert.deepEqual(list.tombstones.map((t) => t.id), [G2]);
    assert.equal((await upload(G2, alice.token, {}, Buffer.from("x"))).status, 410);
  });
  await check("a changed password ends old sessions; the leaderboards are off, not errors", async () => {
    const me = await (await call("/trainworld/me", bob.token)).json();
    assert.equal(me.board.on, false);
    assert.equal((await call("/trainworld/score/abcdefgh", bob.token, { method: "PUT", body: { mode: "normal" } })).status, 204);
    assert.equal((await call("/noritetsu/password", bob.token, { method: "PUT", body: { old: "wrong", new: "newpassword1" } })).status, 401);
    const r = await call("/noritetsu/password", bob.token, { method: "PUT", body: { old: "bobpass123", new: "newpassword1" } });
    assert.equal(r.status, 200);
    assert.equal((await call("/trainworld/games", bob.token)).status, 404);
    assert.equal((await call("/trainworld/games", (await r.json()).token)).status, 200);
    assert.equal((await login("bob", "bobpass123")).r.status, 401);
    assert.equal((await login("bob", "newpassword1")).r.status, 200);
  });
  await check("the administrator sets a password, makes another administrator, and removes a user with their games", async () => {
    const users = (await (await api("/api/admin/users", { cookie: root.cookie })).json()).users;
    const A = users.find((u) => u.name === "alice"), R = users.find((u) => u.name === "root");
    assert.equal(A.games, 2); assert.ok(A.bytes > 0);
    assert.equal((await api("/api/admin/users/" + R.id, { cookie: root.cookie, method: "DELETE" })).status, 409);
    assert.equal((await api("/api/admin/users/" + R.id, { cookie: root.cookie, method: "PUT", body: { admin: false } })).status, 409);
    assert.equal((await api("/api/admin/users/" + A.id, { cookie: root.cookie, method: "PUT", body: { password: "reset-by-admin" } })).status, 200);
    assert.equal((await call("/trainworld/games", alice.token)).status, 404);
    assert.equal((await login("alice", "reset-by-admin")).r.status, 200);
    assert.equal((await api("/api/admin/users/" + A.id, { cookie: root.cookie, method: "DELETE" })).status, 200);
    assert.equal((await login("alice", "reset-by-admin")).r.status, 401);
    assert.equal((await call("/trainworld/games", alice.token)).status, 404);
    assert.ok(!fs.existsSync(path.join(tmp, "data", "games", A.id)));
    assert.equal((await api("/api/auth", { cookie: alice.cookie })).status, 401);
  });
  await check("five wrong passwords block an address", async () => {
    for (let i = 0; i < 5; i++) await login("bob", "wrong" + i);
    assert.equal((await login("bob", "newpassword1")).r.status, 429);
  });
} finally {
  proc.kill();
  origin.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
