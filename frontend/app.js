const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const num = (n) => Number(n || 0).toLocaleString('en-IN');
const state = { token: localStorage.getItem('tok'), me: JSON.parse(localStorage.getItem('me') || 'null'), charts: [], chat: [] };
const can = (p) => !!state.me?.perms?.includes(p);
const app = $('#app');

function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 3800); }

async function api(path, { method = 'GET', body, form, raw } = {}) {
  const headers = {}; let payload;
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  if (form) payload = form; else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch('/api' + path, { method, headers, body: payload });
  if (r.status === 401 && state.token && path !== '/auth/login') { logout(); throw new Error('Session expired, please sign in again'); }
  if (raw) { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText); return r; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || r.statusText);
  return j.data !== undefined ? j.data : j;
}
async function download(url) {
  const r = await api(url.replace(/^\/api/, ''), { raw: true });
  const blob = await r.blob(), a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = ((r.headers.get('content-disposition') || '').match(/filename="?([^";]+)/) || [])[1] || 'export';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
function logout() { state.token = null; state.me = null; localStorage.removeItem('tok'); localStorage.removeItem('me'); state.chat = []; location.hash = ''; render(); }

/* ---------- shared widgets ---------- */
const tableHtml = (cols, rows) => `<div class="tw"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${cols.length}" class="muted">Nothing here yet.</td></tr>`}</tbody></table></div>`;
const PAL = ['#e3122c', '#2f5bff', '#f2a100', '#12a37f', '#8b5cf6', '#06b6d4', '#f43f5e', '#64748b'];
let uid = 0;

function drawChart(cv, w) {
  if (!window.Chart) { cv.parentNode.innerHTML = '<p class="muted">Chart library could not load (offline?).</p>'; return; }
  const dn = w.type === 'doughnut', ln = w.type === 'line', hb = w.type === 'hbar';
  state.charts.push(new Chart(cv, {
    type: hb ? 'bar' : w.type,
    data: { labels: w.labels, datasets: [{ label: w.label || '', data: w.values, backgroundColor: dn ? PAL : ln ? 'rgba(227,18,44,.12)' : '#2f5bff', borderColor: ln ? '#e3122c' : undefined, borderWidth: ln ? 2.5 : 0, fill: ln, tension: 0.3, pointRadius: 0, borderRadius: 4 }] },
    options: { indexAxis: hb ? 'y' : 'x', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: dn, position: 'bottom' } },
      scales: dn ? {} : { x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }, y: { beginAtZero: true, ticks: { callback: (v) => (hb ? v : Number(v).toLocaleString('en-IN')) } } } },
  }));
}
function renderDashboard(spec, el) {
  const id = ++uid;
  const fmtV = (i) => (i.fmt === 'inr' ? inr(i.value) : num(i.value));
  el.innerHTML = `<h3 class="dash-title">${esc(spec.title)}</h3><div class="grid">${spec.widgets.map((w, i) =>
    w.type === 'kpis' ? `<div class="w wide"><h4>${esc(w.title)}</h4><div class="kpis">${w.items.map((k) => `<div class="kpi ${k.tone || ''}"><b>${fmtV(k)}</b><span>${esc(k.label)}</span></div>`).join('')}</div></div>`
    : w.type === 'table' ? `<div class="w wide"><h4>${esc(w.title)}</h4>${tableHtml(w.columns, w.rows)}</div>`
    : `<div class="w ${w.type === 'line' ? 'wide' : ''}"><h4>${esc(w.title)}</h4><div class="cv"><canvas id="c${id}-${i}"></canvas></div></div>`).join('')}</div>`
    + (spec.skipped?.length ? `<p class="muted">Hidden for your role: ${esc(spec.skipped.map((s) => s.metric).join(', '))}</p>` : '');
  spec.widgets.forEach((w, i) => { if (['line', 'bar', 'hbar', 'doughnut'].includes(w.type)) drawChart($(`#c${id}-${i}`, el), w); });
}

