// Setup workflow step: brand URL -> catalog + demo sales -> DB, plus a Shopify-importable CSV.
// Usage: node scripts/import-brand.js https://www.allbirds.com [--no-db] [--shopify-csv] [--file saved-products.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const url = args.find((a) => /^https?:\/\//.test(a));
const fileArg = args.includes('--file') ? args[args.indexOf('--file') + 1] : null;
if (!url && !fileArg) { console.error('Usage: node scripts/import-brand.js <brand-url> [--no-db] [--shopify-csv] [--file products.json]'); process.exit(1); }
const origin = url ? new URL(url).origin : 'https://brand.example';
const host = new URL(origin).hostname.replace(/^www\./, '');
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../sample-data');
fs.mkdirSync(out, { recursive: true });

async function fetchAll() {
  if (fileArg) return JSON.parse(fs.readFileSync(fileArg, 'utf8')).products;
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const r = await fetch(`${origin}/products.json?limit=250&page=${page}`, { headers: { 'user-agent': 'inventory-setup-bot/1.0' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`${origin}/products.json returned ${r.status}. This brand may not expose a public Shopify catalog; export its CSV from Shopify admin and upload it in the app instead.`);
    const { products } = await r.json();
    if (!products?.length) break;
    all.push(...products);
  }
  return all;
}
const strip = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const rnd = (() => { let s = 7; return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296); })();

const products = (await fetchAll());
const rows = [];
for (const p of products) for (const v of p.variants || []) {
  const price = Number(v.price) || 0;
  if (!price) continue;
  const sku = String(v.sku || `${slug(p.handle || p.title)}-${v.id}`).toUpperCase().slice(0, 40);
  rows.push({
    sku, name: (p.title + (v.title && v.title !== 'Default Title' ? ` / ${v.title}` : '')).slice(0, 200), category: p.product_type || 'Uncategorized',
    description: strip(p.body_html), price, cost: Math.round(price * 0.45), // cost is an ASSUMPTION (45% of price): public catalogs do not expose cost
    stock: Number.isFinite(v.inventory_quantity) ? Math.max(v.inventory_quantity, 0) : v.available === false ? 0 : 20 + Math.floor(rnd() * 180), // public feeds rarely expose counts: availability flag drives a demo stock
    reorder_level: 15, status: 'active', image_url: p.images?.[0]?.src || '', source_url: `${origin}/products/${p.handle}`, _handle: p.handle,
  });
}
const seen = new Set(); const uniq = rows.filter((r) => !seen.has(r.sku) && seen.add(r.sku));
if (!uniq.length) { console.error('No sellable variants found.'); process.exit(1); }

const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const COLS = ['sku', 'name', 'category', 'description', 'price', 'cost', 'stock', 'reorder_level', 'status', 'image_url', 'source_url'];
const csvPath = path.join(out, `${host}-catalog.csv`);
fs.writeFileSync(csvPath, [COLS.join(','), ...uniq.map((r) => COLS.map((c) => cell(r[c])).join(','))].join('\n'));
console.log(`Mapped ${uniq.length} SKUs from ${products.length} products -> ${csvPath}`);

if (args.includes('--shopify-csv')) { // Shopify "Import products" CSV (Admin > Products > Import)
  const H = ['Handle', 'Title', 'Body (HTML)', 'Vendor', 'Type', 'Published', 'Option1 Name', 'Option1 Value', 'Variant SKU', 'Variant Inventory Tracker', 'Variant Inventory Qty', 'Variant Inventory Policy', 'Variant Fulfillment Service', 'Variant Price', 'Variant Requires Shipping', 'Variant Taxable', 'Image Src', 'Status'];
  const lines = uniq.map((r) => [slug(r.sku), r.name, r.description, host, r.category, 'true', 'Title', 'Default Title', r.sku, 'shopify', r.stock, 'deny', 'manual', r.price, 'true', 'true', r.image_url, 'active'].map(cell).join(','));
  const p = path.join(out, `${host}-shopify-import.csv`);
  fs.writeFileSync(p, [H.join(','), ...lines].join('\n')); console.log('Shopify import CSV ->', p);
}

if (!args.includes('--no-db')) {
  const { db } = await import('../src/db.js');
  const { importProducts, importSales, nowStr } = await import('../src/services.js');
  const ctx = { actor: { type: 'system', name: 'import-brand' }, source: 'script' };
  const r = importProducts(uniq, ctx);
  console.log('Products:', { created: r.created, updated: r.updated, errors: r.errors.length });
  if (!db.prepare('SELECT COUNT(*) n FROM sales').get().n) {
    const skus = db.prepare('SELECT sku, price FROM products').all(); const s = [];
    for (let d = 89; d >= 0; d--) for (let k = 0; k < 6 + Math.floor(rnd() * 10); k++) {
      const p = skus[Math.floor(rnd() * rnd() * skus.length)]; const t = new Date(Date.now() - d * 864e5 - Math.floor(rnd() * 864e5));
      s.push({ order_id: `DEMO-${d}-${k}`, sku: p.sku, qty: 1 + Math.floor(rnd() * 3), unit_price: p.price, channel: ['website', 'amazon', 'flipkart', 'retail'][Math.floor(rnd() * 4)], city: ['Delhi', 'Mumbai', 'Bengaluru', 'Chennai'][Math.floor(rnd() * 4)], sold_at: t.toISOString().slice(0, 19).replace('T', ' ') });
    }
    console.log('Demo sales:', importSales(s, ctx));
  }
}
