# Architecture

```mermaid
flowchart LR
  subgraph Humans
    A[Admin UI<br/>frontend/] -->|JWT| API
    A -->|"/api/prompt"| P
  end
  subgraph Agents
    X[External AI agent] -->|API key or client-credentials JWT| AG["/api/agent/* JSON layer"]
    X -->|MCP streamable-HTTP + Bearer| M[mcp-server/]
    M -->|forwards caller's token| AG
  end
  subgraph Backend["backend/ (Express 5)"]
    API[REST API + RBAC middleware]
    P[Prompt layer<br/>Claude tool-use or rule engine]
    T[(Tool registry<br/>tools.js)]
    S[Services<br/>validation, audit, metrics]
    F[Excel/CSV import & export]
    AG
    API --> S
    P --> T
    AG --> T
    T --> S
    API --> F
    F --> S
  end
  S --> DB[(SQLite<br/>products, sales, users,<br/>agents, audit_log)]
```

**One tool registry, three front doors.** `backend/src/tools.js` defines every capability once (name, JSON schema, required permission, handler). The prompt console (Claude tool-use), the agent REST endpoint `POST /api/agent/tools/:name` and the MCP server all execute through it, so behaviour and permissions cannot drift apart.

**The MCP server holds no data and no secrets.** It forwards each call to the backend with the caller's own credential. Authentication and RBAC are therefore enforced in exactly one place, and `tools/list` is already filtered by the caller's role.

**Prompt layer.** With `ANTHROPIC_API_KEY` set, Claude picks tools (multi-step, up to 6 rounds). Without a key, or if the API errors, a deterministic rule engine handles the common CRUD/export/upload/dashboard phrasings, so the product works for evaluators with zero configuration. The UI shows which engine answered and which tools ran.

**Dashboards are data, not code.** `build_dashboard` returns a JSON spec (`kpis`, `line`, `bar`, `hbar`, `doughnut`, `table` widgets). The same spec is rendered by the admin UI and served to agents. Metrics the caller's role cannot access are skipped and reported.

**Storage.** SQLite (WAL) with a migration file (`backend/db/schema.sql`) applied on boot and a deterministic seed. The service layer is the only code touching SQL, so moving to Postgres means replacing `db.js` and the prepared statements in `services.js`.
