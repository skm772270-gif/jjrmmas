const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const DB_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

/* ---------------- DATABASE (JSON file — demo ke liye perfect) ---------------- */
function emptyDB() {
  return { users: [], sessions: [], requests: [], groupMessages: [], privateMessages: [], memories: [], seq: 100 };
}
function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      return Object.assign(emptyDB(), data);
    }
  } catch (e) { console.error('DB load error:', e.message); }
  return emptyDB();
}
let db = loadDB();

function saveDB() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
function nextId() { db.seq += 1; return db.seq; }

/* ---------------- PASSWORD & SESSION SECURITY ---------------- */
function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
  return { salt, hash };
}
function verifyPassword(password, user) {
  const { hash } = hashPassword(password, user.salt);
  const a = Buffer.from(hash), b = Buffer.from(user.passHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions.push({ tokenHash: tokenHash(token), userId, expires: Date.now() + 30 * 24 * 3600 * 1000 });
  return token;
}
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = decodeURIComponent(v.join('='));
  });
  return out;
}
function getCurrentUser(req) {
  const authH = req.headers.authorization || '';
  let qToken = '';
  try { qToken = new URL(req.url, 'http://local').searchParams.get('token') || ''; } catch (e) {}
  const token = (authH.startsWith('Bearer ') ? authH.slice(7).trim() : '') || (req.headers['x-auth-token'] || '').trim() || qToken || parseCookies(req).jjrmmas_session;
  if (!token) return null;
  const th = tokenHash(token);
  const s = db.sessions.find(x => x.tokenHash === th);
  if (!s || s.expires < Date.now()) {
    console.log('[AUTH-FAIL] token hai par session nahi mila | url=' + req.url + ' bearer=' + !!authH + ' xtoken=' + !!req.headers['x-auth-token'] + ' cookie=' + !!parseCookies(req).jjrmmas_session);
    return null;
  }
  const user = db.users.find(u => u.id === s.userId);
  if (!user) return null;
  /* last seen update (online status ke liye) */
  if (!user.lastSeen || Date.now() - user.lastSeen > 60000) { user.lastSeen = Date.now(); saveDB(); }
  return user;
}
function sessionCookie(token) {
  return `jjrmmas_session=${token}; HttpOnly; Path=/; Max-Age=${30 * 24 * 3600}; SameSite=None; Secure`;
}

/* ---------------- HELPERS ---------------- */
function publicUser(u, meId) {
  return {
    id: u.id, name: u.name, username: u.username,
    createdAt: u.createdAt, lastSeen: u.lastSeen || 0,
    online: (Date.now() - (u.lastSeen || 0)) < 90000,
    isMe: meId ? u.id === meId : false
  };
}
function pairKey(a, b) { return [Math.min(a, b), Math.max(a, b)].join('_'); }
function areFriends(a, b) {
  return db.requests.some(r =>
    r.status === 'accepted' &&
    ((r.fromId === a && r.toId === b) || (r.fromId === b && r.toId === a)));
}
function friendStatus(me, other) {
  if (areFriends(me.id, other.id)) return { status: 'friend' };
  const pending = db.requests.filter(r => r.status === 'pending' &&
    ((r.fromId === me.id && r.toId === other.id) || (r.fromId === other.id && r.toId === me.id)));
  if (pending.length) {
    const r = pending[0];
    return r.fromId === me.id
      ? { status: 'outgoing', requestId: r.id }
      : { status: 'incoming', requestId: r.id };
  }
  return { status: 'none' };
}
function sendJSON(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extraHeaders || {}));
  res.end(body);
}
function err(res, code, msg) { sendJSON(res, code, { error: msg }); }

function readBody(req, limitMB) {
  return new Promise((resolve, reject) => {
    let data = '', size = 0;
    const limit = (limitMB || 1) * 1024 * 1024;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Bahut badi file hai! Photo thodi chhoti rakho (max ~2MB).')); req.destroy(); return; }
      data += chunk;
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Galat data bheja gaya.')); }
    });
    req.on('error', reject);
  });
}
/* simple rate limit */
const rateMap = new Map();
function rateLimited(req, key, max, windowMs) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0];
  const k = ip + ':' + key, now = Date.now();
  let arr = (rateMap.get(k) || []).filter(t => now - t < windowMs);
  arr.push(now); rateMap.set(k, arr);
  return arr.length > max;
}

