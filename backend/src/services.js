import { z } from 'zod';
import { db } from './db.js';
import { can } from './rbac.js';

export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

const fmt = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
export const nowStr = () => fmt(new Date());
const since = (days) => fmt(new Date(Date.now() - days * 864e5));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clampDays = (d) => Math.min(Math.max(Math.trunc(Number(d)) || 30, 1), 730);

export function audit(ctx, action, detail) {
  db.prepare('INSERT INTO audit_log(actor_type,actor,action,detail,source) VALUES(?,?,?,?,?)')
    .run(ctx.actor.type, ctx.actor.name, action, typeof detail === 'string' ? detail : JSON.stringify(detail), ctx.source || 'api');
}

function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  return r.data;
}

/* ---------------- Products ---------------- */
const STATUS = ['active', 'draft', 'archived'];
const str = (min, max) => z.string().trim().min(min).max(max);
export const ProductInput = z.object({
  sku: str(2, 40).transform((s) => s.toUpperCase()),
  name: str(2, 200), category: str(2, 80),
  description: z.string().max(2000).default(''),
  price: z.coerce.number().min(0), cost: z.coerce.number().min(0).default(0),
  stock: z.coerce.number().int().min(0).default(0), reorder_level: z.coerce.number().int().min(0).default(10),
  status: z.enum(STATUS).default('active'),
  image_url: z.string().max(500).default(''), source_url: z.string().max(500).default(''),
});
// Patch schema is written without defaults so omitted fields are never overwritten.
export const ProductPatch = z.object({
  name: str(2, 200), category: str(2, 80), description: z.string().max(2000),
  price: z.coerce.number().min(0), cost: z.coerce.number().min(0),
  stock: z.coerce.number().int().min(0), reorder_level: z.coerce.number().int().min(0),
  status: z.enum(STATUS), image_url: z.string().max(500), source_url: z.string().max(500),
}).partial();
const COLS = ['sku', 'name', 'category', 'description', 'price', 'cost', 'stock', 'reorder_level', 'status', 'image_url', 'source_url'];
const insertSql = () => `INSERT INTO products(${COLS.join(',')}) VALUES(${COLS.map((c) => '@' + c).join(',')})`;

const flag = (v) => v === true || v === 'true' || v === '1' || v === 1;
export function listProducts({ search, category, status, low_stock, limit = 50, offset = 0, sort = 'name' } = {}) {
  const w = [], a = [];
  if (search) { w.push('(name LIKE ? OR sku LIKE ? OR category LIKE ?)'); const s = `%${String(search).slice(0, 80)}%`; a.push(s, s, s); }
  if (category) { w.push('category = ? COLLATE NOCASE'); a.push(category); }
  if (status) { w.push('status = ?'); a.push(status); }
  if (flag(low_stock)) w.push('stock <= reorder_level');
  const where = w.length ? 'WHERE ' + w.join(' AND ') : '';
  const sorts = { name: 'name', price: 'price DESC', stock: 'stock ASC', sku: 'sku', updated: 'updated_at DESC' };
  limit = Math.min(Math.max(Math.trunc(+limit) || 50, 1), 500); offset = Math.max(Math.trunc(+offset) || 0, 0);
  const total = db.prepare(`SELECT COUNT(*) n FROM products ${where}`).get(...a).n;
  const items = db.prepare(`SELECT * FROM products ${where} ORDER BY ${sorts[sort] || 'name'} LIMIT ? OFFSET ?`).all(...a, limit, offset);
  return { items, total, limit, offset };
}
export function getProduct(sku) {
  const p = db.prepare('SELECT * FROM products WHERE sku = ?').get(String(sku || '').trim());
  if (!p) throw new HttpError(404, `Product '${sku}' not found`);
  return p;
}
export const categories = () => db.prepare('SELECT category, COUNT(*) products FROM products GROUP BY category ORDER BY category').all();

