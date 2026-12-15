import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { z, ZodError } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { db } from './db.js';
import { ROLES, can } from './rbac.js';
import { authenticate, requirePerm, ctxOf, signToken, createAgent, sha256, safeEq } from './auth.js';
import * as svc from './services.js';
import { HttpError } from './services.js';
import { TOOLS, toolsFor, runTool } from './tools.js';
import { handlePrompt } from './prompt.js';
import { parseUpload, buildFile, MIME } from './files.js';
import { seedIfEmpty } from './seed.js';

seedIfEmpty();
const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  fontSrc: ["'self'", 'https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'https:'], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"] } } }));
app.use(cors({ origin: config.corsOrigins.includes('*') ? true : config.corsOrigins, allowedHeaders: ['Authorization', 'Content-Type', 'X-API-Key', 'X-Client'], exposedHeaders: ['Content-Disposition'] }));
app.use(express.json({ limit: '256kb' }));

const key = (req) => (req.headers.authorization ? 'a:' + sha256(req.headers.authorization).slice(0, 16) : ipKeyGenerator(req.ip));
const limiter = (windowMs, limit, message) => rateLimit({ windowMs, limit, keyGenerator: key, standardHeaders: 'draft-7', legacyHeaders: false, handler: (_q, res) => res.status(429).json({ ok: false, error: message }) });
const loginLimiter = rateLimit({ windowMs: 15 * 60e3, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, handler: (_q, res) => res.status(429).json({ ok: false, error: 'Too many login attempts. Try again in 15 minutes.' }) });
app.use('/api', limiter(60e3, 600, 'Rate limit exceeded (600 requests/min).'));

const ok = (res, data, extra = {}) => res.json({ ok: true, data, ...extra });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const base = (req) => `${req.protocol}://${req.get('host')}`;

app.get('/health', (_q, res) => res.json({ ok: true, service: 'boat-inventory-api', products: db.prepare('SELECT COUNT(*) n FROM products').get().n, llm: config.anthropicKey ? 'claude' : 'rules-fallback' }));

/* ---------------- Human auth ---------------- */
const DUMMY = bcrypt.hashSync('not-a-real-password', 10);
app.post('/api/auth/login', loginLimiter, (req, res) => {
  const { email, password } = z.object({ email: z.string().email().max(120), password: z.string().min(1).max(200) }).parse(req.body);
  const u = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(email.toLowerCase());
  const good = bcrypt.compareSync(password, u ? u.password_hash : DUMMY);
  const ctx = { actor: { type: 'user', name: email.toLowerCase() }, source: 'ui' };
  if (!u || !good) { svc.audit(ctx, 'login.failed', email); throw new HttpError(401, 'Invalid email or password'); }
  svc.audit({ ...ctx, actor: { type: 'user', name: u.name } }, 'login', u.role);
  ok(res, { token: signToken({ id: u.id, type: 'user', role: u.role, name: u.name }, '8h'), user: { id: u.id, name: u.name, email: u.email, role: u.role, perms: ROLES[u.role] } });
});
app.get('/api/auth/me', authenticate, (req, res) => ok(res, { ...req.principal, perms: ROLES[req.principal.role] }));

/* ---------------- Agent auth ---------------- */
app.post('/api/agent/auth/token', loginLimiter, (req, res) => {
  const { client_id, client_secret } = z.object({ client_id: z.string().max(80), client_secret: z.string().max(200) }).parse(req.body);
  const a = db.prepare('SELECT * FROM agents WHERE client_id = ? AND active = 1').get(client_id);
  if (!a || !safeEq(a.secret_hash, sha256(client_secret))) { svc.audit({ actor: { type: 'agent', name: client_id }, source: 'agent-api' }, 'login.failed', client_id); throw new HttpError(401, 'Invalid client_id or client_secret'); }
  svc.audit({ actor: { type: 'agent', name: a.name }, source: 'agent-api' }, 'login', a.role);
  res.json({ ok: true, access_token: signToken({ id: a.id, type: 'agent', role: a.role, name: a.name }, '1h'), token_type: 'Bearer', expires_in: 3600, role: a.role, scopes: ROLES[a.role] });
});

/* ---------------- Products ---------------- */
const P = authenticate;
app.get('/api/products', P, requirePerm('products:read'), (req, res) => ok(res, svc.listProducts({ ...req.query, low_stock: req.query.low_stock })));
app.get('/api/categories', P, requirePerm('products:read'), (_q, res) => ok(res, svc.categories()));
app.get('/api/products/:sku', P, requirePerm('products:read'), (req, res) => ok(res, svc.getProduct(req.params.sku)));
app.post('/api/products', P, requirePerm('products:write'), (req, res) => res.status(201).json({ ok: true, data: svc.createProduct(req.body, ctxOf(req)) }));
app.put('/api/products/:sku', P, requirePerm('products:write'), (req, res) => ok(res, svc.updateProduct(req.params.sku, req.body, ctxOf(req))));
app.delete('/api/products/:sku', P, requirePerm('products:delete'), (req, res) => ok(res, svc.deleteProduct(req.params.sku, ctxOf(req))));
app.post('/api/products/:sku/adjust', P, requirePerm('inventory:adjust'), (req, res) => ok(res, svc.adjustStock({ sku: req.params.sku, ...req.body }, ctxOf(req))));

/* ---------------- Sales & dashboards ---------------- */
app.get('/api/sales', P, requirePerm('sales:read'), (req, res) => ok(res, svc.listSales(req.query)));
app.get('/api/sales/summary', P, requirePerm('sales:read'), (req, res) => ok(res, svc.salesSummary(req.query)));
app.get('/api/dashboard', P, requirePerm('dashboard:read'), (req, res) => {
  const metrics = req.query.metrics ? String(req.query.metrics).split(',').map((s) => s.trim()) : undefined;
  ok(res, svc.buildDashboard({ title: req.query.title || 'Overview', metrics, days: req.query.days }, req.principal.role));
});

/* ---------------- Excel / CSV ---------------- */
const dataset = (v) => { if (!['products', 'sales'].includes(v)) throw new HttpError(400, "dataset must be 'products' or 'sales'"); return v; };
app.get('/api/export/:file', P, requirePerm('data:export'), async (req, res) => {
  const [ds, fmt] = req.params.file.split('.');
  if (!['xlsx', 'csv'].includes(fmt)) throw new HttpError(400, 'Use .xlsx or .csv');
  const buf = await buildFile(dataset(ds), fmt);
  svc.audit(ctxOf(req), 'export', `${ds}.${fmt}`);
  res.set({ 'Content-Type': MIME[fmt], 'Content-Disposition': `attachment; filename="boat-${ds}-${new Date().toISOString().slice(0, 10)}.${fmt}"` }).send(buf);
});
app.get('/api/import/template/:file', P, requirePerm('data:import'), async (req, res) => {
  const [ds, fmt] = req.params.file.split('.');
  if (!['xlsx', 'csv'].includes(fmt)) throw new HttpError(400, 'Use .xlsx or .csv');
  res.set({ 'Content-Type': MIME[fmt], 'Content-Disposition': `attachment; filename="${dataset(ds)}-template.${fmt}"` }).send(await buildFile(ds, fmt, { template: true }));
});
app.post('/api/import/:dataset', P, requirePerm('data:import'), upload.single('file'), async (req, res) => {
  const ds = dataset(req.params.dataset);
  const rows = await parseUpload(req.file);
  ok(res, ds === 'products' ? svc.importProducts(rows, ctxOf(req)) : svc.importSales(rows, ctxOf(req)));
});

/* ---------------- Prompt interface ---------------- */
app.post('/api/prompt', limiter(60e3, 30, 'Prompt rate limit: 30/min.'), P, requirePerm('prompt:use'), async (req, res) => {
  const { prompt, history } = z.object({ prompt: z.string().trim().min(1).max(1000), history: z.array(z.any()).max(20).optional() }).parse(req.body);
  ok(res, await handlePrompt(prompt, history, ctxOf(req)));
});

/* ---------------- Admin: users, agents, audit ---------------- */
const roleEnum = z.enum(Object.keys(ROLES));
app.get('/api/users', P, requirePerm('users:manage'), (_q, res) => ok(res, db.prepare('SELECT id,email,name,role,active,created_at FROM users ORDER BY id').all()));
app.post('/api/users', P, requirePerm('users:manage'), (req, res) => {
  const d = z.object({ email: z.string().email().max(120), name: z.string().trim().min(2).max(80), role: roleEnum, password: z.string().min(8).max(100) }).parse(req.body);
  try { db.prepare('INSERT INTO users(email,name,role,password_hash) VALUES(?,?,?,?)').run(d.email.toLowerCase(), d.name, d.role, bcrypt.hashSync(d.password, 10)); } catch { throw new HttpError(409, 'Email already exists'); }
  svc.audit(ctxOf(req), 'user.create', `${d.email} as ${d.role}`);
  res.status(201).json({ ok: true, data: { email: d.email, role: d.role } });
});
app.patch('/api/users/:id', P, requirePerm('users:manage'), (req, res) => {
  const d = z.object({ role: roleEnum.optional(), active: z.boolean().optional() }).parse(req.body);
  const id = Number(req.params.id);
  if (id === req.principal.id && req.principal.type === 'user') throw new HttpError(400, 'You cannot change your own role or status');
  if (d.role) db.prepare('UPDATE users SET role=? WHERE id=?').run(d.role, id);
  if (d.active !== undefined) db.prepare('UPDATE users SET active=? WHERE id=?').run(d.active ? 1 : 0, id);
  svc.audit(ctxOf(req), 'user.update', { id, ...d });
  ok(res, { id, ...d });
});
app.get('/api/agents', P, requirePerm('agents:manage'), (_q, res) => ok(res, db.prepare('SELECT id,name,client_id,role,active,last_used_at,created_at FROM agents ORDER BY id').all()));
app.post('/api/agents', P, requirePerm('agents:manage'), (req, res) => {
  const d = z.object({ name: z.string().trim().min(2).max(80), role: roleEnum }).parse(req.body);
  const a = createAgent(d.name, d.role);
  svc.audit(ctxOf(req), 'agent.create', `${d.name} as ${d.role}`);
  res.status(201).json({ ok: true, data: a, note: 'client_secret and api_key are shown once. Store them securely.' });
});
app.delete('/api/agents/:id', P, requirePerm('agents:manage'), (req, res) => {
  db.prepare('UPDATE agents SET active=0 WHERE id=?').run(Number(req.params.id));
  svc.audit(ctxOf(req), 'agent.revoke', req.params.id);
  ok(res, { revoked: Number(req.params.id) });
});
app.get('/api/audit', P, requirePerm('audit:read'), (req, res) => ok(res, db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(Math.min(Number(req.query.limit) || 100, 500))));

/* ---------------- Agent-ready JSON layer ---------------- */
const A = '/api/agent';
app.get(`${A}/tools`, P, (req, res) => ok(res, { role: req.principal.role, tools: toolsFor(req.principal.role).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }));
app.post(`${A}/tools/:name`, P, (req, res) => ok(res, runTool(req.params.name, req.body?.arguments ?? {}, ctxOf(req))));
app.get(`${A}/catalog`, P, requirePerm('products:read'), (req, res) => {
  const r = svc.listProducts(req.query);
  ok(res, { items: r.items.map((p) => ({ sku: p.sku, name: p.name, category: p.category, price: p.price, currency: 'INR', status: p.status, in_stock: p.stock > 0, url: `${base(req)}${A}/catalog/${p.sku}` })), total: r.total }, { meta: { limit: r.limit, offset: r.offset } });
});
app.get(`${A}/catalog/:sku`, P, requirePerm('products:read'), (req, res) => ok(res, { ...svc.getProduct(req.params.sku), currency: 'INR' }));
app.get(`${A}/inventory`, P, requirePerm('products:read'), (req, res) => {
  const r = svc.listProducts({ ...req.query, limit: req.query.limit || 200 });
  ok(res, { items: r.items.map((p) => ({ sku: p.sku, name: p.name, stock: p.stock, reorder_level: p.reorder_level, stock_status: p.stock === 0 ? 'out_of_stock' : p.stock <= p.reorder_level ? 'low' : 'healthy' })), total: r.total });
});
app.patch(`${A}/inventory/:sku`, P, requirePerm('inventory:adjust'), (req, res) => ok(res, svc.adjustStock({ sku: req.params.sku, ...req.body }, ctxOf(req))));
app.get(`${A}/sales/summary`, P, requirePerm('sales:read'), (req, res) => ok(res, svc.salesSummary(req.query)));
app.get(`${A}/dashboard`, P, requirePerm('dashboard:read'), (req, res) => ok(res, svc.buildDashboard({ title: 'Agent dashboard', metrics: req.query.metrics ? String(req.query.metrics).split(',') : undefined, days: req.query.days }, req.principal.role)));

const manifest = (req) => ({
  name: `${config.brand.name} inventory (agent interface)`, description: 'JSON-first inventory, catalog and sales API for AI agents. Human admin UI lives at /.',
  auth: { type: 'bearer', token_endpoint: `${base(req)}${A}/auth/token`, grant: 'client_credentials (client_id + client_secret) or long-lived API key (agt_...) as Bearer / X-API-Key', rbac_roles: Object.keys(ROLES) },
  endpoints: { tools: `${base(req)}${A}/tools`, catalog: `${base(req)}${A}/catalog`, inventory: `${base(req)}${A}/inventory`, sales_summary: `${base(req)}${A}/sales/summary`, dashboard: `${base(req)}${A}/dashboard`, openapi: `${base(req)}${A}/openapi.json` },
  mcp: { transport: 'streamable-http', url: config.mcpPublicUrl || null, auth: 'Authorization: Bearer <agent api key or token>' },
});
app.get('/.well-known/agent.json', (req, res) => res.json(manifest(req)));
app.get('/agent', (req, res) => req.accepts(['json', 'html']) === 'json' ? res.json(manifest(req)) : res.type('html').send(`<!doctype html><meta charset=utf-8><title>Agent interface</title><body style="font:16px system-ui;max-width:720px;margin:40px auto;padding:0 16px"><h1>Agent interface</h1><p>This is the machine-readable face of the ${config.brand.name} inventory system.</p><pre style="background:#f4f4f6;padding:12px;overflow:auto">${JSON.stringify(manifest(req), null, 2).replace(/</g, '&lt;')}</pre></body>`));
app.get('/llms.txt', (req, res) => res.type('text/plain').send(`# ${config.brand.name} inventory\n> JSON API for AI agents. Auth: POST ${base(req)}${A}/auth/token {client_id, client_secret} or send an API key as 'Authorization: Bearer agt_...'.\n\n- [Tool list](${base(req)}${A}/tools): tools your role may call\n- [Catalog](${base(req)}${A}/catalog)\n- [Inventory](${base(req)}${A}/inventory)\n- [Sales summary](${base(req)}${A}/sales/summary)\n- [OpenAPI](${base(req)}${A}/openapi.json)\n- [Manifest](${base(req)}/.well-known/agent.json)\n`));
app.get(`${A}/openapi.json`, (req, res) => {
  const op = (summary, extra = {}) => ({ summary, security: [{ bearer: [] }], responses: { 200: { description: 'JSON envelope {ok, data}' }, 401: { description: 'Unauthenticated' }, 403: { description: 'Role lacks permission' } }, ...extra });
  res.json({ openapi: '3.0.3', info: { title: 'Agent inventory API', version: '1.0.0' }, servers: [{ url: base(req) }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    paths: { [`${A}/auth/token`]: { post: { summary: 'Exchange client credentials for a 1h bearer token', requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['client_id', 'client_secret'], properties: { client_id: { type: 'string' }, client_secret: { type: 'string' } } } } } }, responses: { 200: { description: 'Token' } } } },
      [`${A}/tools`]: { get: op('List tools for the caller role') }, [`${A}/tools/{name}`]: { post: op('Execute a tool with {arguments}') },
      [`${A}/catalog`]: { get: op('Catalog (search, category, limit, offset)') }, [`${A}/catalog/{sku}`]: { get: op('Product detail') },
      [`${A}/inventory`]: { get: op('Stock levels (low_stock=true)') }, [`${A}/inventory/{sku}`]: { patch: op('Adjust stock: {delta, reason}') },
      [`${A}/sales/summary`]: { get: op('Sales summary (days, group_by)') }, [`${A}/dashboard`]: { get: op('Dashboard JSON (metrics, days)') } } });
});

/* ---------------- Frontend + errors ---------------- */
app.use(express.static(path.resolve(here, '../../frontend'), { maxAge: '5m' }));
app.use('/api', (_q, res) => res.status(404).json({ ok: false, error: 'Not found' }));
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message });
  if (err instanceof ZodError) return res.status(400).json({ ok: false, error: err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') });
  if (err instanceof multer.MulterError) return res.status(400).json({ ok: false, error: `Upload error: ${err.message}` });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
  console.error(err);
  res.status(500).json({ ok: false, error: 'Internal server error' });
});

app.listen(config.port, () => console.log(`API + admin UI on :${config.port} (prompt mode: ${config.anthropicKey ? 'claude' : 'rules'})`));
