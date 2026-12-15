import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const PORT = 18099, B = `http://localhost:${PORT}`;
let proc;
const j = async (p, { token, ...o } = {}) => { const r = await fetch(B + p, { ...o, headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) } }); return { s: r.status, b: await r.json() }; };
const login = async (email, password) => (await j('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })).b.data.token;
const post = (p, token, body) => j(p, { method: 'POST', token, body: JSON.stringify(body) });

before(async () => {
  proc = spawn('node', ['src/server.js'], { env: { ...process.env, PORT, ANTHROPIC_API_KEY: '', DATABASE_PATH: path.join(os.tmpdir(), `t-${Date.now()}.db`) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(B + '/health')).ok) return; } catch { /* retry */ } await new Promise((r) => setTimeout(r, 200)); }
  throw new Error('server did not start');
});
after(() => proc.kill());

test('login rejects bad password, accepts good', async () => {
  assert.equal((await post('/api/auth/login', null, { email: 'admin@boat-demo.com', password: 'nope' })).s, 401);
  assert.ok(await login('admin@boat-demo.com', 'Admin@123'));
});
test('RBAC: viewer cannot read sales or delete; manager cannot delete; admin can', async () => {
  const v = await login('viewer@boat-demo.com', 'Viewer@123'), m = await login('manager@boat-demo.com', 'Manager@123'), a = await login('admin@boat-demo.com', 'Admin@123');
  assert.equal((await j('/api/sales/summary', { token: v })).s, 403);
  assert.equal((await j('/api/products/BT-AD141', { token: m, method: 'DELETE' })).s, 403);
  assert.equal((await post('/api/products', a, { sku: 'BT-T1', name: 'Test item', category: 'Accessories', price: 99, stock: 5 })).b.ok, true);
  assert.equal((await j('/api/products/BT-T1', { token: a, method: 'DELETE' })).s, 200);
});
test('prompt CRUD + dashboard through rule engine', async () => {
  const a = await login('admin@boat-demo.com', 'Admin@123');
  const r = await post('/api/prompt', a, { prompt: 'build a sales dashboard for 14 days' });
  assert.ok(r.b.data.dashboard.widgets.length >= 4);
  const s = await post('/api/prompt', a, { prompt: 'restock 5 units of BT-AD141' });
  assert.match(s.b.data.message, /stock/i);
});
test('viewer dashboard hides sales widgets (RBAC inside metrics)', async () => {
  const v = await login('viewer@boat-demo.com', 'Viewer@123');
  const d = (await j('/api/dashboard', { token: v })).b.data;
  assert.ok(d.widgets.every((w) => !['sales_kpis', 'revenue_trend'].includes(w.id)) && d.skipped.length > 0);
});
test('agent API key: catalog ok, write blocked for read-only agent, tools filtered', async () => {
  const ro = 'agt_demo_boat_inventory_viewer_key';
  assert.equal((await j('/api/agent/catalog?limit=1', { token: ro })).s, 200);
  assert.equal((await j('/api/agent/inventory/BT-AD141', { token: ro, method: 'PATCH', body: JSON.stringify({ delta: 1 }) })).s, 403);
  assert.deepEqual((await j('/api/agent/tools', { token: ro })).b.data.tools.map((t) => t.name).sort(), ['build_dashboard', 'get_product', 'list_products']);
  assert.equal((await j('/api/agent/catalog', { token: 'agt_forged' })).s, 401);
});
test('agent client-credentials flow', async () => {
  const t = await post('/api/agent/auth/token', null, { client_id: 'agent_demo_manager', client_secret: 'sec_demo_manager_secret' });
  assert.equal(t.b.token_type, 'Bearer');
  assert.equal((await j('/api/agent/inventory?limit=1', { token: t.b.access_token })).s, 200);
});
