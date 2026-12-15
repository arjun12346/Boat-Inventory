import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { db } from './db.js';
import { config } from './config.js';
import { sha256 } from './auth.js';

// Illustrative catalog modelled on boAt's public range (names/prices approximate; run `npm run import-brand` for live data).
const CATALOG = {
  'True Wireless Earbuds': [['AD141', 'Airdopes 141', 1299], ['AD161', 'Airdopes 161', 1099], ['AD91', 'Airdopes 91', 999], ['AD311', 'Airdopes 311 Pro', 1399], ['AD402', 'Airdopes 402', 1999], ['AD800', 'Airdopes 800', 2499], ['AD131', 'Airdopes 131', 1299], ['AD201', 'Airdopes 201', 1499]],
  'Neckbands': [['RZ255', 'Rockerz 255 Pro+', 1299], ['RZ235', 'Rockerz 235 Pro', 1099], ['RZ113', 'Rockerz 113', 899], ['RZ330', 'Rockerz 330 Pro', 1499], ['RZ103', 'Rockerz 103 Pro', 999]],
  'Headphones': [['RZ450', 'Rockerz 450', 1499], ['RZ550', 'Rockerz 550', 1999], ['RZ650', 'Rockerz 650 ANC', 3499], ['BH100', 'Bassheads 100', 449], ['BH152', 'Bassheads 152', 599], ['BH225', 'Bassheads 225', 649]],
  'Speakers': [['ST352', 'Stone 352', 1499], ['ST1500', 'Stone 1500', 3999], ['ST800', 'Stone 800', 3499], ['ST200', 'Stone 200', 1099], ['ST1000', 'Stone 1000', 3299], ['AV1250', 'Aavante Bar 1250', 3999]],
  'Smartwatches': [['WV-CALL', 'Wave Call', 1999], ['WV-PRO', 'Wave Pro', 2499], ['WV-ELITE', 'Wave Elite', 2999], ['WV-FLEX', 'Wave Flex Connect', 1799], ['WV-NEO', 'Wave Neo', 1499], ['LN-CONN', 'Lunar Connect', 2499]],
  'Accessories': [['CH-20W', 'Wall Charger 20W', 699], ['CB-TYC', 'Type-C Cable 1.5m', 299], ['CB-LTN', 'Lightning Cable 1.5m', 399], ['PB-10K', 'Power Bank 10000mAh', 1199], ['CS-TWS', 'Earbud Case Cover', 299], ['ST-LAP', 'Laptop Stand', 899]],
};
const CITIES = ['Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Chennai', 'Pune', 'Kolkata', 'Ahmedabad', 'Jaipur', 'Ludhiana', 'Chandigarh', 'Lucknow'];
const CHANNELS = [['website', 0.35], ['amazon', 0.3], ['flipkart', 0.25], ['retail', 0.1]];
const COST_RATIO = { 'True Wireless Earbuds': 0.42, Neckbands: 0.45, Headphones: 0.44, Speakers: 0.5, Smartwatches: 0.48, Accessories: 0.35 };

function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pickW = (r, list) => { let x = r() * list.reduce((a, b) => a + b[1], 0); for (const [v, w] of list) if ((x -= w) <= 0) return v; return list[0][0]; };
const stamp = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

export function seedCatalog() {
  const r = rng(2026);
  const ins = db.prepare('INSERT INTO products(sku,name,category,description,price,cost,stock,reorder_level,status,image_url,source_url) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
  const products = [];
  let i = 0;
  db.transaction(() => {
    for (const [cat, items] of Object.entries(CATALOG)) for (const [code, name, price] of items) {
      const sku = 'BT-' + code, reorder = 15 + Math.floor(r() * 20);
      const stock = i % 7 === 0 ? Math.floor(r() * reorder) : 40 + Math.floor(r() * 360);
      ins.run(sku, 'boAt ' + name, cat, `${name}: ${cat.toLowerCase()} from ${config.brand.name}.`, price, Math.round(price * COST_RATIO[cat]), stock, reorder, 'active', '', config.brand.url);
      products.push({ sku, price, w: Math.pow(1000 / price, 0.8) * (0.5 + r()) }); i++;
    }
  })();
  const sale = db.prepare('INSERT INTO sales(order_id,sku,qty,unit_price,revenue,channel,city,sold_at) VALUES(?,?,?,?,?,?,?,?)');
  let n = 1000;
  db.transaction(() => {
    for (let d = 120; d >= 0; d--) {
      const day = new Date(Date.now() - d * 864e5);
      const orders = Math.round((14 + r() * 14) * ([0, 6].includes(day.getUTCDay()) ? 1.35 : 1) * (1 + (120 - d) / 400));
      for (let k = 0; k < orders; k++) {
        const prod = pickW(r, products.map((p) => [p, p.w]));
        const qty = r() < 0.78 ? 1 : r() < 0.7 ? 2 : 3;
        const unit = Math.round(prod.price * [1, 1, 1, 0.95, 0.9][Math.floor(r() * 5)]);
        const t = new Date(day); t.setUTCHours(Math.floor(r() * 24), Math.floor(r() * 60), Math.floor(r() * 60));
        if (t > new Date()) continue;
        sale.run('ORD-' + n++, prod.sku, qty, unit, unit * qty, pickW(r, CHANNELS), CITIES[Math.floor(r() * CITIES.length)], stamp(t));
      }
    }
  })();
}

export function seedUsers() {
  const h = (p) => bcrypt.hashSync(p, 10);
  const u = db.prepare('INSERT OR IGNORE INTO users(email,name,role,password_hash) VALUES(?,?,?,?)');
  u.run('admin@boat-demo.com', 'Aarav Admin', 'admin', h('Admin@123'));
  u.run('manager@boat-demo.com', 'Meera Manager', 'inventory_manager', h('Manager@123'));
  u.run('analyst@boat-demo.com', 'Anil Analyst', 'analyst', h('Analyst@123'));
  u.run('viewer@boat-demo.com', 'Veda Viewer', 'viewer', h('Viewer@123'));
  const a = db.prepare('INSERT OR IGNORE INTO agents(name,client_id,secret_hash,key_hash,role) VALUES(?,?,?,?,?)');
  a.run('Demo restock agent', 'agent_demo_manager', sha256('sec_demo_manager_secret'), sha256(config.demoAgentKey), 'inventory_manager');
  a.run('Demo read-only agent', 'agent_demo_viewer', sha256('sec_demo_viewer_secret'), sha256('agt_demo_boat_inventory_viewer_key'), 'viewer');
}

export function seedIfEmpty() {
  if (!db.prepare('SELECT COUNT(*) n FROM products').get().n) seedCatalog();
  if (config.seedDemo) seedUsers();
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  if (process.argv.includes('--reset')) for (const t of ['audit_log', 'sales', 'products', 'agents', 'users']) db.exec(`DELETE FROM ${t}`);
  seedIfEmpty();
  console.log('Seeded:', db.prepare('SELECT (SELECT COUNT(*) FROM products) products, (SELECT COUNT(*) FROM sales) sales, (SELECT COUNT(*) FROM users) users').get());
}