function uploadCard(ds) {
  const el = document.createElement('div'); el.className = 'card up';
  const cols = ds === 'sales' ? 'order_id, sku, qty, unit_price, channel, city, sold_at' : 'sku, name, category, price, cost, stock, reorder_level, status';
  el.innerHTML = `<h4>Upload ${ds === 'sales' ? 'sales' : 'inventory'} file</h4><p class="muted" style="margin:0">.xlsx or .csv, up to 5 MB. Columns: ${cols}. Existing SKUs are updated, new SKUs are created.</p>
    <div class="row"><input type="file" accept=".xlsx,.csv" aria-label="File"><button class="btn primary">Upload</button><button class="btn" data-t>Get template</button></div><div class="res"></div>`;
  const inp = $('input', el), btn = $('.primary', el), res = $('.res', el);
  $('[data-t]', el).onclick = () => download(`/api/import/template/${ds}.xlsx`).catch((e) => toast(e.message, true));
  btn.onclick = async () => {
    if (!inp.files[0]) return toast('Choose a file first', true);
    const f = new FormData(); f.append('file', inp.files[0]); btn.disabled = true;
    try {
      const r = await api(`/import/${ds}`, { method: 'POST', form: f });
      res.innerHTML = `<p><span class="tag ok">${r.created} created</span> ${r.updated !== undefined ? `<span class="tag">${r.updated} updated</span>` : ''} <span class="tag ${r.errors.length ? 'out' : ''}">${r.errors.length} errors</span></p>${r.errors.length ? tableHtml(['Row', 'SKU', 'Problem'], r.errors.slice(0, 50).map((e) => [e.row, e.sku || '', e.error])) : ''}`;
      toast('Import finished');
    } catch (e) { res.innerHTML = `<p class="err">${esc(e.message)}</p>`; } finally { btn.disabled = false; }
  };
  return el;
}

function openModal(html, onMount) {
  const m = $('#modal'); m.innerHTML = html; if (!m.open) m.showModal();
  m.querySelectorAll('[data-close]').forEach((b) => (b.onclick = (e) => { e.preventDefault(); m.close(); }));
  onMount?.(m);
}

/* ---------- pages ---------- */
const pages = {};
const view = () => $('#view');
const head = (t, sub, extra = '') => `<header class="ph"><div><h1>${t}</h1><p>${sub}</p></div>${extra}</header>`;

pages.dashboard = async () => {
  view().innerHTML = head('Overview', 'Live sales and stock health.', `<label>Period<select id="days"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select></label>`) + '<div id="dash" class="muted">Loading…</div>';
  const load = async () => { state.charts.forEach((c) => c.destroy()); state.charts = []; renderDashboard(await api(`/dashboard?days=${$('#days').value}&title=Dashboard`), $('#dash')); };
  $('#days').onchange = () => load().catch((e) => toast(e.message, true)); await load();
};

const EXAMPLES = ['Show products running low on stock', 'Build a sales dashboard for the last 30 days', 'Build an inventory dashboard', 'Sales by city last 14 days', 'Update price of BT-AD141 to 1199', 'Restock 25 units of BT-AD141', 'Add product sku=BT-DEMO-1 name="boAt Demo Buds" category="True Wireless Earbuds" price=1499 cost=700 stock=40', 'Delete product BT-DEMO-1', 'Export inventory as Excel', 'Upload sales data'];
pages.ask = () => {
  view().innerHTML = head('Ask', 'Run CRUD, uploads, downloads and dashboards in plain English.') +
    `<div class="chips">${EXAMPLES.map((e) => `<button class="chip" type="button">${esc(e)}</button>`).join('')}</div><div class="chat" id="chat"></div>
     <form class="cmd" id="pf"><input id="pi" maxlength="1000" autocomplete="off" placeholder="Try: build a sales dashboard for 30 days" aria-label="Prompt"><button class="btn primary">Run</button></form>`;
  const chat = $('#chat');
  const send = async (text) => {
    chat.insertAdjacentHTML('beforeend', `<div class="msg u">${esc(text)}</div>`);
    const box = document.createElement('div'); box.className = 'msg a'; box.innerHTML = '<span class="muted">Working…</span>'; chat.appendChild(box);
    box.scrollIntoView({ block: 'end', behavior: 'smooth' });
    try {
      const r = await api('/prompt', { method: 'POST', body: { prompt: text, history: state.chat.slice(-6) } });
      state.chat.push({ role: 'user', content: text }, { role: 'assistant', content: r.message || '' });
      box.innerHTML = `<div class="${r.error ? 'err' : ''}">${esc(r.message || '')}</div>`;
      if (r.steps?.length) box.insertAdjacentHTML('beforeend', `<div class="steps">${r.steps.map((s) => `<span class="tag ${s.ok ? 'ok' : 'out'}" title="${esc(JSON.stringify(s.input))}">${s.ok ? '✓' : '✗'} ${esc(s.tool)}</span>`).join('')}<span class="tag">${r.mode === 'claude' ? 'Claude' : 'rule engine'}</span></div>`);
      if (r.table) box.insertAdjacentHTML('beforeend', (r.table.note ? `<span class="muted">${esc(r.table.note)}</span>` : '') + tableHtml(r.table.columns, r.table.rows));
      if (r.dashboard) { const d = document.createElement('div'); box.appendChild(d); renderDashboard(r.dashboard, d); }
      if (r.download) { const b = document.createElement('button'); b.className = 'btn primary'; b.textContent = `Download ${r.download.dataset}.${r.download.format}`; b.onclick = () => download(r.download.download_url).catch((e) => toast(e.message, true)); box.appendChild(b); }
      if (r.ui?.ui === 'open_upload') box.appendChild(uploadCard(r.ui.dataset));
    } catch (e) { box.innerHTML = `<span class="err">${esc(e.message)}</span>`; }
    box.scrollIntoView({ block: 'nearest' });
  };
  $('#pf').onsubmit = (e) => { e.preventDefault(); const v = $('#pi').value.trim(); if (v) { $('#pi').value = ''; send(v); } };
  view().querySelectorAll('.chip').forEach((c) => (c.onclick = () => { $('#pi').value = c.textContent; $('#pi').focus(); }));
};

