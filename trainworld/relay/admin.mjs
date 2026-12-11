// The admin page: an administrator adds and removes users, sets their passwords and sees what their games take up.
// The page sits at TW_ADMIN_PATH (server.mjs; by default the sign-in path with /admin after it) and signs in with
// an administrator's own name and password; its calls (`/api/admin/...`) answer a bare 404 to anyone else.

import * as users from "./users.mjs";
import * as games from "./games.mjs";

export const ADMIN_PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Users</title>
<style>
body{font:15px system-ui;margin:0;background:#f6f3ee;color:#222}main{max-width:760px;margin:0 auto;padding:24px 16px;display:grid;gap:18px}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:0 0 8px}section{background:#fff;border:1px solid #ddd;border-radius:8px;padding:14px}
input,button,select{font:inherit;padding:7px 9px;border:1px solid #bbb;border-radius:6px}button{background:#222;color:#fff;cursor:pointer}
button.quiet{background:#fff;color:#222}button.danger{background:#a22;border-color:#a22}
form.row,div.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}table{width:100%;border-collapse:collapse}
td,th{text-align:left;padding:7px 6px;border-bottom:1px solid #eee;vertical-align:middle}th{font-weight:600;color:#666;font-size:13px}
.muted{color:#777;font-size:13px}.msg{min-height:1.3em;color:#a22}.ok{color:#276}
[hidden]{display:none!important}#login{max-width:320px;margin:12vh auto;display:grid;gap:10px}.right{margin-left:auto}
</style>
<main>
<form id=login><h1>Administrator</h1><input id=ln placeholder=Name autocomplete=username autofocus><input id=lp type=password placeholder=Password autocomplete=current-password><button>Sign in</button><div class=msg id=lm></div></form>
<div id=app hidden>
<div class=row><h1>Users</h1><span class="muted right" id=who></span><button class=quiet id=out>Sign out</button></div>
<section><h2>Add a user</h2>
<form class=row id=add><input id=an placeholder=Name autocomplete=off required><input id=ap placeholder="Password (8+ characters)" autocomplete=off required minlength=8>
<label class=muted><input type=checkbox id=aa> administrator</label><button>Add</button></form><div class=msg id=am></div></section>
<section><h2>Users</h2><table><thead><tr><th>Name</th><th>Games</th><th>Used</th><th></th></tr></thead><tbody id=rows></tbody></table><div class=msg id=um></div></section>
</div>
</main>
<script>
const $=id=>document.getElementById(id);
const api=async(m,p,b)=>{const r=await fetch(p,{method:m,headers:b?{'content-type':'application/json'}:{},body:b?JSON.stringify(b):undefined,credentials:'same-origin'});
let j=null;try{j=await r.json()}catch{}return{r,j}};
const say=(el,t,ok)=>{el.textContent=t||'';el.className='msg'+(ok?' ok':'')};
const size=b=>b>1048576?(b/1048576).toFixed(1)+' MB':Math.max(1,Math.round(b/1024))+' KB';
let me=null;
async function load(){
 const {r,j}=await api('GET','/api/admin/users');
 if(!r.ok){$('app').hidden=true;$('login').hidden=false;return}
 $('login').hidden=true;$('app').hidden=false;$('who').textContent=me?'Signed in as '+me:'';
 const rows=$('rows');rows.textContent='';
 for(const u of j.users){
  const tr=document.createElement('tr'),n=document.createElement('td');n.textContent=u.name+(u.admin?'  (administrator)':'');
  const g=document.createElement('td');g.textContent=u.games;const s=document.createElement('td');s.textContent=u.games?size(u.bytes):'';
  const a=document.createElement('td');a.className='row';
  const pw=document.createElement('button');pw.textContent='Password';pw.className='quiet';
  pw.onclick=async()=>{const p=prompt('New password for '+u.name+' (8+ characters)');if(!p)return;
   const x=await api('PUT','/api/admin/users/'+u.id,{password:p});say($('um'),x.r.ok?'Password changed for '+u.name+'.':(x.j&&x.j.error)||'Failed.',x.r.ok)};
  const ad=document.createElement('button');ad.textContent=u.admin?'Make ordinary':'Make administrator';ad.className='quiet';
  ad.onclick=async()=>{const x=await api('PUT','/api/admin/users/'+u.id,{admin:!u.admin});say($('um'),x.r.ok?'':(x.j&&x.j.error)||'Failed.');load()};
  const d=document.createElement('button');d.textContent='Delete';d.className='danger';
  d.onclick=async()=>{if(!confirm('Delete '+u.name+' and all their saved games? This cannot be undone.'))return;
   const x=await api('DELETE','/api/admin/users/'+u.id);say($('um'),x.r.ok?u.name+' deleted.':(x.j&&x.j.error)||'Failed.',x.r.ok);load()};
  a.append(pw,ad,d);tr.append(n,g,s,a);rows.append(tr)}
}
$('login').onsubmit=async e=>{e.preventDefault();say($('lm'));
 const {r,j}=await api('POST','/api/login',{name:$('ln').value,password:$('lp').value});
 if(!r.ok){say($('lm'),r.status===429?'Try again later.':'Not valid.');return}
 me=j.account.username;$('lp').value='';
 const t=await api('GET','/api/admin/users');if(!t.r.ok){say($('lm'),'This user is not an administrator.');return}load()};
$('add').onsubmit=async e=>{e.preventDefault();
 const {r,j}=await api('POST','/api/admin/users',{name:$('an').value.trim(),password:$('ap').value,admin:$('aa').checked});
 say($('am'),r.ok?'Added '+$('an').value.trim()+'.':(j&&j.error)||'Failed.',r.ok);
 if(r.ok){$('an').value='';$('ap').value='';$('aa').checked=false;load()}};
$('out').onclick=async()=>{await api('POST','/api/logout');me=null;load()};
api('GET','/api/me').then(({r,j})=>{if(r.ok)me=j.name;load()});
</script>`;

/** The admin calls; true when `path` is one of them. `user`: the signed-in user or null. */
export async function admin(req, res, path, h) {
  if (!path.startsWith("/api/admin/")) return false;
  const user = h.user(req);
  if (!user?.admin) { h.notFound(res); return true; }
  const fail = (e) => h.json(res, e.status ?? 400, { error: e.message });
  if (path === "/api/admin/users" && req.method === "GET") {
    const out = [];
    for (const u of users.list()) out.push({ ...u, ...(await games.usage(u.id)) });
    h.json(res, 200, { users: out });
    return true;
  }
  if (path === "/api/admin/users" && req.method === "POST") {
    const b = await h.readBody(req);
    if (!b) { h.json(res, 400, { error: "Bad request." }); return true; }
    try { h.json(res, 200, { user: users.view(users.add(String(b.name ?? ""), b.password, b.admin === true)) }); } catch (e) { fail(e); }
    return true;
  }
  const m = /^\/api\/admin\/users\/([0-9a-f]+)$/.exec(path);
  if (!m) { h.notFound(res); return true; }
  const target = users.byId(m[1]);
  if (!target) { h.json(res, 404, { error: "No such user." }); return true; }
  if (req.method === "PUT") {
    const b = await h.readBody(req);
    if (!b) { h.json(res, 400, { error: "Bad request." }); return true; }
    try {
      if (typeof b.admin === "boolean") users.setAdmin(target.id, b.admin);
      if (b.password !== undefined) users.setPassword(target.id, b.password);
      h.json(res, 200, { user: users.view(users.byId(target.id)) });
    } catch (e) { fail(e); }
    return true;
  }
  if (req.method === "DELETE") {
    if (target.id === user.id) { h.json(res, 409, { error: "You cannot delete yourself." }); return true; }
    try { users.remove(target.id); await games.removeAll(target.id); h.json(res, 200, {}); } catch (e) { fail(e); }
    return true;
  }
  h.notFound(res);
  return true;
}
