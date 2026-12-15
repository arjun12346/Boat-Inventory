import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { HttpError, exportRows, EXPORT_COLS } from './services.js';

const cellVal = (v) => v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ')
  : v && typeof v === 'object' ? (v.result instanceof Date ? cellVal(v.result) : v.result ?? v.text ?? (v.richText ? v.richText.map((t) => t.text).join('') : '')) : v ?? '';

export async function parseUpload(file) {
  if (!file) throw new HttpError(400, "No file uploaded (multipart field name must be 'file')");
  const name = file.originalname.toLowerCase();
  const wb = new ExcelJS.Workbook();
  try {
    if (name.endsWith('.csv')) await wb.csv.read(Readable.from(file.buffer));
    else if (name.endsWith('.xlsx')) await wb.xlsx.load(file.buffer);
    else throw new HttpError(400, 'Only .xlsx or .csv files are supported');
  } catch (e) { throw e instanceof HttpError ? e : new HttpError(400, 'Could not read file: ' + e.message); }
  const ws = wb.worksheets[0];
  if (!ws || ws.rowCount < 2) throw new HttpError(400, 'File needs a header row and at least one data row');
  const headers = [];
  ws.getRow(1).eachCell({ includeEmpty: false }, (c, i) => { headers[i] = String(cellVal(c.value)).trim(); });
  const out = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const o = {};
    headers.forEach((h, i) => { if (h) o[h] = cellVal(row.getCell(i).value); });
    out.push(o);
  });
  return out;
}

// Neutralise spreadsheet formula injection (=, +, -, @ at the start of text cells).
const safe = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v);

export async function buildFile(dataset, format, { template = false } = {}) {
  const { cols, rows } = template ? { cols: EXPORT_COLS[dataset], rows: [] } : exportRows(dataset);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(dataset);
  ws.columns = cols.map((c) => ({ header: c, key: c, width: Math.max(12, c.length + 4) }));
  ws.addRows(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, safe(v)]))));
  if (template) ws.addRow(dataset === 'products'
    ? { sku: 'BT-EXAMPLE', name: 'boAt Example Product', category: 'Accessories', description: 'Optional', price: 999, cost: 450, stock: 50, reorder_level: 10, status: 'active' }
    : { order_id: 'ORD-1001', sku: 'BT-AD141', qty: 1, unit_price: 1299, channel: 'website', city: 'Delhi', sold_at: '2026-12-01 10:30:00' });
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(format === 'csv' ? await wb.csv.writeBuffer() : await wb.xlsx.writeBuffer());
}
export const MIME = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv; charset=utf-8' };
