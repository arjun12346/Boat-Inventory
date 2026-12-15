# Auth & RBAC

## Roles (humans and agents share one matrix, `backend/src/rbac.js`)

| Permission | admin | inventory_manager | analyst | viewer |
|---|:-:|:-:|:-:|:-:|
| products:read | ✓ | ✓ | ✓ | ✓ |
| products:write (create/update) | ✓ | ✓ | | |
| products:delete | ✓ | | | |
| inventory:adjust | ✓ | ✓ | | |
| data:import (Excel/CSV upload) | ✓ | ✓ | | |
| data:export | ✓ | ✓ | ✓ | |
| sales:read | ✓ | ✓ | ✓ | |
| dashboard:read (inventory widgets) | ✓ | ✓ | ✓ | ✓ |
| prompt:use | ✓ | ✓ | ✓ | |
| users:manage, agents:manage, audit:read | ✓ | | | |

Dashboard metrics carry their own permission: sales metrics need `sales:read`, so a viewer's dashboard silently drops them and says so.

## Human login
`POST /api/auth/login {email,password}` → 8h JWT (HS256, issuer-checked). Passwords are bcrypt-hashed. Login is rate-limited (20 / 15 min / IP) and uses a dummy-hash compare for unknown emails. The role is **re-read from the database on every request**, so deactivating a user or changing a role takes effect immediately.

## Agent login (two ways)
1. **Client credentials:** `POST /api/agent/auth/token {client_id, client_secret}` → 1h bearer token (`role` and `scopes` returned).
2. **API key:** `Authorization: Bearer agt_...` (or `X-API-Key`) for long-lived automation.

Secrets and keys are stored only as SHA-256 hashes, shown once at creation, and compared in constant time. Admins create and revoke agents in **Access** (revocation is instant, including for already-issued tokens). Every agent has exactly one role; agents get the least role they need.

## MCP authentication
`POST /mcp` requires `Authorization: Bearer <agent api key or access token>`. The MCP server validates it against the backend (`/api/auth/me`), then forwards the same token on every tool call. A call outside the role returns an MCP `isError` result carrying the backend's 403, and the tool is also absent from `tools/list`.

## Defence in depth
- Zod validation on every write; parametrised SQL only (column names come from validated schema keys).
- Upload limits: 5 MB, 5,000 rows, `.xlsx/.csv` only. Export neutralises spreadsheet formula injection.
- `helmet` CSP, per-credential rate limits (600/min API, 30/min prompts), CORS allow-list via `CORS_ORIGINS`.
- **Audit log:** logins, failures, every write, imports/exports and every blocked (403) attempt, tagged with source `ui | prompt | agent-api | mcp`.
- Prompt injection: tool results are passed to the model as data, and the model can only reach tools the caller's role allows.

## Demo credentials (seeded when `SEED_DEMO=true`; disable for real use)
| Who | Login |
|---|---|
| Admin | admin@boat-demo.com / Admin@123 |
| Inventory manager | manager@boat-demo.com / Manager@123 |
| Analyst | analyst@boat-demo.com / Analyst@123 |
| Viewer | viewer@boat-demo.com / Viewer@123 |
| Agent (inventory_manager) | API key `agt_demo_boat_inventory_manager_key`; or client_id `agent_demo_manager` / secret `sec_demo_manager_secret` |
| Agent (viewer, read-only) | API key `agt_demo_boat_inventory_viewer_key` |