/* ---------------- SEED DEMO ACCOUNTS (pehli baar) ---------------- */
function makeUser(name, username, password) {
  const { salt, hash } = hashPassword(password);
  const u = { id: nextId(), name, username, salt, passHash: hash, createdAt: Date.now(), lastSeen: 0 };
  db.users.push(u);
  return u;
}
function seedIfEmpty() {
  if (db.users.length) return;
  const shanx = makeUser('Shashank 👑', 'shashank', 'shashank@123');
  makeUser('Jigyasa', 'jigyasa', 'jigyasa@123');
  makeUser('Jagriti', 'jagriti', 'jagriti@123');
  makeUser('Rudra', 'rudra', 'rudra@123');
  makeUser('Mayank', 'mayank', 'mayank@123');
  makeUser('Mahi', 'mahi', 'mahi@123');
  makeUser('Ayush', 'ayush', 'ayush@123');

  db.groupMessages.push({
    id: nextId(), senderId: shanx.id,
    text: 'Welcome to JJRMMAS online gang! 🎉 Yahan group chat karo, photos add karo aur masti karo. Apna account banake sab dost yahan jud jao! 💖',
    createdAt: Date.now() - 3600 * 1000
  });

  const demos = [
    { title: '🌴 Goa Trip', desc: 'Beach, sunset aur full masti — kya din tha! 😎', emoji: '🌅', grad: 'linear-gradient(135deg,#ff9a00,#ff2d95)' },
    { title: '🎂 Birthday Bash', desc: 'Cake, balloons aur dher saara pyaar 🎉', emoji: '🎂', grad: 'linear-gradient(135deg,#f093fb,#f5576c)' },
    { title: '🚗 Road Trip', desc: 'Long drive, gaane full volume! 🎶', emoji: '🚗', grad: 'linear-gradient(135deg,#00e676,#00b894)' },
    { title: '🎨 Holi Hai!', desc: 'Rangon wala din, sabse alag sab ke rang 😜', emoji: '🎨', grad: 'linear-gradient(135deg,#fdcb6e,#e17055)' }
  ];
  demos.forEach((d, i) => db.memories.push({
    id: nextId(), userId: shanx.id, title: d.title, desc: d.desc, img: null, emoji: d.emoji,
    grad: d.grad, likedBy: [], createdAt: Date.now() - (i + 1) * 86400000
  }));
  saveDB();
  console.log('✅ JJRMMAS accounts ban gaye: jigyasa, jagriti, rudra, mayank, mahi, ayush, shashank (password: naam@123)');
}
seedIfEmpty();

