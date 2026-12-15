// MCP server. It owns no data: every tool call is forwarded to the backend with the caller's own
// credentials, so authentication and RBAC are enforced in exactly one place (the backend).
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const BACKEND = (process.env.BACKEND_URL || 'http://localhost:8080').replace(/\/$/, '');
const PORT = Number(process.env.PORT || process.env.MCP_PORT) || 8081;

async function backend(path, token, init = {}) {
  const r = await fetch(BACKEND + path, { ...init, signal: AbortSignal.timeout(30000), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-client': 'mcp' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error || `Backend HTTP ${r.status}`), { status: r.status });
  return j.data;
}

function buildServer(token) {
  const server = new Server({ name: 'boat-inventory-mcp', version: '1.0.0' }, { capabilities: { tools: {} } });
  // Tool list is role-filtered by the backend, so agents only ever see what they may call.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (await backend('/api/agent/tools', token)).tools }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      const out = await backend(`/api/agent/tools/${encodeURIComponent(req.params.name)}`, token, { method: 'POST', body: JSON.stringify({ arguments: req.params.arguments || {} }) });
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Error${e.status ? ` (${e.status})` : ''}: ${e.message}` }] };
    }
  });
  return server;
}

if (process.argv.includes('--stdio')) {
  const token = process.env.AGENT_API_KEY;
  if (!token) { console.error('AGENT_API_KEY env var is required for stdio mode'); process.exit(1); }
  await buildServer(token).connect(new StdioServerTransport());
} else {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.get('/health', (_q, res) => res.json({ ok: true, service: 'boat-inventory-mcp', backend: BACKEND }));
  app.post('/mcp', async (req, res) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : String(req.headers['x-api-key'] || '');
    const deny = (msg) => res.status(401).set('WWW-Authenticate', 'Bearer realm="boat-inventory-mcp"').json({ jsonrpc: '2.0', error: { code: -32001, message: msg }, id: null });
    if (!token) return deny('Missing bearer token. Send Authorization: Bearer <agent api key or access token>.');
    try { await backend('/api/auth/me', token); } catch (e) { return e.status === 401 ? deny('Invalid or expired credentials') : res.status(502).json({ jsonrpc: '2.0', error: { code: -32002, message: 'Backend unavailable' }, id: null }); }
    const server = buildServer(token);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // stateless
    res.on('close', () => { transport.close(); server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }); }
  });
  app.all('/mcp', (_q, res) => res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server: POST only)' }, id: null }));
  app.listen(PORT, () => console.log(`MCP server on :${PORT}/mcp -> ${BACKEND}`));
}
