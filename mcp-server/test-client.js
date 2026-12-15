// Usage: MCP_URL=http://localhost:8081/mcp AGENT_API_KEY=agt_... node test-client.js
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const url = process.env.MCP_URL || 'http://localhost:8081/mcp', key = process.env.AGENT_API_KEY || 'agt_demo_boat_inventory_manager_key';
const client = new Client({ name: 'demo-client', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
const { tools } = await client.listTools();
console.log('TOOLS:', tools.map((t) => t.name).join(', '));
const show = async (name, args) => { const r = await client.callTool({ name, arguments: args }); console.log(`\n> ${name}`, JSON.stringify(args), r.isError ? '(ERROR)' : ''); console.log(r.content[0].text.slice(0, 260)); };
await show('list_products', { low_stock_only: true, limit: 2 });
await show('adjust_stock', { sku: 'BT-AD141', delta: 10, reason: 'mcp demo' });
await show('get_sales_summary', { days: 7, group_by: 'channel' });
await show('delete_product', { sku: 'BT-AD141' });
await client.close();
