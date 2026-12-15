// Generates sample-data/*.xlsx|csv from the seeded DB (run after `npm run seed`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { db } from '../src/db.js';
import { seedIfEmpty } from '../src/seed.js';
import { buildFile } from '../src/files.js';

seedIfEmpty();
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../sample-data');
fs.mkdirSync(out, { recursive: true });

// 1) Full inventory (xlsx + csv) — re-uploading it is a no-op "update"; edit stock cells to test updates.
fs.writeFileSync(path.join(out, 'inventory_full.xlsx'), await buildFile('products', 'xlsx'));
fs.writeFileSync(path.join(out, 'inventory_full.csv'), await buildFile('products', 'csv'));

// 2) A small restock/new-SKU upload that exercises create, update and validation errors.
const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('inventory');
ws.addRow(['sku', 'name', 'category', 'price', 'cost', 'stock', 'reorder_level']);
ws.addRow(['BT-AD141', 'boAt Airdopes 141', 'True Wireless Earbuds', 1199, 520, 250, 25]); // update existing
ws.addRow(['BT-RZ450', 'boAt Rockerz 450', 'Headphones', 1499, 650, 180, 20]);              // update existing
ws.addRow(['BT-NEW-AD701', 'boAt Airdopes 701 ANC', 'True Wireless Earbuds', 2799, 1250, 120, 20]); // create
ws.addRow(['BT-NEW-WV900', 'boAt Wave Ultra', 'Smartwatches', 3499, 1600, 60, 10]);        // create
ws.addRow(['BT-BAD-ROW', 'Row with a bad price', 'Accessories', 'abc', 10, 5, 5]);          // intentional error
await wb.xlsx.writeFile(path.join(out, 'inventory_restock_sample.xlsx'));

// 3) Sales upload (csv) for the last 7 days against real SKUs.
const skus = db.prepare('SELECT sku, price FROM products ORDER BY sku LIMIT 20').all();
const chans = ['website', 'amazon', 'flipkart', 'retail'], cities = ['Delhi', 'Mumbai', 'Ludhiana', 'Bengaluru'];
let csv = 'order_id,sku,qty,unit_price,channel,city,sold_at\n';
for (let i = 0; i < 120; i++) {
  const p = skus[(i * 7) % skus.length], d = new Date(Date.now() - (i % 7) * 864e5 - i * 60e3);
  csv += `UPL-${5000 + i},${p.sku},${1 + (i % 3)},${p.price},${chans[i % 4]},${cities[i % 4]},${d.toISOString().slice(0, 19).replace('T', ' ')}\n`;
}
fs.writeFileSync(path.join(out, 'sales_sample.csv'), csv);
console.log('Wrote', fs.readdirSync(out));
