// One tool registry powers the prompt console, the agent REST API and the MCP server.
import { can } from './rbac.js';
import { HttpError, audit, listProducts, getProduct, createProduct, updateProduct, deleteProduct, adjustStock, salesSummary, buildDashboard, METRICS, EXPORT_COLS } from './services.js';

const S = { type: 'string' }, N = { type: 'number' }, I = { type: 'integer' };
const STATUS = { type: 'string', enum: ['active', 'draft', 'archived'] };
const fields = { name: S, category: S, description: S, price: { ...N, description: 'Selling price in INR' }, cost: N, stock: I, reorder_level: I, status: STATUS };

export const TOOLS = [
  { name: 'list_products', perm: 'products:read', description: 'Search and list catalog products with price and stock. Use low_stock_only for items at/below reorder level.',
    inputSchema: { type: 'object', properties: { search: S, category: S, status: STATUS, low_stock_only: { type: 'boolean' }, sort: { type: 'string', enum: ['name', 'price', 'stock', 'sku', 'updated'] }, limit: I } },
    run: (a) => listProducts({ ...a, low_stock: a.low_stock_only }) },
  { name: 'get_product', perm: 'products:read', description: 'Get one product by SKU.', inputSchema: { type: 'object', properties: { sku: S }, required: ['sku'] }, run: (a) => getProduct(a.sku) },
  { name: 'create_product', perm: 'products:write', description: 'Create a new product. Requires sku, name, category, price.',
    inputSchema: { type: 'object', properties: { sku: S, ...fields }, required: ['sku', 'name', 'category', 'price'] }, run: (a, c) => createProduct(a, c) },
  { name: 'update_product', perm: 'products:write', description: 'Update fields of an existing product (price, name, category, status, reorder_level, ...). To change stock by a delta use adjust_stock.',
    inputSchema: { type: 'object', properties: { sku: S, changes: { type: 'object', properties: fields } }, required: ['sku', 'changes'] },
    run: ({ sku, changes, ...rest }, c) => updateProduct(sku, changes || rest, c) },
  { name: 'delete_product', perm: 'products:delete', description: 'Permanently delete a product by SKU. Only when the user explicitly asks to delete/remove that product.',
    inputSchema: { type: 'object', properties: { sku: S }, required: ['sku'] }, run: (a, c) => deleteProduct(a.sku, c) },
  { name: 'adjust_stock', perm: 'inventory:adjust', description: 'Increase (positive delta) or decrease (negative delta) stock units for a SKU.',
    inputSchema: { type: 'object', properties: { sku: S, delta: I, reason: S }, required: ['sku', 'delta'] }, run: (a, c) => adjustStock(a, c) },
  { name: 'get_sales_summary', perm: 'sales:read', description: 'Aggregate sales revenue and units over the last N days, grouped by category, product, channel, city or day.',
    inputSchema: { type: 'object', properties: { days: I, group_by: { type: 'string', enum: ['category', 'product', 'channel', 'city', 'day'] }, limit: I } }, run: (a) => salesSummary(a) },
  { name: 'build_dashboard', perm: 'dashboard:read', description: `Build a dashboard from metrics. Available: ${Object.keys(METRICS).join(', ')}. Metrics the caller's role cannot access are skipped.`,
    inputSchema: { type: 'object', properties: { title: S, days: I, metrics: { type: 'array', items: { type: 'string', enum: Object.keys(METRICS) } } }, required: ['metrics'] }, run: (a, c) => buildDashboard(a, c.role) },
  { name: 'export_data', perm: 'data:export', description: 'Prepare a download of the products (inventory) or sales dataset as xlsx or csv. Returns a download URL.',
    inputSchema: { type: 'object', properties: { dataset: { type: 'string', enum: Object.keys(EXPORT_COLS) }, format: { type: 'string', enum: ['xlsx', 'csv'] } }, required: ['dataset'] },
    run: ({ dataset, format = 'xlsx' }) => {
      if (!EXPORT_COLS[dataset] || !['xlsx', 'csv'].includes(format)) throw new HttpError(400, 'dataset: products|sales, format: xlsx|csv');
      return { dataset, format, download_url: `/api/export/${dataset}.${format}`, note: 'Authenticated GET on download_url returns the file.' };
    } },
  { name: 'request_file_upload', perm: 'data:import', uiOnly: true, description: 'Open the file upload box in the admin UI so the user can upload an inventory (products) or sales Excel/CSV file.',
    inputSchema: { type: 'object', properties: { dataset: { type: 'string', enum: ['products', 'sales'] } }, required: ['dataset'] }, run: (a) => ({ ui: 'open_upload', dataset: a.dataset === 'sales' ? 'sales' : 'products' }) },
];

export const toolsFor = (role, { ui = false } = {}) => TOOLS.filter((t) => can(role, t.perm) && (ui || !t.uiOnly));

export function runTool(name, args, ctx) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new HttpError(404, `Unknown tool '${name}'`);
  if (!can(ctx.role, t.perm)) {
    audit(ctx, 'access.denied', `tool ${name} needs ${t.perm}`);
    throw new HttpError(403, `Forbidden: role '${ctx.role}' lacks '${t.perm}' for tool '${name}'`);
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new HttpError(400, 'arguments must be an object');
  const out = t.run(args, ctx);
  audit(ctx, `tool.${name}`, JSON.stringify(args).slice(0, 300));
  return out;
}