export function createProduct(input, ctx) {
  const d = parse(ProductInput, input);
  if (db.prepare('SELECT 1 FROM products WHERE sku = ?').get(d.sku)) throw new HttpError(409, `SKU '${d.sku}' already exists`);
  db.prepare(insertSql()).run(d);
  audit(ctx, 'product.create', { sku: d.sku, name: d.name });
  return getProduct(d.sku);
}
export function updateProduct(sku, patch, ctx) {
  const cur = getProduct(sku);
  const d = parse(ProductPatch, patch || {});
  const keys = Object.keys(d).filter((k) => d[k] !== undefined);
  if (!keys.length) throw new HttpError(400, 'No valid fields to update');
  db.prepare(`UPDATE products SET ${keys.map((k) => `${k}=@${k}`).join(',')}, updated_at=datetime('now') WHERE id=@id`).run({ ...d, id: cur.id });
  audit(ctx, 'product.update', { sku: cur.sku, changes: d });
  return getProduct(cur.sku);
}
export function deleteProduct(sku, ctx) {
  const cur = getProduct(sku);
  db.prepare('DELETE FROM products WHERE id = ?').run(cur.id);
  audit(ctx, 'product.delete', { sku: cur.sku, name: cur.name });
  return { deleted: cur.sku, name: cur.name };
}
export function adjustStock({ sku, delta, reason = '' }, ctx) {
  const dl = parse(z.object({ delta: z.coerce.number().int().refine((n) => n !== 0, 'delta must be non-zero') }), { delta });
  const cur = getProduct(sku);
  const next = cur.stock + dl.delta;
  if (next < 0) throw new HttpError(400, `Cannot remove ${-dl.delta}: only ${cur.stock} in stock for ${cur.sku}`);
  db.prepare("UPDATE products SET stock=?, updated_at=datetime('now') WHERE id=?").run(next, cur.id);
  audit(ctx, 'stock.adjust', { sku: cur.sku, from: cur.stock, to: next, delta: dl.delta, reason: String(reason).slice(0, 200) });
  return { sku: cur.sku, name: cur.name, previous_stock: cur.stock, stock: next, delta: dl.delta, low_stock: next <= cur.reorder_level };
}

/* ---------------- Sales ---------------- */
const GROUPS = { category: "COALESCE(p.category,'Unknown')", product: 'COALESCE(p.name,s.sku)', channel: 's.channel', city: "COALESCE(NULLIF(s.city,''),'Unknown')", day: 'date(s.sold_at)' };
export function salesSummary({ days = 30, group_by = 'category', limit = 20 } = {}) {
  const g = GROUPS[group_by];
  if (!g) throw new HttpError(400, `group_by must be one of: ${Object.keys(GROUPS).join(', ')}`);
  days = clampDays(days);
  const s = since(days);
  const rows = db.prepare(`SELECT ${g} AS label, SUM(s.qty) units, ROUND(SUM(s.revenue),2) revenue FROM sales s LEFT JOIN products p ON p.sku=s.sku WHERE s.sold_at>=? GROUP BY label ORDER BY ${group_by === 'day' ? 'label' : 'revenue DESC'} LIMIT ?`).all(s, Math.min(Math.trunc(+limit) || 20, 400));
  const t = db.prepare('SELECT COALESCE(SUM(revenue),0) revenue, COALESCE(SUM(qty),0) units FROM sales WHERE sold_at>=?').get(s);
  return { days, group_by, total_revenue: r2(t.revenue), total_units: t.units, rows };
}
export const listSales = ({ limit = 100, offset = 0 } = {}) => ({
  items: db.prepare('SELECT s.*, p.name product FROM sales s LEFT JOIN products p ON p.sku=s.sku ORDER BY s.sold_at DESC, s.id DESC LIMIT ? OFFSET ?').all(Math.min(Math.trunc(+limit) || 100, 500), Math.max(Math.trunc(+offset) || 0, 0)),
  total: db.prepare('SELECT COUNT(*) n FROM sales').get().n,
});

