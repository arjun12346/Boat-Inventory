# boAt Inventory Console: prompt-ready, agent-ready, MCP-connected

Admin-only inventory & sales system for the D2C audio/wearables brand **boAt Lifestyle** (illustrative catalogue, 39 SKUs across 6 categories, 120 days of demo sales). No storefront. Admins work through the normal UI, Excel/CSV, or plain-English prompts; AI agents work through a JSON API or an MCP server, all under the same RBAC.

## Live links (fill in after deploying)
| | URL |
|---|---|
| Admin app | https://YOUR-APP.onrender.com |
| Agentic JSON base | https://YOUR-APP.onrender.com/api/agent (manifest: `/.well-known/agent.json`) |
| MCP server | https://YOUR-MCP.onrender.com/mcp |

**Test credentials:** see [`docs/auth-rbac.md`](docs/auth-rbac.md#demo-credentials-seeded-when-seed_demotrue-disable-for-real-use). Admin `admin@boat-demo.com / Admin@123`, Manager `manager@boat-demo.com / Manager@123`, Analyst, Viewer, plus agent API keys `agt_demo_boat_inventory_manager_key` (read/write) and `agt_demo_boat_inventory_viewer_key` (read-only).

## Tech stack
Node 22 · Express 5 · SQLite (better-sqlite3, WAL) · Zod · JWT + bcrypt · ExcelJS · Vanilla JS + self-hosted Chart.js · `@modelcontextprotocol/sdk` (streamable HTTP + stdio) · Claude tool-use for prompts (optional, rule-engine fallback).

## What is where
```
frontend/    Admin UI: overview, Ask (prompt console), products, sales, Excel, access, audit
backend/     API, DB schema/migration, seed, Excel handlers, human auth/RBAC, agent auth, agentic JSON, prompt layer, tests
mcp-server/  MCP server (tools discovered from backend), auth middleware, mcp.json, test-client.js
sample-data/ inventory_full.xlsx|csv, inventory_restock_sample.xlsx (creates, updates and a deliberate bad row), sales_sample.csv
docs/        architecture.md (Mermaid), auth-rbac.md, setup-prompt.md
```

## Run locally
```bash
# 1. backend + admin UI (seeds DB on first boot)
cd backend && npm ci && cp ../.env.example .env   # optional; defaults work in dev
npm start                                          # http://localhost:8080

# 2. MCP server (new terminal)
cd mcp-server && npm ci && BACKEND_URL=http://localhost:8080 npm start   # :8081/mcp

# 3. checks
cd backend && npm test                                                   # 6 API/RBAC tests
cd mcp-server && MCP_URL=http://localhost:8081/mcp node test-client.js   # end-to-end MCP tool calls
```
Set `ANTHROPIC_API_KEY` in `backend/.env` to let Claude interpret prompts; without it the built-in rule engine handles the prompts below.

## Try it (demo script for the video)
1. **Excel upload:** sign in as Admin → *Excel & CSV* → upload `sample-data/inventory_restock_sample.xlsx` (2 created, 2 updated, 1 row error is reported) → upload `sample-data/sales_sample.csv`. Download inventory as .xlsx.
2. **Prompt CRUD** (*Ask* page):
   - `Show products running low on stock`
   - `Add product sku=BT-DEMO-1 name="boAt Demo Buds" category="True Wireless Earbuds" price=1499 cost=700 stock=40`
   - `Update price of BT-DEMO-1 to 1199` · `Restock 25 units of BT-DEMO-1` · `Delete product BT-DEMO-1`
3. **Prompt uploads/downloads:** `Upload sales data` (opens the upload box) · `Export inventory as Excel` · `Export sales as csv`
4. **Prompt dashboards:** `Build a sales dashboard for the last 30 days` · `Build an inventory dashboard` · `Sales by city last 14 days` · `Show revenue by channel`
5. **RBAC:** sign in as Viewer (no Ask, no sales, no delete) and Analyst (prompt `delete product BT-AD141` is refused). Admin → *Audit log* shows the blocked attempt.
6. **Agent JSON:**
```bash
APP=http://localhost:8080; KEY=agt_demo_boat_inventory_manager_key
curl $APP/.well-known/agent.json
curl -H "Authorization: Bearer $KEY" "$APP/api/agent/catalog?search=airdopes&limit=3"
curl -H "Authorization: Bearer $KEY" "$APP/api/agent/inventory?low_stock=true"
curl -X PATCH -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"delta":20,"reason":"restock"}' $APP/api/agent/inventory/BT-AD141
curl -H "Authorization: Bearer agt_demo_boat_inventory_viewer_key" $APP/api/agent/sales/summary   # 403: read-only agent
# client-credentials login
curl -X POST $APP/api/agent/auth/token -H 'content-type: application/json' -d '{"client_id":"agent_demo_manager","client_secret":"sec_demo_manager_secret"}'
```
7. **MCP:** `MCP_URL=http://localhost:8081/mcp node mcp-server/test-client.js` or add `mcp-server/mcp.json` to Claude Desktop / Cursor. Tools: `list_products, get_product, create_product, update_product, delete_product, adjust_stock, get_sales_summary, build_dashboard, export_data` (filtered by the agent's role).

## Deploy (Render, about 10 minutes)
1. Push this repo to GitHub (public).
2. Render → *New* → *Blueprint* → select the repo (uses `render.yaml`: two web services). Add `ANTHROPIC_API_KEY` (optional) on the app service.
3. After the first deploy, set `BACKEND_URL` on the MCP service to the app's URL, and `MCP_PUBLIC_URL` on the app service to the MCP URL. Redeploy both.
4. Smoke test: `curl https://YOUR-APP.onrender.com/health` and `MCP_URL=https://YOUR-MCP.onrender.com/mcp node mcp-server/test-client.js`.
5. Free instances sleep after ~15 min idle and take ~30 s to wake: open all three links just before evaluation (or use a free uptime pinger on `/health`). Free-tier disks are ephemeral, so the database reseeds on each restart; that is fine for demo, but attach a disk (`DATABASE_PATH=/var/data/app.db`) or move to Postgres for persistence.

## Design decisions & limits
- **Brand data:** the seed catalogue is illustrative (product names and prices approximate boAt's public range; sales are synthetic with a fixed random seed). `npm run import-brand -- <shopify-url>` pulls any Shopify brand's real catalogue ([`docs/setup-prompt.md`](docs/setup-prompt.md)).
- **SQLite** keeps setup to zero config; the service layer isolates SQL for a Postgres swap.
- **Demo credentials are public by design.** Set `SEED_DEMO=false` and rotate `JWT_SECRET` for anything real.
