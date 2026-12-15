import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';
import { can } from './rbac.js';
import { audit } from './services.js';

export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const rand = (n) => crypto.randomBytes(n).toString('hex');
export const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const ISS = 'boat-inventory';

export const signToken = (p, ttl) => jwt.sign({ sub: String(p.id), typ: p.type, role: p.role, name: p.name }, config.jwtSecret, { expiresIn: ttl, issuer: ISS });

export function authenticate(req, res, next) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : String(req.headers['x-api-key'] || '');
  const fail = (m = 'Invalid or expired credentials') => res.status(401).json({ ok: false, error: m });
  if (!t) return fail('Missing credentials: send Authorization: Bearer <token|api-key>');
  try {
    if (t.startsWith('agt_')) {
      const a = db.prepare('SELECT * FROM agents WHERE key_hash = ? AND active = 1').get(sha256(t));
      if (!a) return fail();
      db.prepare("UPDATE agents SET last_used_at = datetime('now') WHERE id = ?").run(a.id);
      req.principal = { type: 'agent', id: a.id, name: a.name, role: a.role };
    } else {
      const c = jwt.verify(t, config.jwtSecret, { issuer: ISS });
      // Role is always re-read from the DB so revocations / role changes apply immediately.
      if (c.typ === 'agent') {
        const a = db.prepare('SELECT * FROM agents WHERE id = ? AND active = 1').get(Number(c.sub));
        if (!a) return fail();
        req.principal = { type: 'agent', id: a.id, name: a.name, role: a.role };
      } else {
        const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(Number(c.sub));
        if (!u) return fail();
        req.principal = { type: 'user', id: u.id, name: u.name, role: u.role, email: u.email };
      }
    }
    next();
  } catch { fail(); }
}

export const ctxOf = (req) => ({
  actor: { type: req.principal.type, name: req.principal.name },
  role: req.principal.role,
  source: req.headers['x-client'] === 'mcp' ? 'mcp' : req.principal.type === 'agent' ? 'agent-api' : 'ui',
});

export const requirePerm = (perm) => (req, res, next) => {
  if (can(req.principal.role, perm)) return next();
  audit(ctxOf(req), 'access.denied', `${req.method} ${req.originalUrl.split('?')[0]} needs ${perm}`);
  res.status(403).json({ ok: false, error: `Forbidden: role '${req.principal.role}' lacks '${perm}'` });
};

export function createAgent(name, role) {
  const client_id = 'agent_' + rand(6), client_secret = 'sec_' + rand(20), api_key = 'agt_' + rand(20);
  const r = db.prepare('INSERT INTO agents(name,client_id,secret_hash,key_hash,role) VALUES(?,?,?,?,?)').run(name, client_id, sha256(client_secret), sha256(api_key), role);
  return { id: Number(r.lastInsertRowid), name, role, client_id, client_secret, api_key };
}
