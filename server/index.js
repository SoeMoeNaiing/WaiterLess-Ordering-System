import 'dotenv/config';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { createApp } from './app.js';
import { createDb } from './db.js';
import { attachSocketIO } from './sockets/index.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = resolve(process.env.DB_PATH || './data/restaurant.db');

function isPrivateIpv4(addr) {
if (addr.startsWith('192.168.') || addr.startsWith('10.')) return true;
const m = /^172\.(\d+)\./.exec(addr);
if (m) {
const second = Number(m[1]);
return second >= 16 && second <= 31;
}
return false;
}

function findLanIp() {
const nets = networkInterfaces();
const virtualIf = /^(docker|br-|veth|virbr|vmnet|vboxnet|lo|tun|tap|wg)/i;
let fallback = null;

for (const name of Object.keys(nets)) {
const isVirtual = virtualIf.test(name);
for (const net of nets[name] || []) {
  if (net.family !== 'IPv4' || net.internal) continue;
  if (!isPrivateIpv4(net.address)) continue;
  if (!isVirtual) return net.address;
  if (!fallback) fallback = net.address;
}
}
return fallback || '127.0.0.1';
}

function syncEnvLanIp(ip) {
try {
const envPath = resolve('.env');
let content = '';
try { content = readFileSync(envPath, 'utf8'); } catch {}
const parts = ip.split('.');
const prefix = parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.` : '192.168.';
const lines = content ? content.split(/\r?\n/) : [];
const setKey = (key, val) => {
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) lines[idx] = `${key}=${val}`;
  else lines.push(`${key}=${val}`);
};
setKey('LAN_IP', ip);
setKey('LAN_PREFIX', prefix);
    setKey('PUBLIC_BASE_URL', `http://${ip}:${process.env.PORT || 3000}`);
writeFileSync(envPath, lines.filter((l, i, arr) => l !== '' || i < arr.length - 1).join('\n') + '\n', 'utf8');
} catch (err) {
console.warn('[env] could not sync LAN_IP:', err.message);
}
}

mkdirSync(dirname(DB_PATH), { recursive: true });

console.log(`[boot] opening database at ${DB_PATH}`);
const db = createDb(DB_PATH);

const app = createApp({ db });
const httpServer = createServer(app);
const io = attachSocketIO(httpServer, { db });

app.locals.io = io;
app.locals.db = db;

httpServer.listen(PORT, HOST, () => {
const ip = findLanIp();
syncEnvLanIp(ip);
console.log('Server running:');
console.log(`  Local:   http://localhost:${PORT}`);
console.log(`  Network: http://${ip}:${PORT}`);
console.log(`  Health:  http://${ip}:${PORT}/health`);
console.log(`  Socket:  ws://${ip}:${PORT}/socket.io/`);
});