/* ---------------- Dashboard metrics ---------------- */
const chart = (type, title, rows, label = '') => ({ type, title, label, labels: rows.map((r) => r.l), values: rows.map((r) => r.v) });
const J = 'FROM sales s LEFT JOIN products p ON p.sku=s.sku WHERE s.sold_at>=?';
const q = (sql, ...a) => db.prepare(sql).all(...a);

export const METRICS = {
  sales_kpis: { perm: 'sales:read', run: (d) => {
    const r = db.prepare(`SELECT COALESCE(SUM(s.revenue),0) rev, COALESCE(SUM(s.qty),0) units, COUNT(DISTINCT COALESCE(s.order_id,s.id)) orders, COALESCE(SUM(s.qty*(s.unit_price-COALESCE(p.cost,0))),0) gp ${J}`).get(since(d));
    return { type: 'kpis', title: `Sales, last ${d} days`, items: [
      { label: 'Revenue', value: r2(r.rev), fmt: 'inr' }, { label: 'Units sold', value: r.units }, { label: 'Orders', value: r.orders },
      { label: 'Avg order value', value: r.orders ? r2(r.rev / r.orders) : 0, fmt: 'inr' }, { label: 'Gross profit', value: r2(r.gp), fmt: 'inr' }] };
  } },
  inventory_kpis: { perm: 'dashboard:read', run: () => {
    const r = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(stock),0) units, COALESCE(SUM(stock*cost),0) val, SUM(stock<=reorder_level AND stock>0) low, SUM(stock=0) oos FROM products WHERE status='active'").get();
    return { type: 'kpis', title: 'Inventory health', items: [
      { label: 'Active SKUs', value: r.n }, { label: 'Units on hand', value: r.units }, { label: 'Stock value (cost)', value: r2(r.val), fmt: 'inr' },
      { label: 'Low stock', value: r.low || 0, tone: 'warn' }, { label: 'Out of stock', value: r.oos || 0, tone: 'bad' }] };
  } },
  revenue_trend: { perm: 'sales:read', run: (d) => chart('line', `Revenue trend, last ${d} days`,
    q(`SELECT ${d > 45 ? "strftime('%Y-W%W', s.sold_at)" : 'date(s.sold_at)'} l, ROUND(SUM(s.revenue),0) v ${J} GROUP BY l ORDER BY l`, since(d)), 'Revenue (₹)') },
  revenue_by_category: { perm: 'sales:read', run: (d) => chart('bar', 'Revenue by category', q(`SELECT COALESCE(p.category,'Unknown') l, ROUND(SUM(s.revenue),0) v ${J} GROUP BY l ORDER BY v DESC`, since(d)), 'Revenue (₹)') },
  top_products: { perm: 'sales:read', run: (d) => chart('hbar', 'Top products by revenue', q(`SELECT COALESCE(p.name,s.sku) l, ROUND(SUM(s.revenue),0) v ${J} GROUP BY s.sku ORDER BY v DESC LIMIT 8`, since(d)), 'Revenue (₹)') },
  channel_mix: { perm: 'sales:read', run: (d) => chart('doughnut', 'Revenue by channel', q(`SELECT s.channel l, ROUND(SUM(s.revenue),0) v ${J} GROUP BY l ORDER BY v DESC`, since(d))) },
  revenue_by_city: { perm: 'sales:read', run: (d) => chart('bar', 'Top cities by revenue', q(`SELECT COALESCE(NULLIF(s.city,''),'Unknown') l, ROUND(SUM(s.revenue),0) v ${J} GROUP BY l ORDER BY v DESC LIMIT 8`, since(d)), 'Revenue (₹)') },
  stock_by_category: { perm: 'dashboard:read', run: () => chart('bar', 'Units in stock by category', q("SELECT category l, SUM(stock) v FROM products WHERE status='active' GROUP BY category ORDER BY v DESC"), 'Units') },
  inventory_value: { perm: 'dashboard:read', run: () => chart('doughnut', 'Stock value by category (cost)', q("SELECT category l, ROUND(SUM(stock*cost),0) v FROM products WHERE status='active' GROUP BY category ORDER BY v DESC")) },
  stock_status: { perm: 'dashboard:read', run: () => {
    const r = db.prepare("SELECT SUM(stock>reorder_level) ok, SUM(stock<=reorder_level AND stock>0) low, SUM(stock=0) oos FROM products WHERE status='active'").get();
    return chart('doughnut', 'Stock status', [{ l: 'Healthy', v: r.ok || 0 }, { l: 'Low', v: r.low || 0 }, { l: 'Out of stock', v: r.oos || 0 }]);
  } },
  low_stock: { perm: 'dashboard:read', run: () => ({ type: 'table', title: 'Needs restocking', columns: ['SKU', 'Product', 'Category', 'Stock', 'Reorder at'],
    rows: q("SELECT sku, name, category, stock, reorder_level FROM products WHERE status='active' AND stock<=reorder_level ORDER BY stock ASC, name LIMIT 15").map((r) => [r.sku, r.name, r.category, r.stock, r.reorder_level]) }) },
};
export const DEFAULT_DASHBOARD = ['sales_kpis', 'inventory_kpis', 'revenue_trend', 'revenue_by_category', 'top_products', 'channel_mix', 'stock_status', 'low_stock'];