let pq = { search: '', category: '', low: false, offset: 0 };
pages.products = async () => {
  const cats = await api('/categories');
  view().innerHTML = head('Products', 'Catalog, pricing and stock.', can('products:write') ? '<button class="btn primary" id="add">Add product</button>' : '') +
    `<div class="row" style="margin-bottom:14px"><input id="q" placeholder="Search name, SKU, category" value="${esc(pq.search)}" aria-label="Search"><select id="cat" aria-label="Category"><option value="">All categories</option>${cats.map((c) => `<option ${c.category === pq.category ? 'selected' : ''}>${esc(c.category)}</option>`).join('')}</select><label class="row"><input type="checkbox" id="low" ${pq.low ? 'checked' : ''}> Low stock only</label></div><div id="plist"></div>`;
  const load = async () => {
    const qs = new URLSearchParams({ limit: 25, offset: pq.offset, sort: 'sku' }); if (pq.search) qs.set('search', pq.search); if (pq.category) qs.set('category', pq.category); if (pq.low) qs.set('low_stock', 'true');
    const r = await api('/products?' + qs);
    const act = (p) => [can('products:write') && `<button class="btn sm" data-a="edit" data-s="${esc(p.sku)}">Edit</button>`, can('inventory:adjust') && `<button class="btn sm" data-a="stock" data-s="${esc(p.sku)}">Stock</button>`, can('products:delete') && `<button class="btn sm danger" data-a="del" data-s="${esc(p.sku)}">Delete</button>`].filter(Boolean).join(' ');
    $('#plist').innerHTML = `<div class="tw"><table><thead><tr><th>SKU</th><th>Product</th><th>Category</th><th class="right">Price</th><th class="right">Stock</th><th>Status</th><th></th></tr></thead><tbody>${r.items.map((p) => `<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td>${esc(p.category)}</td><td class="right">${inr(p.price)}</td><td class="right"><span class="tag ${p.stock === 0 ? 'out' : p.stock <= p.reorder_level ? 'low' : 'ok'}">${p.stock}</span></td><td>${esc(p.status)}</td><td>${act(p)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No products match.</td></tr>'}</tbody></table></div>
      <div class="row" style="margin-top:12px;justify-content:space-between"><span class="muted">${r.total} products</span><span class="row"><button class="btn sm" id="prev" ${pq.offset ? '' : 'disabled'}>Previous</button><button class="btn sm" id="next" ${pq.offset + 25 < r.total ? '' : 'disabled'}>Next</button></span></div>`;
    $('#prev').onclick = () => { pq.offset = Math.max(0, pq.offset - 25); load(); }; $('#next').onclick = () => { pq.offset += 25; load(); };
    $('#plist').querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => rowAction(b.dataset.a, b.dataset.s, r.items.find((x) => x.sku === b.dataset.s), load)));
  };
  let t; $('#q').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { pq.search = e.target.value; pq.offset = 0; load().catch((x) => toast(x.message, true)); }, 250); };
  $('#cat').onchange = (e) => { pq.category = e.target.value; pq.offset = 0; load(); }; $('#low').onchange = (e) => { pq.low = e.target.checked; pq.offset = 0; load(); };
  if ($('#add')) $('#add').onclick = () => productForm(null, load);
  await load();
};
function productForm(p, done) {
  const v = (k, d = '') => esc(p?.[k] ?? d);
  openModal(`<form id="pform"><h3>${p ? 'Edit ' + esc(p.sku) : 'Add product'}</h3>
    <div class="two"><label>SKU<input name="sku" value="${v('sku')}" ${p ? 'readonly' : 'required'} maxlength="40"></label><label>Category<input name="category" value="${v('category')}" required></label></div>
    <label>Name<input name="name" value="${v('name')}" required></label>
    <div class="two"><label>Price (₹)<input name="price" type="number" min="0" step="0.01" value="${v('price')}" required></label><label>Cost (₹)<input name="cost" type="number" min="0" step="0.01" value="${v('cost', 0)}"></label></div>
    <div class="two"><label>Stock<input name="stock" type="number" min="0" step="1" value="${v('stock', 0)}"></label><label>Reorder at<input name="reorder_level" type="number" min="0" step="1" value="${v('reorder_level', 10)}"></label></div>
    <label>Status<select name="status">${['active', 'draft', 'archived'].map((s) => `<option ${p?.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
    <div class="row"><button class="btn primary">Save</button><button class="btn" data-close>Cancel</button></div></form>`, (m) => {
    $('#pform', m).onsubmit = async (e) => {
      e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      try { await api(p ? `/products/${encodeURIComponent(p.sku)}` : '/products', { method: p ? 'PUT' : 'POST', body: d }); m.close(); toast('Saved'); done(); } catch (x) { toast(x.message, true); }
    };
  });
}
async function rowAction(a, sku, p, reload) {
  try {
    if (a === 'edit') productForm(p, reload);
    else if (a === 'del') { if (confirm(`Delete ${sku}? This cannot be undone.`)) { await api(`/products/${encodeURIComponent(sku)}`, { method: 'DELETE' }); toast('Deleted'); reload(); } }
    else openModal(`<form id="sf"><h3>Adjust stock: ${esc(sku)}</h3><p class="muted">Currently ${p.stock} units. Use a negative number to remove stock.</p><label>Change<input name="delta" type="number" step="1" required autofocus></label><label>Reason<input name="reason" maxlength="100"></label><div class="row"><button class="btn primary">Apply</button><button class="btn" data-close>Cancel</button></div></form>`, (m) => {
      $('#sf', m).onsubmit = async (e) => { e.preventDefault(); try { const r = await api(`/products/${encodeURIComponent(sku)}/adjust`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); m.close(); toast(`${sku}: ${r.previous_stock} → ${r.stock}`); reload(); } catch (x) { toast(x.message, true); } };
    });
  } catch (x) { toast(x.message, true); }
}

pages.sales = async () => {
  view().innerHTML = head('Sales', 'Revenue trends and the latest orders.') + '<div id="sd" class="muted">Loading…</div><h3 style="margin:24px 0 10px">Latest order lines</h3><div id="sl"></div>';
  const [d, s] = await Promise.all([api('/dashboard?metrics=sales_kpis,revenue_trend,revenue_by_city,channel_mix&days=30&title=Last 30 days'), api('/sales?limit=50')]);
  renderDashboard(d, $('#sd'));
  $('#sl').innerHTML = tableHtml(['When', 'Order', 'SKU', 'Product', 'Qty', 'Revenue', 'Channel', 'City'], s.items.map((x) => [x.sold_at, x.order_id || '', x.sku, x.product || '', x.qty, inr(x.revenue), x.channel, x.city]));
};

pages.data = () => {
  view().innerHTML = head('Excel & CSV', 'Download current data or upload changes.') + `<div class="stack">
    <div class="card"><h4>Download</h4><p class="muted">Exports respect your role. Formula-like text is neutralised for safe opening in Excel.</p><div class="row">
      <button class="btn" data-d="products.xlsx">Inventory .xlsx</button><button class="btn" data-d="products.csv">Inventory .csv</button>${can('sales:read') ? '<button class="btn" data-d="sales.xlsx">Sales .xlsx</button><button class="btn" data-d="sales.csv">Sales .csv</button>' : ''}</div></div>
    <div id="ups" class="stack"></div></div>`;
  view().querySelectorAll('[data-d]').forEach((b) => (b.onclick = () => download(`/api/export/${b.dataset.d}`).catch((e) => toast(e.message, true))));
  if (can('data:import')) { $('#ups').append(uploadCard('products'), uploadCard('sales')); } else $('#ups').innerHTML = '<div class="card muted">Your role can download but not upload data.</div>';
};

pages.access = async () => {
  view().innerHTML = head('Access', 'People and AI agents, each limited by role.') + '<div class="stack"><div id="us"></div><div id="ag"></div></div>';
  const ROLES = ['admin', 'inventory_manager', 'analyst', 'viewer'];
  const loadUsers = async () => {
    const u = await api('/users');
    $('#us').innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:10px"><h3>Team</h3><button class="btn" id="nu">Add person</button></div><div class="tw"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Active</th></tr></thead><tbody>${u.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.email)}</td><td><select data-u="${x.id}" data-k="role">${ROLES.map((r) => `<option ${r === x.role ? 'selected' : ''}>${r}</option>`).join('')}</select></td><td><input type="checkbox" data-u="${x.id}" data-k="active" ${x.active ? 'checked' : ''} aria-label="Active"></td></tr>`).join('')}</tbody></table></div>`;
    $('#us').querySelectorAll('[data-u]').forEach((el) => (el.onchange = async () => { try { await api(`/users/${el.dataset.u}`, { method: 'PATCH', body: { [el.dataset.k]: el.type === 'checkbox' ? el.checked : el.value } }); toast('Updated'); } catch (e) { toast(e.message, true); loadUsers(); } }));
    $('#nu').onclick = () => openModal(`<form id="uf"><h3>Add person</h3><label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Password (min 8)<input name="password" type="password" minlength="8" required></label><label>Role<select name="role">${ROLES.map((r) => `<option>${r}</option>`).join('')}</select></label><div class="row"><button class="btn primary">Create</button><button class="btn" data-close>Cancel</button></div></form>`, (m) => { $('#uf', m).onsubmit = async (e) => { e.preventDefault(); try { await api('/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); m.close(); toast('Person added'); loadUsers(); } catch (x) { toast(x.message, true); } }; });
  };
  const loadAgents = async () => {
    const a = await api('/agents');
    $('#ag').innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:10px"><h3>AI agents</h3><button class="btn primary" id="na">Create agent</button></div><div class="tw"><table><thead><tr><th>Name</th><th>Client ID</th><th>Role</th><th>Last used</th><th>Status</th><th></th></tr></thead><tbody>${a.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.client_id)}</td><td>${esc(x.role)}</td><td>${esc(x.last_used_at || 'never')}</td><td><span class="tag ${x.active ? 'ok' : 'out'}">${x.active ? 'active' : 'revoked'}</span></td><td>${x.active ? `<button class="btn sm danger" data-r="${x.id}">Revoke</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    $('#ag').querySelectorAll('[data-r]').forEach((b) => (b.onclick = async () => { if (confirm('Revoke this agent? Its key stops working immediately.')) { await api(`/agents/${b.dataset.r}`, { method: 'DELETE' }); loadAgents(); } }));
    $('#na').onclick = () => openModal(`<form id="af"><h3>Create agent</h3><label>Name<input name="name" required placeholder="Restock bot"></label><label>Role<select name="role"><option>inventory_manager</option><option>analyst</option><option selected>viewer</option><option>admin</option></select></label><p class="muted">Give agents the least access they need.</p><div class="row"><button class="btn primary">Create</button><button class="btn" data-close>Cancel</button></div></form>`, (m) => {
      $('#af', m).onsubmit = async (e) => { e.preventDefault(); try {
        const c = await api('/agents', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); const o = location.origin;
        m.innerHTML = `<h3>Save these now</h3><p class="muted">The secret and key are shown once.</p><pre>${esc(`client_id:      ${c.client_id}\nclient_secret:  ${c.client_secret}\napi_key:        ${c.api_key}\n\ncurl ${o}/api/agent/inventory -H "Authorization: Bearer ${c.api_key}"`)}</pre><div class="row" style="margin-top:12px"><button class="btn primary" data-close>Done</button></div>`;
        m.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => { m.close(); loadAgents(); }));
      } catch (x) { toast(x.message, true); } };
    });
  };
  await Promise.all([loadUsers(), loadAgents()]);
};

pages.audit = async () => {
  view().innerHTML = head('Audit log', 'Every write, login and blocked attempt, by people and agents.') + '<div id="al"></div>';
  const rows = await api('/audit?limit=200');
  $('#al').innerHTML = tableHtml(['When (UTC)', 'Who', 'Type', 'Action', 'Source', 'Detail'], rows.map((r) => [r.created_at, r.actor, r.actor_type, r.action, r.source, r.detail.slice(0, 120)]));
};

/* ---------- shell / router ---------- */
const NAV = [['dashboard', 'Overview', 'dashboard:read'], ['ask', 'Ask', 'prompt:use'], ['products', 'Products', 'products:read'], ['sales', 'Sales', 'sales:read'], ['data', 'Excel & CSV', 'products:read'], ['access', 'Access', 'users:manage'], ['audit', 'Audit log', 'audit:read']];
const ROLE_LABEL = { admin: 'Admin', inventory_manager: 'Inventory manager', analyst: 'Analyst', viewer: 'Viewer' };

async function route() {
  if (!state.token) return;
  const items = NAV.filter((n) => can(n[2]));
  const page = (location.hash.slice(2) || items[0]?.[0] || 'dashboard');
  const key = items.find((n) => n[0] === page) ? page : items[0][0];
  document.querySelectorAll('.side a').forEach((a) => a.classList.toggle('on', a.dataset.p === key));
  state.charts.forEach((c) => c.destroy()); state.charts = [];
  try { await pages[key](); } catch (e) { view().innerHTML = `<div class="card err">${esc(e.message)}</div>`; }
}

const DEMO = [['Admin', 'admin@boat-demo.com', 'Admin@123'], ['Inventory manager', 'manager@boat-demo.com', 'Manager@123'], ['Analyst', 'analyst@boat-demo.com', 'Analyst@123'], ['Viewer', 'viewer@boat-demo.com', 'Viewer@123']];
function render() {
  if (!state.token || !state.me) {
    app.innerHTML = `<div class="login"><section class="hero"><h1>Stock that answers back.</h1><p>The boAt Lifestyle inventory console. Type what you need, upload a sheet, or hand the keys to an agent.</p></section>
      <form class="card" id="lf"><h2>Sign in</h2><label>Email<input name="email" type="email" required autocomplete="username"></label><label>Password<input name="password" type="password" required autocomplete="current-password"></label><button class="btn primary">Sign in</button><div id="le" class="err" role="alert"></div>
      <div class="demo"><p>Demo accounts. Pick a role to fill the form:</p><div>${DEMO.map((d, i) => `<button type="button" class="chip" data-i="${i}">${d[0]}</button>`).join('')}</div></div></form></div>`;
    app.querySelectorAll('[data-i]').forEach((b) => (b.onclick = () => { const d = DEMO[b.dataset.i]; $('[name=email]').value = d[1]; $('[name=password]').value = d[2]; }));
    $('#lf').onsubmit = async (e) => {
      e.preventDefault(); $('#le').textContent = '';
      try { const r = await api('/auth/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); state.token = r.token; state.me = r.user; localStorage.setItem('tok', r.token); localStorage.setItem('me', JSON.stringify(r.user)); location.hash = ''; render(); }
      catch (x) { $('#le').textContent = x.message; }
    };
    return;
  }
  app.innerHTML = `<div class="shell"><aside class="side"><div class="brand">boAt<span>inventory</span></div><nav>${NAV.filter((n) => can(n[2])).map((n) => `<a href="#/${n[0]}" data-p="${n[0]}">${n[1]}</a>`).join('')}</nav><div class="who"><b>${esc(state.me.name)}</b>${ROLE_LABEL[state.me.role]}<br><button id="lo">Sign out</button></div></aside><main id="view"></main></div>`;
  $('#lo').onclick = logout;
  route();
}
window.addEventListener('hashchange', route);
(async () => { if (state.token) { try { const me = await api('/auth/me'); state.me = { ...state.me, ...me }; localStorage.setItem('me', JSON.stringify(state.me)); } catch { /* logout handled in api() */ } } render(); })();
