// Shayla's High Note: serves the game and runs race rooms (4-digit codes, up to 4 players).
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
app.get('/healthz', (req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map();
const MAX_PLAYERS = 4;
const clean = n => String(n || '').replace(/[^\p{L}\p{N} _'.-]/gu, '').trim().slice(0, 14) || 'Player';

function newCode() {
  for (let i = 0; i < 100; i++) {
    const c = String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    if (!rooms.has(c)) return c;
  }
  return null;
}
function view(r) {
  return {
    code: r.code, host: r.host, state: r.state, round: r.round,
    players: [...r.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, alive: p.alive, inRound: p.inRound, connected: p.connected }))
  };
}
function push(r, now) {
  if (now) { clearTimeout(r.pushT); r.pushT = null; io.to(r.code).emit('room', view(r)); return; }
  if (r.pushT) return;
  r.pushT = setTimeout(() => { r.pushT = null; io.to(r.code).emit('room', view(r)); }, 250);
}
function checkEnd(r) {
  if (r.state !== 'playing') return;
  const racers = [...r.players.values()].filter(p => p.inRound);
  if (racers.every(p => !p.alive || !p.connected)) { r.state = 'results'; push(r, true); }
}
function fixHost(r) {
  const h = r.players.get(r.host);
  if (h && h.connected) return;
  const next = [...r.players.values()].find(p => p.connected);
  if (next) r.host = next.id;
}

io.on('connection', socket => {
  const pid = String((socket.handshake.auth || {}).pid || socket.id).slice(0, 40);
  let room = null;

  function enter(r, name) {
    if (room && room !== r) leave();
    room = r;
    socket.join(r.code);
    const p = r.players.get(pid) || { id: pid, score: 0, alive: false, inRound: false };
    p.name = clean(name); p.connected = true; p.sid = socket.id;
    r.players.set(pid, p);
    fixHost(r);
    push(r, true);
  }
  function leave() {
    if (!room) return;
    const r = room; room = null;
    socket.leave(r.code);
    const p = r.players.get(pid);
    if (p) { if (r.state === 'playing' && p.inRound) { p.connected = false; } else r.players.delete(pid); }
    if (![...r.players.values()].some(x => x.connected)) { rooms.delete(r.code); return; }
    fixHost(r); checkEnd(r); push(r, true);
  }

  socket.on('create', ({ name } = {}, ack = () => {}) => {
    const c = newCode();
    if (!c) return ack({ error: 'All race codes are busy. Try again in a minute.' });
    const r = { code: c, host: pid, state: 'lobby', seed: 0, round: 0, players: new Map(), created: Date.now() };
    rooms.set(c, r);
    enter(r, name);
    ack({ ok: true, code: c });
  });

  socket.on('join', ({ code, name } = {}, ack = () => {}) => {
    const r = rooms.get(String(code || ''));
    if (!r) return ack({ error: 'No race with code ' + String(code || '').slice(0, 4) + '. Check the number and try again.' });
    const known = r.players.has(pid);
    if (!known && [...r.players.values()].filter(p => p.connected).length >= MAX_PLAYERS) return ack({ error: 'That race is full.' });
    enter(r, name);
    ack({ ok: true, code: r.code, state: r.state });
  });

  socket.on('start', () => {
    const r = room;
    if (!r || r.host !== pid || r.state === 'playing') return;
    const here = [...r.players.values()].filter(p => p.connected);
    if (here.length < 2) return;
    for (const [id, p] of r.players) if (!p.connected) r.players.delete(id);
    r.seed = Math.floor(Math.random() * 2147483647);
    r.round++;
    r.state = 'playing';
    for (const p of r.players.values()) { p.inRound = true; p.alive = true; p.score = 0; }
    push(r, true);
    io.to(r.code).emit('go', { seed: r.seed, round: r.round, delay: 3500 });
  });

  socket.on('h', ({ h, round } = {}) => {
    const r = room;
    if (!r || r.state !== 'playing' || round !== r.round) return;
    const p = r.players.get(pid);
    if (!p || !p.alive) return;
    h = Math.floor(Number(h)) || 0;
    if (h > p.score && h < 1e7) { p.score = h; push(r); }
  });

  socket.on('dead', ({ h, round } = {}) => {
    const r = room;
    if (!r || r.state !== 'playing' || round !== r.round) return;
    const p = r.players.get(pid);
    if (!p || !p.alive) return;
    h = Math.floor(Number(h)) || 0;
    if (h > p.score && h < 1e7) p.score = h;
    p.alive = false;
    push(r, true);
    checkEnd(r);
  });

  socket.on('leave', leave);

  socket.on('disconnect', () => {
    const r = room;
    if (!r) return;
    const p = r.players.get(pid);
    if (!p || p.sid !== socket.id) return;
    p.connected = false;
    fixHost(r);
    checkEnd(r);
    push(r, true);
  });
});

// Tidy up rooms nobody has been in for 30 minutes.
setInterval(() => {
  for (const [c, r] of rooms) {
    if (![...r.players.values()].some(p => p.connected)) {
      r.empty = r.empty || Date.now();
      if (Date.now() - r.empty > 30 * 60000) rooms.delete(c);
    } else r.empty = 0;
  }
}, 60000);

server.listen(PORT, () => console.log("Shayla's High Note running on port " + PORT));