/* ---------------- API ---------------- */
async function handleAPI(req, res, pathname, searchParams) {
  const method = req.method;

  /* --- REGISTER --- */
  if (pathname === '/api/auth/register' && method === 'POST') {
    if (rateLimited(req, 'register', 8, 60000)) return err(res, 429, 'Bahut zyada try ho gaya! Thoda ruk ke try karo.');
    const body = await readBody(req, 0.2);
    const name = (body.name || '').trim();
    const username = (body.username || '').trim().toLowerCase();
    const password = body.password || '';
    if (name.length < 2 || name.length > 40) return err(res, 400, 'Naam 2 se 40 letters ka rakho.');
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return err(res, 400, 'Username sirf chhote letters, numbers ya _ rakho (3-20). Jaise: shanx_07');
    if (password.length < 6) return err(res, 400, 'Password kam se kam 6 letters ka rakho.');
    if (db.users.some(u => u.username === username)) return err(res, 409, 'Ye username pehle se liya gaya hai! Dusra try karo.');
    const user = makeUser(name, username, password);
    user.lastSeen = Date.now();
    const token = createSession(user.id);
    saveDB();
    return sendJSON(res, 201, { user: publicUser(user, user.id), token }, { 'Set-Cookie': sessionCookie(token) });
  }

  /* --- LOGIN --- */
  if (pathname === '/api/auth/login' && method === 'POST') {
    if (rateLimited(req, 'login', 15, 60000)) return err(res, 429, 'Bahut zyada try! Thoda ruk jao.');
    const body = await readBody(req, 0.2);
    const username = (body.username || '').trim().toLowerCase();
    const user = db.users.find(u => u.username === username);
    if (!user || !verifyPassword(body.password || '', user)) return err(res, 401, 'Username ya password galat hai! Dobara check karo.');
    user.lastSeen = Date.now();
    const token = createSession(user.id);
    saveDB();
    console.log('[AUTH] login OK: ' + username);
    return sendJSON(res, 200, { user: publicUser(user, user.id), token }, { 'Set-Cookie': sessionCookie(token) });
  }

  /* --- LOGOUT --- */
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const authH = req.headers.authorization || '';
    const token = authH.startsWith('Bearer ') ? authH.slice(7).trim() : parseCookies(req).jjrmmas_session;
    if (token) db.sessions = db.sessions.filter(s => s.tokenHash !== tokenHash(token));
    saveDB();
    return sendJSON(res, 200, { ok: true }, { 'Set-Cookie': 'jjrmmas_session=; HttpOnly; Path=/; Max-Age=0; SameSite=None; Secure' });
  }

  /* --- ME --- */
  if (pathname === '/api/auth/me' && method === 'GET') {
    const me = getCurrentUser(req);
    if (!me) return err(res, 401, 'Login nahi ho.');
    return sendJSON(res, 200, { user: publicUser(me, me.id) });
  }

  /* --- sabse neeche wale API login maangte hain --- */
  const me = getCurrentUser(req);
  if (!me) return err(res, 401, 'Pehle login karo! 🔒');

  /* --- USERS LIST (friend status ke saath) --- */
  if (pathname === '/api/users' && method === 'GET') {
    const q = (searchParams.get('q') || '').toLowerCase();
    const list = db.users
      .filter(u => u.id !== me.id)
      .filter(u => !q || u.name.toLowerCase().includes(q) || u.username.includes(q))
      .map(u => Object.assign(publicUser(u, me.id), friendStatus(me, u)))
      .sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
    return sendJSON(res, 200, { users: list, totalMembers: db.users.length });
  }

  /* --- FRIEND REQUEST BHEJO --- */
  if (pathname === '/api/friend-request' && method === 'POST') {
    const body = await readBody(req, 0.2);
    const to = db.users.find(u => u.id === +body.toId);
    if (!to) return err(res, 404, 'User nahi mila.');
    if (to.id === me.id) return err(res, 400, 'Apne aap ko request nahi bhej sakte 😂');
    const st = friendStatus(me, to);
    if (st.status === 'friend') return err(res, 409, 'Ye pehle se tumhara dost hai! 💖');
    if (st.status === 'outgoing') return err(res, 409, 'Request pehle se bhej chuke ho, jawab ka wait karo ⏳');
    if (st.status === 'incoming') return err(res, 409, 'Usne tumhe request bheji hai — Friends me Accept dabao! ✅');
    db.requests.push({ id: nextId(), fromId: me.id, toId: to.id, status: 'pending', createdAt: Date.now() });
    saveDB();
    return sendJSON(res, 201, { ok: true, message: `Request ${to.name} ko bhej di! 🚀` });
  }

  /* --- FRIEND REQUEST KA JAWAB --- */
  if (pathname === '/api/friend-respond' && method === 'POST') {
    const body = await readBody(req, 0.2);
    const r = db.requests.find(x => x.id === +body.requestId && x.status === 'pending');
    if (!r) return err(res, 404, 'Request nahi mili.');
    if (r.toId !== me.id) return err(res, 403, 'Ye request tumhare liye nahi hai!');
    r.status = body.action === 'accept' ? 'accepted' : 'rejected';
    r.respondedAt = Date.now();
    saveDB();
    const from = db.users.find(u => u.id === r.fromId);
    return sendJSON(res, 200, { ok: true, message: r.status === 'accepted' ? `🎉 ${from ? from.name : ''} ab tumhara dost hai! Chat karo!` : 'Request reject kar di.' });
  }

  /* --- MERE DOST --- */
  if (pathname === '/api/friends' && method === 'GET') {
    const list = db.users.filter(u => u.id !== me.id && areFriends(me.id, u.id)).map(u => publicUser(u, me.id));
    const incoming = db.requests.filter(r => r.toId === me.id && r.status === 'pending')
      .map(r => { const u = db.users.find(x => x.id === r.fromId); return { requestId: r.id, user: u ? publicUser(u, me.id) : null, createdAt: r.createdAt }; })
      .filter(x => x.user);
    const outgoing = db.requests.filter(r => r.fromId === me.id && r.status === 'pending')
      .map(r => { const u = db.users.find(x => x.id === r.toId); return { requestId: r.id, user: u ? publicUser(u, me.id) : null }; })
      .filter(x => x.user);
    return sendJSON(res, 200, { friends: list, incoming, outgoing });
  }

  /* --- JJRMMAS GROUP CHAT --- */
  if (pathname === '/api/chat/group' && method === 'GET') {
    const since = parseInt(searchParams.get('since') || '0', 10);
    const msgs = db.groupMessages.filter(m => m.id > since).slice(-200).map(m => {
      const s = db.users.find(u => u.id === m.senderId);
      return { id: m.id, text: m.text, createdAt: m.createdAt, sender: s ? publicUser(s, me.id) : { name: 'Unknown', username: '?' } };
    });
    return sendJSON(res, 200, { messages: msgs, totalMembers: db.users.length });
  }
  if (pathname === '/api/chat/group' && method === 'POST') {
    const body = await readBody(req, 0.2);
    const text = (body.text || '').trim();
    if (!text) return err(res, 400, 'Khali message nahi bhej sakte.');
    if (text.length > 500) return err(res, 400, 'Message thoda chhota rakho (500 letters).');
    const msg = { id: nextId(), senderId: me.id, text, createdAt: Date.now() };
    db.groupMessages.push(msg);
    if (db.groupMessages.length > 2000) db.groupMessages = db.groupMessages.slice(-1500);
    saveDB();
    return sendJSON(res, 201, { message: { id: msg.id, text: msg.text, createdAt: msg.createdAt, sender: publicUser(me, me.id) } });
  }

  /* --- PRIVATE CHAT (sirf dono dost padh sakte hain 🔒) --- */
  const pm = pathname.match(/^\/api\/chat\/private\/(\d+)$/);
  if (pm) {
    const otherId = +pm[1];
    const other = db.users.find(u => u.id === otherId);
    if (!other) return err(res, 404, 'User nahi mila.');
    if (!areFriends(me.id, otherId)) return err(res, 403, '🔒 Private chat sirf doston ke liye hai! Pehle friend request bhejo aur accept karwao.');
    if (method === 'GET') {
      const since = parseInt(searchParams.get('since') || '0', 10);
      const msgs = db.privateMessages
        .filter(m => m.id > since && ((m.fromId === me.id && m.toId === otherId) || (m.fromId === otherId && m.toId === me.id)))
        .slice(-200)
        .map(m => ({
          id: m.id, text: m.text, createdAt: m.createdAt,
          mine: m.fromId === me.id,
          sender: publicUser(m.fromId === me.id ? me : other, me.id)
        }));
      return sendJSON(res, 200, { messages: msgs, withUser: publicUser(other, me.id) });
    }
    if (method === 'POST') {
      const body = await readBody(req, 0.2);
      const text = (body.text || '').trim();
      if (!text) return err(res, 400, 'Khali message nahi bhej sakte.');
      if (text.length > 500) return err(res, 400, 'Message thoda chhota rakho (500 letters).');
      const msg = { id: nextId(), fromId: me.id, toId: otherId, text, createdAt: Date.now() };
      db.privateMessages.push(msg);
      saveDB();
      return sendJSON(res, 201, { message: { id: msg.id, text: msg.text, createdAt: msg.createdAt, mine: true, sender: publicUser(me, me.id) } });
    }
  }

  /* --- ONLINE MEMORIES --- */
  if (pathname === '/api/memories' && method === 'GET') {
    const list = [...db.memories].sort((a, b) => b.createdAt - a.createdAt).map(m => {
      const author = db.users.find(u => u.id === m.userId);
      return {
        id: m.id, title: m.title, desc: m.desc, img: m.img, emoji: m.emoji, grad: m.grad,
        likes: (m.likedBy || []).length, likedByMe: (m.likedBy || []).includes(me.id),
        mine: m.userId === me.id || me.username === 'shashank',
        authorName: author ? author.name : 'JJRMMAS Friend', authorUsername: author ? author.username : '',
        createdAt: m.createdAt
      };
    });
    return sendJSON(res, 200, { memories: list });
  }
  if (pathname === '/api/memories' && method === 'POST') {
    const body = await readBody(req, 9);
    const title = (body.title || '').trim().slice(0, 60);
    const desc = (body.desc || '').trim().slice(0, 200);
    if (!title && !desc && !body.img) return err(res, 400, 'Photo ya caption to likho!');
    let img = null, mediaType = 'photo';
    if (body.img) {
      if (/^data:image\/(png|jpeg|jpg|webp);base64,/.test(body.img)) {
        if (body.img.length > 2000000) return err(res, 400, 'Photo bahut badi hai! Thodi chhoti photo try karo.');
        mediaType = 'photo';
      } else if (/^data:video\/(mp4|webm|quicktime);base64,/.test(body.img)) {
        if (body.img.length > 8000000) return err(res, 400, 'Video bahut badi hai! Max ~6MB ki chhoti video bhejo.');
        mediaType = 'video';
      } else {
        return err(res, 400, 'Sirf photo ya video upload karo.');
      }
      img = body.img;
    }
    const m = {
      id: nextId(), userId: me.id,
      title: title || '📸 New Memory', desc: desc || '',
      img, mediaType, emoji: body.emoji || '📸',
      grad: body.grad || 'linear-gradient(135deg,#ff2d95,#ff9a00)',
      likedBy: [], createdAt: Date.now()
    };
    db.memories.unshift(m);
    saveDB();
    return sendJSON(res, 201, { ok: true, id: m.id });
  }
  const likeMatch = pathname.match(/^\/api\/memories\/(\d+)\/like$/);
  if (likeMatch && method === 'POST') {
    const m = db.memories.find(x => x.id === +likeMatch[1]);
    if (!m) return err(res, 404, 'Memory nahi mili.');
    m.likedBy = m.likedBy || [];
    const i = m.likedBy.indexOf(me.id);
    if (i >= 0) m.likedBy.splice(i, 1); else m.likedBy.push(me.id);
    saveDB();
    return sendJSON(res, 200, { likes: m.likedBy.length, likedByMe: i < 0 });
  }
  const delMatch = pathname.match(/^\/api\/memories\/(\d+)$/);
  if (delMatch && method === 'DELETE') {
    const idx = db.memories.findIndex(x => x.id === +delMatch[1]);
    if (idx < 0) return err(res, 404, 'Memory nahi mili.');
    const m = db.memories[idx];
    if (m.userId !== me.id && me.username !== 'shashank') return err(res, 403, 'Ye memory tumhari nahi hai.');
    db.memories.splice(idx, 1);
    saveDB();
    return sendJSON(res, 200, { ok: true });
  }

  return err(res, 404, 'API route nahi mila.');
}

/* ---------------- STATIC FILES ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const full = path.join(PUBLIC_DIR, filePath);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    /* SPA fallback */
    const idx = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(idx)) { res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' }); return res.end(fs.readFileSync(idx)); }
    res.writeHead(404); return res.end('Not found');
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(full));
}

/* ---------------- SERVER ---------------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleAPI(req, res, url.pathname, url.searchParams);
    } else {
      serveStatic(req, res, decodeURIComponent(url.pathname));
    }
  } catch (e) {
    console.error('Error:', e.message);
    if (!res.headersSent) sendJSON(res, 400, { error: e.message || 'Kuch gadbad ho gayi!' });
    else res.end();
  }
});
server.listen(PORT, HOST, () => console.log(`🚀 JJRMMAS ONLINE chal raha hai: http://${HOST}:${PORT}`));