export function buildDashboard({ title, metrics, days = 30 } = {}, role) {
  const list = Array.isArray(metrics) && metrics.length ? metrics : DEFAULT_DASHBOARD;
  days = clampDays(days);
  const widgets = [], skipped = [];
  for (const m of [...new Set(list)].slice(0, 12)) {
    const def = METRICS[m];
    if (!def) { skipped.push({ metric: m, reason: 'unknown metric' }); continue; }
    if (!can(role, def.perm)) { skipped.push({ metric: m, reason: `role '${role}' lacks ${def.perm}` }); continue; }
    widgets.push({ id: m, ...def.run(days) });
  }
  return { title: String(title || 'Dashboard').slice(0, 120), days, widgets, skipped, available_metrics: Object.keys(METRICS) };
}

/* ---------------- Excel / CSV import & export ---------------- */
const PRODUCT_ALIASES = {
  sku: ['sku', 'variant sku', 'product sku', 'item code'], name: ['name', 'title', 'product', 'product name'],
  category: ['category', 'type', 'product type', 'product category'], price: ['price', 'selling price', 'variant price', 'mrp', 'sale price'],
  cost: ['cost', 'cost price', 'cogs', 'cost per item'], stock: ['stock', 'qty', 'quantity', 'inventory', 'inventory qty', 'variant inventory qty', 'on hand'],
  reorder_level: ['reorder level', 'reorder', 'min stock'], description: ['description', 'body', 'body (html)'], status: ['status'],
  image_url: ['image url', 'image', 'image src'], source_url: ['source url', 'url'],
};
const SALES_ALIASES = {
  order_id: ['order id', 'order', 'order number'], sku: ['sku', 'product sku', 'item code'], qty: ['qty', 'quantity', 'units'],
  unit_price: ['unit price', 'price', 'selling price'], channel: ['channel', 'source'], city: ['city'], sold_at: ['sold at', 'date', 'order date', 'created at'],
};
function canon(raw, aliases) {
  const map = {};
  for (const [k, list] of Object.entries(aliases)) for (const a of list) map[a] = k;
  const out = {};
  for (const [h, v] of Object.entries(raw)) {
    const key = map[String(h).trim().toLowerCase().replace(/[_]+/g, ' ')];
    if (key && v !== '' && v !== null && v !== undefined && !(key in out)) out[key] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}
const MAX_ROWS = 5000;
function parseWhen(v) {
  if (v === undefined) return new Date();
  const t = String(v).trim().replace(' ', 'T');
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(t) || /(Z|[+-]\d\d:?\d\d)$/.test(t) ? t : t + 'Z');
}

