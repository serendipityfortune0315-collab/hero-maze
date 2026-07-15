"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const MAP = require("./mapLayout.js");

const PORT = process.env.PORT || 8934;
const ACCOUNTS_FILE = path.join(__dirname, "accounts.json");

/* =========================================================
   ACCOUNT PERSISTENCE — nickname -> { passHash, kills }
========================================================= */
let accounts = {};
try {
  accounts = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
} catch (e) {
  accounts = {};
}
let saveQueued = false;
function saveAccounts() {
  if (saveQueued) return;
  saveQueued = true;
  setTimeout(() => {
    saveQueued = false;
    fs.writeFile(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2), () => {});
  }, 200);
}
function hashPassword(pw) {
  return crypto.createHash("sha256").update("heromaze:" + pw).digest("hex");
}

/* =========================================================
   STATIC FILE SERVER
========================================================= */
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
const server = http.createServer((req, res) => {
  let file = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const filePath = path.join(__dirname, file);
  if (!filePath.startsWith(__dirname)) { res.writeHead(403); res.end(); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

/* =========================================================
   GAME STATE
========================================================= */
const players = new Map(); // id -> {ws, nickname, hero, x,y,z, yaw, hp, maxHp, alive, radius}
let nextPlayerId = 1;

const HERO_STATS = {
  aegis: { hp: 300, radius: 0.55 },
  viper: { hp: 150, radius: 0.4 },
  lumen: { hp: 180, radius: 0.45 }
};

const bots = [];
for (let i = 0; i < MAP.NUM_BOTS; i++) {
  const [x, z] = randomArenaPoint();
  bots.push({
    id: "bot_" + i, x, z, hp: MAP.BOT_HP, maxHp: MAP.BOT_HP, alive: true,
    targetX: x, targetZ: z, engaging: false, lastShot: 0, stuckSince: 0
  });
}

function randomArenaPoint() {
  for (let tries = 0; tries < 30; tries++) {
    const ang = Math.random() * Math.PI * 2;
    const r = Math.random() * (MAP.ARENA_RADIUS - 6);
    const x = Math.cos(ang) * r, z = Math.sin(ang) * r;
    if (!MAP.collidesAt(x, z, 0.6, MAP.WALLS)) return [x, z];
  }
  return [0, 0];
}

function hasLOS(x1, z1, x2, z2) {
  const steps = 10;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (MAP.collidesAt(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t, 0.05, MAP.WALLS)) return false;
  }
  return true;
}

function leaderboardList() {
  return Object.entries(accounts)
    .map(([nickname, a]) => ({ nickname, kills: a.kills || 0 }))
    .sort((a, b) => b.kills - a.kills)
    .slice(0, 20);
}

function broadcast(msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const [id, p] of players) {
    if (id === exceptId) continue;
    if (p.ws.readyState === 1) p.ws.send(data);
  }
}
function sendTo(id, msg) {
  const p = players.get(id);
  if (p && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
}
function broadcastAll(msg) { broadcast(msg, null); }

function publicPlayer(p, id) {
  return { id, nickname: p.nickname, hero: p.hero, x: p.x, y: p.y, z: p.z, yaw: p.yaw, hp: p.hp, maxHp: p.maxHp, alive: p.alive };
}

/* =========================================================
   WEBSOCKET HANDLING
========================================================= */
wss.on("connection", (ws) => {
  let id = null;
  let nickname = null;

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }

    if (msg.type === "checkNickname") {
      const name = String(msg.nickname || "").trim().slice(0, 14);
      sendTo_ws(ws, { type: "nicknameStatus", isNew: !accounts[name] });
      return;
    }

    if (msg.type === "auth") {
      const name = String(msg.nickname || "").trim().slice(0, 14);
      const pw = String(msg.password || "");
      if (!name || !/^[0-9]{4}$/.test(pw)) {
        sendTo_ws(ws, { type: "authError", reason: "비밀번호는 숫자 4자리여야 합니다." });
        return;
      }
      const hash = hashPassword(pw);
      let isNew = false;
      if (!accounts[name]) {
        accounts[name] = { passHash: hash, kills: 0 };
        isNew = true;
        saveAccounts();
      } else if (accounts[name].passHash !== hash) {
        sendTo_ws(ws, { type: "authError", reason: "비밀번호가 일치하지 않습니다." });
        return;
      }
      nickname = name;
      sendTo_ws(ws, { type: "authOk", nickname: name, kills: accounts[name].kills || 0, isNew });
      return;
    }

    if (msg.type === "spawn") {
      if (!nickname) return;
      const heroKey = HERO_STATS[msg.hero] ? msg.hero : "aegis";
      const stats = HERO_STATS[heroKey];
      id = "p" + (nextPlayerId++);
      const [sx, sz] = randomArenaPoint();
      players.set(id, {
        ws, nickname, hero: heroKey,
        x: sx, y: 0, z: sz, yaw: 0,
        hp: stats.hp, maxHp: stats.hp, radius: stats.radius, alive: true
      });

      sendTo_ws(ws, {
        type: "world",
        selfId: id,
        self: publicPlayer(players.get(id), id),
        players: Array.from(players.entries()).filter(([pid]) => pid !== id).map(([pid, p]) => publicPlayer(p, pid)),
        bots: bots.map(b => ({ id: b.id, x: b.x, z: b.z, hp: b.hp, maxHp: b.maxHp, alive: b.alive })),
        leaderboard: leaderboardList()
      });
      broadcast({ type: "playerJoined", player: publicPlayer(players.get(id), id) }, id);
      return;
    }

    if (!id) return; // everything below requires an active in-world player

    if (msg.type === "state") {
      const p = players.get(id);
      if (!p || !p.alive) return;
      p.x = clampNum(msg.x); p.y = clampNum(msg.y); p.z = clampNum(msg.z); p.yaw = clampNum(msg.yaw);
      broadcast({ type: "state", id, x: p.x, y: p.y, z: p.z, yaw: p.yaw, airY: clampNum(msg.airY) }, id);
      return;
    }

    if (msg.type === "hit") {
      const attacker = players.get(id);
      if (!attacker || !attacker.alive) return;
      const dmg = Math.max(0, Math.min(200, Number(msg.damage) || 0));

      if (msg.targetType === "bot") {
        const bot = bots.find(b => b.id === msg.targetId);
        if (!bot || !bot.alive) return;
        bot.hp -= dmg;
        if (bot.hp <= 0) {
          bot.alive = false;
          broadcastAll({ type: "damage", targetType: "bot", targetId: bot.id, hp: 0, maxHp: bot.maxHp, dead: true, killerId: id, killerNickname: attacker.nickname });
          creditKill(attacker.nickname);
          setTimeout(() => respawnBot(bot), 4000);
        } else {
          broadcastAll({ type: "damage", targetType: "bot", targetId: bot.id, hp: bot.hp, maxHp: bot.maxHp, dead: false });
        }
        return;
      }

      if (msg.targetType === "player") {
        const target = players.get(msg.targetId);
        if (!target || !target.alive || msg.targetId === id) return;
        target.hp -= dmg;
        if (target.hp <= 0) {
          target.hp = 0;
          target.alive = false;
          broadcastAll({ type: "damage", targetType: "player", targetId: msg.targetId, hp: 0, maxHp: target.maxHp, dead: true, killerId: id, killerNickname: attacker.nickname });
          creditKill(attacker.nickname);
        } else {
          broadcastAll({ type: "damage", targetType: "player", targetId: msg.targetId, hp: target.hp, maxHp: target.maxHp, dead: false });
        }
        return;
      }
    }

    if (msg.type === "respawn") {
      const p = players.get(id);
      if (!p) return;
      const [sx, sz] = randomArenaPoint();
      p.x = sx; p.z = sz; p.hp = p.maxHp; p.alive = true;
      broadcastAll({ type: "playerRespawn", id, x: sx, z: sz, hp: p.hp, maxHp: p.maxHp });
      return;
    }

    if (msg.type === "fx") {
      broadcast({ type: "fx", id, kind: msg.kind, x: msg.x, y: msg.y, z: msg.z, dx: msg.dx, dy: msg.dy, dz: msg.dz, tx: msg.tx, ty: msg.ty, tz: msg.tz, hero: msg.hero }, id);
      return;
    }
  });

  ws.on("close", () => {
    if (id) {
      players.delete(id);
      broadcastAll({ type: "playerLeft", id });
    }
  });

  function sendTo_ws(sock, obj) {
    if (sock.readyState === 1) sock.send(JSON.stringify(obj));
  }
});

