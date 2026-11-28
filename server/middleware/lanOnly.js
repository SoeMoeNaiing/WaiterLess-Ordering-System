export function isLanIp(rawIp, prefix = '') {
if (!rawIp || typeof rawIp !== 'string') return false;

const ip = rawIp.replace(/^::ffff:/, '').trim();
if (ip === '127.0.0.1' || ip === '::1') return true;

if (prefix && ip.startsWith(prefix)) return true;
if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;

const m = /^172\.(\d+)\./.exec(ip);
if (m) {
const second = Number(m[1]);
if (second >= 16 && second <= 31) return true;
}

return false;
}

export function lanOnly(prefix = '') {
return function (req, res, next) {
const ip = req.socket?.remoteAddress || req.ip || '';
if (!isLanIp(ip, prefix)) {
  return res.status(403).json({ error: 'Forbidden: not on LAN' });
}
next();
};
}