export function importProducts(rows, ctx) {
  if (rows.length > MAX_ROWS) throw new HttpError(413, `Max ${MAX_ROWS} rows per upload`);
  const res = { created: 0, updated: 0, errors: [] };
  const tx = db.transaction(() => rows.forEach((raw, i) => {
    const c = canon(raw, PRODUCT_ALIASES), row = i + 2;
    const sku = String(c.sku || '').trim().toUpperCase();
    if (!sku) return res.errors.push({ row, error: 'Missing SKU' });
    const existing = db.prepare('SELECT * FROM products WHERE sku=?').get(sku);
    try {
      if (existing) {
        const { sku: _s, ...rest } = c;
        const d = ProductPatch.safeParse(rest);
        if (!d.success) throw new Error(d.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; '));
        const keys = Object.keys(d.data).filter((k) => d.data[k] !== undefined);
        if (keys.length) db.prepare(`UPDATE products SET ${keys.map((k) => `${k}=@${k}`).join(',')}, updated_at=datetime('now') WHERE id=@id`).run({ ...d.data, id: existing.id });
        res.updated++;
      } else {
        const d = ProductInput.safeParse(c);
        if (!d.success) throw new Error(d.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; '));
        db.prepare(insertSql()).run(d.data); res.created++;
      }
    } catch (e) { res.errors.push({ row, sku, error: e.message }); }
  }));
  tx();
  audit(ctx, 'import.products', { created: res.created, updated: res.updated, errors: res.errors.length });
  return res;
}

export function importSales(rows, ctx) {
  if (rows.length > MAX_ROWS) throw new HttpError(413, `Max ${MAX_ROWS} rows per upload`);
  const res = { created: 0, errors: [] };
  const ins = db.prepare('INSERT INTO sales(order_id,sku,qty,unit_price,revenue,channel,city,sold_at) VALUES(?,?,?,?,?,?,?,?)');
  const tx = db.transaction(() => rows.forEach((raw, i) => {
    const c = canon(raw, SALES_ALIASES), row = i + 2;
    const p = db.prepare('SELECT sku, price FROM products WHERE sku=?').get(String(c.sku || '').trim());
    if (!p) return res.errors.push({ row, error: `Unknown SKU '${c.sku ?? ''}'` });
    const qty = Math.trunc(Number(c.qty)), unit = c.unit_price === undefined ? p.price : Number(c.unit_price);
    if (!(qty > 0)) return res.errors.push({ row, error: 'qty must be a positive integer' });
    if (!(unit >= 0)) return res.errors.push({ row, error: 'unit_price must be a number' });
    const when = parseWhen(c.sold_at);
    if (isNaN(when)) return res.errors.push({ row, error: `Invalid date '${c.sold_at}'` });
    ins.run(c.order_id ? String(c.order_id) : null, p.sku, qty, unit, r2(qty * unit), String(c.channel || 'website').toLowerCase().slice(0, 30), String(c.city || '').slice(0, 60), fmt(when));
    res.created++;
  }));
  tx();
  audit(ctx, 'import.sales', { created: res.created, errors: res.errors.length });
  return res;
}

export const EXPORT_COLS = {
  products: ['sku', 'name', 'category', 'description', 'price', 'cost', 'stock', 'reorder_level', 'status', 'image_url', 'source_url'],
  sales: ['order_id', 'sku', 'qty', 'unit_price', 'revenue', 'channel', 'city', 'sold_at'],
};
export function exportRows(dataset) {
  if (!EXPORT_COLS[dataset]) throw new HttpError(400, "dataset must be 'products' or 'sales'");
  const cols = EXPORT_COLS[dataset];
  const rows = db.prepare(`SELECT ${cols.join(',')} FROM ${dataset} ORDER BY ${dataset === 'products' ? 'sku' : 'sold_at DESC'} ${dataset === 'sales' ? 'LIMIT 50000' : ''}`).all();
  return { cols, rows };
}