function clampNum(n) {
  n = Number(n);
  if (!isFinite(n)) return 0;
  return Math.max(-2000, Math.min(2000, n));
}

function creditKill(nickname) {
  if (!accounts[nickname]) accounts[nickname] = { passHash: "", kills: 0 };
  accounts[nickname].kills = (accounts[nickname].kills || 0) + 1;
  saveAccounts();
  broadcastAll({ type: "leaderboard", list: leaderboardList() });
}

function respawnBot(bot) {
  const [x, z] = randomArenaPoint();
  bot.x = x; bot.z = z; bot.targetX = x; bot.targetZ = z;
  bot.hp = bot.maxHp; bot.alive = true; bot.engaging = false;
  broadcastAll({ type: "botRespawn", id: bot.id, x, z, hp: bot.hp, maxHp: bot.maxHp });
}

/* =========================================================
   SERVER-AUTHORITATIVE BOT AI LOOP
========================================================= */
const BOT_SPEED = 2.4;
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.2, (now - lastTick) / 1000);
  lastTick = now;

  const livingPlayers = Array.from(players.entries()).filter(([, p]) => p.alive);

  for (const bot of bots) {
    if (!bot.alive) continue;

    let nearest = null, nearestDist = Infinity;
    for (const [pid, p] of livingPlayers) {
      const d = Math.hypot(p.x - bot.x, p.z - bot.z);
      if (d < nearestDist) { nearestDist = d; nearest = { pid, p, d }; }
    }

    if (nearest && nearest.d < 13 && hasLOS(bot.x, bot.z, nearest.p.x, nearest.p.z)) {
      bot.engaging = true;
      if (now - bot.lastShot > 1300) {
        bot.lastShot = now;
        const dmg = 6 + Math.random() * 8;
        const target = players.get(nearest.pid);
        if (target && target.alive) {
          target.hp -= dmg;
          if (target.hp <= 0) {
            target.hp = 0; target.alive = false;
            broadcastAll({ type: "damage", targetType: "player", targetId: nearest.pid, hp: 0, maxHp: target.maxHp, dead: true, killerId: bot.id, killerNickname: "로봇" });
          } else {
            broadcastAll({ type: "damage", targetType: "player", targetId: nearest.pid, hp: target.hp, maxHp: target.maxHp, dead: false });
          }
          broadcastAll({ type: "fx", id: bot.id, kind: "botFire", x: bot.x, y: 1, z: bot.z, tx: nearest.p.x, ty: 1, tz: nearest.p.z });
        }
      }
    } else {
      bot.engaging = false;
      const dx = bot.targetX - bot.x, dz = bot.targetZ - bot.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.4 || (now - bot.stuckSince > 4000 && bot.stuckSince > 0)) {
        const [nx, nz] = randomArenaPoint();
        bot.targetX = nx; bot.targetZ = nz;
        bot.stuckSince = now;
      } else {
        if (bot.stuckSince === 0) bot.stuckSince = now;
        const nx = dx / dist, nz = dz / dist;
        const stepX = nx * BOT_SPEED * dt, stepZ = nz * BOT_SPEED * dt;
        if (!MAP.collidesAt(bot.x + stepX, bot.z, 0.4, MAP.WALLS)) bot.x += stepX;
        if (!MAP.collidesAt(bot.x, bot.z + stepZ, 0.4, MAP.WALLS)) bot.z += stepZ;
      }
    }
  }

  broadcastAll({
    type: "botState",
    bots: bots.map(b => ({ id: b.id, x: b.x, z: b.z, hp: b.hp, alive: b.alive, engaging: b.engaging }))
  });
}, 100);

server.listen(PORT, () => {
  console.log(`HERO MAZE server listening on http://localhost:${PORT}`);
});
