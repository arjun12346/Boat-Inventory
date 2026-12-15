# Setup prompt & workflow: brand URL → base site → agentic JSON site

One repeatable flow takes **a brand URL + a database upload** and produces (1) the base e-commerce catalogue ready for Shopify and (2) the agent-facing JSON/MCP version of it.

## The reusable prompt (paste into Claude Code / any coding agent opened at the repo root)

```
You are setting up an inventory + agentic JSON site for a D2C brand.

INPUTS
  BRAND_URL   = <https://brand-domain>
  UPLOAD_FILE = <optional path to an .xlsx/.csv inventory or sales export>

STEPS (run them, do not just describe them)
1. Pull the catalogue:
     cd backend && npm ci && npm run import-brand -- $BRAND_URL --shopify-csv
   This reads $BRAND_URL/products.json, maps every variant to a SKU row, writes
   sample-data/<host>-catalog.csv and sample-data/<host>-shopify-import.csv,
   loads the products into the database and generates 90 days of demo sales.
   If it reports the store has no public catalogue, stop and ask for a CSV export instead.
2. If UPLOAD_FILE is given, load it through the same validation path as the UI:
     curl -F file=@$UPLOAD_FILE -H "Authorization: Bearer $ADMIN_TOKEN" $APP_URL/api/import/products
   Show created / updated / error counts and fix any row errors reported.
3. Base e-commerce site: in Shopify admin go to Products > Import and upload
   sample-data/<host>-shopify-import.csv (Shopify's documented product CSV format).
   Record the store URL in BRAND_URL / SHOPIFY_STORE.
4. Agentic version: start the backend. It now serves, with no further work:
     GET  /.well-known/agent.json      manifest (auth, endpoints, MCP URL)
     GET  /llms.txt                    agent-readable index
     GET  /api/agent/openapi.json      OpenAPI 3
     GET  /api/agent/catalog | /inventory | /sales/summary | /dashboard
     POST /api/agent/tools/:name       the same tools exposed over MCP
   Start the MCP server (cd mcp-server && npm ci && npm start) and publish its URL as MCP_PUBLIC_URL.
5. Verify, and print the evidence:
     curl $APP_URL/.well-known/agent.json
     curl -H "Authorization: Bearer $AGENT_KEY" "$APP_URL/api/agent/catalog?limit=3"
     MCP_URL=$MCP/mcp AGENT_API_KEY=$AGENT_KEY node mcp-server/test-client.js
6. Create a least-privilege agent for the brand (Access page, or POST /api/agents) and hand over
   its credentials. Set SEED_DEMO=false for production.

DONE WHEN: catalogue SKU count matches the source, the Shopify CSV imported without errors,
agent.json resolves, and the MCP test client lists tools and completes a read call.
```

## Same workflow as a script
```bash
cd backend && npm ci
npm run import-brand -- https://www.allbirds.com --shopify-csv   # any Shopify-based brand
npm start                                                       # admin app + agentic JSON layer
(cd ../mcp-server && npm ci && BACKEND_URL=http://localhost:8080 npm start)
```

## Notes and honest limits
- Works for Shopify-hosted brands that expose `/products.json`. Other platforms: export a CSV and upload it in the app (column aliases such as `title`, `variant sku`, `variant price`, `variant inventory qty` are recognised).
- Public feeds do not expose true inventory counts or cost. The script uses the availability flag (plus a demo quantity) and assumes cost = 45% of price. Replace by uploading a real inventory sheet.
- Pushing to a live Shopify store is done with Shopify's own CSV import (step 3), which keeps API tokens out of this repo.
