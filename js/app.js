(() => {
  'use strict';

  const SETTINGS_KEY = 'mt-settings-v1';
  const OPS_KEY = 'mt-pending-v1';
  const DEFAULT_REPO = 'Geopromilton/Manuscript-Tracker';
  const ROLES = ['Corresponding', 'Co-author', 'Confirm role'];
  const STATUS_META = {
    'Submitted': '#2563eb',
    'Revision required': '#d97706',
    'Revision due': '#d97706',
    'Decision received (outcome unread)': '#7c3aed',
    'Transfer offered': '#0d9488',
    'Accepted': '#16a34a',
    'Rejected': '#dc2626',
    'Withdrawn': '#6b7280',
    'Confirmation pending': '#64748b',
  };
  const STATUSES = Object.keys(STATUS_META);
  const PRIORITIES = ['Urgent', 'High', 'Normal'];
  const PRIORITY_COLOR = { Urgent: '#dc2626', High: '#d97706', Normal: '#94a3b8' };
  const FIELDS = [
    'no', 'role', 'journal', 'title', 'manuscriptId', 'submitted',
    'latestEvent', 'eventDate', 'status', 'nextAction', 'priority', 'threads',
  ];
  const ALL_FIELDS = [...FIELDS, 'needsAction'];
  const TITLES = { dashboard: 'Dashboard', table: 'Manuscripts', board: 'Pipeline board' };

  const state = {
    base: [],     // records as stored in the repository
    ops: [],      // unsaved changes made in this browser
    records: [],  // base with ops applied: what the screen shows
    view: 'dashboard',
    months: 6,
    sortKey: 'no',
    sortDir: 1,
    editingId: null,
    charts: {},
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const colorOf = (s) => STATUS_META[s] || '#64748b';
  const pill = (s) => `<span class="pill" style="--c:${colorOf(s)}">${esc(s)}</span>`;
  const prioChip = (p) => `<span class="prio ${esc(p).toLowerCase()}">${esc(p)}</span>`;
  const ttl = (t) => (!t || /^Not captured/.test(t) ? '<span class="nc">Title not captured</span>' : esc(t));
  const priorityRank = (p) => ({ Urgent: 0, High: 1, Normal: 2 }[p] ?? 3);

  const sortVal = (r, k) => {
    if (k === 'priority') return priorityRank(r.priority);
    if (k === 'status') return STATUSES.indexOf(r.status);
    return r[k] ?? '';
  };
  const compare = (a, b) => (typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a).localeCompare(String(b), undefined, { numeric: true }));

  // ---------- time window ----------

  const ISO_DATE = /^(\d{4}-\d{2}-\d{2})/;

  function recordDate(r) {
    const m = ISO_DATE.exec(r.eventDate || '') || ISO_DATE.exec(r.submitted || '');
    return m ? m[1] : null;
  }

  function cutoffISO() {
    if (!state.months) return null;
    const d = new Date();
    d.setMonth(d.getMonth() - state.months);
    return d.toISOString().slice(0, 10);
  }

  // Undated records are kept, so nothing disappears silently.
  function inWindow(r) {
    const cut = cutoffISO();
    const d = recordDate(r);
    return !cut || !d || d >= cut;
  }

  const visible = () => state.records.filter(inWindow);

  function filtered() {
    const q = $('#search').value.trim().toLowerCase();
    const role = $('#filterRole').value;
    const status = $('#filterStatus').value;
    const prio = $('#filterPriority').value;
    const { sortKey: key, sortDir: dir } = state;
    return visible()
      .filter((r) => !role || r.role === role)
      .filter((r) => !status || r.status === status)
      .filter((r) => !prio || r.priority === prio)
      .filter((r) => !q || [r.no, r.journal, r.title, r.manuscriptId, r.nextAction, r.latestEvent]
        .join(' ').toLowerCase().includes(q))
      .sort((x, y) => compare(sortVal(x, key), sortVal(y, key)) * dir);
  }

  // ---------- settings and GitHub access ----------

  function loadSettings() {
    try {
      return { repo: DEFAULT_REPO, branch: 'main', token: '', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
    } catch (_) {
      return { repo: DEFAULT_REPO, branch: 'main', token: '' };
    }
  }

  function saveSettings(s) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  }

  const ghHeaders = (token) => ({
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  });

  const contentsUrl = (s) => `https://api.github.com/repos/${s.repo}/contents/data/manuscripts.json`;

  function decodeB64(b64) {
    const bytes = Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function encodeB64(text) {
    let bin = '';
    for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  // With a token, reads the repository copy directly (always fresh).
  // Without one, reads the published site, which can lag a few minutes.
  async function readRemote(s) {
    if (s.token) {
      const res = await fetch(`${contentsUrl(s)}?ref=${encodeURIComponent(s.branch)}`, {
        headers: ghHeaders(s.token), cache: 'no-store',
      });
      if (!res.ok) throw new Error(`GitHub read failed (${res.status})`);
      const body = await res.json();
      return { records: JSON.parse(decodeB64(body.content)), sha: body.sha };
    }
    const res = await fetch('data/manuscripts.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`data/manuscripts.json returned ${res.status}`);
    return { records: await res.json(), sha: null };
  }

  // ---------- changes (ops) ----------

  function applyOps(base, ops) {
    let list = base.map((r) => ({ ...r }));
    for (const op of ops) {
      if (op.type === 'add') {
        if (!list.some((r) => r.id === op.record.id)) list.push({ ...op.record });
      } else if (op.type === 'update') {
        const r = list.find((x) => x.id === op.id);
        if (r) Object.assign(r, op.fields);
      } else if (op.type === 'delete') {
        list = list.filter((x) => x.id !== op.id);
      }
    }
    return list;
  }

  function pushAdd(record) {
    state.ops.push({ type: 'add', record });
  }

  function pushUpdate(id, fields) {
    const pending = state.ops.find((o) => o.type === 'add' && o.record.id === id);
    if (pending) {
      Object.assign(pending.record, fields);
      return;
    }
    let op = state.ops.find((o) => o.type === 'update' && o.id === id);
    if (!op) {
      op = { type: 'update', id, fields: {} };
      state.ops.push(op);
    }
    Object.assign(op.fields, fields);
  }

  function pushDelete(id) {
    const wasLocal = state.ops.some((o) => o.type === 'add' && o.record.id === id);
    state.ops = state.ops.filter((o) => !(
      (o.type === 'add' && o.record.id === id) || (o.type === 'update' && o.id === id)
    ));
    if (!wasLocal) state.ops.push({ type: 'delete', id });
  }

  function recompute() {
    state.records = applyOps(state.base, state.ops);
    localStorage.setItem(OPS_KEY, JSON.stringify(state.ops));
    renderSyncBar();
  }

  function renderSyncBar() {
    const n = state.ops.length;
    $('#syncBar').hidden = n === 0;
    $('#pendingCount').textContent = `${n} unsaved change${n === 1 ? '' : 's'}`;
    $('#btnSave').textContent = loadSettings().token ? 'Save to GitHub' : 'Add token to save';
  }

  async function refreshFromGitHub({ quiet = false } = {}) {
    try {
      const remote = await readRemote(loadSettings());
      state.base = remote.records;
      recompute();
      renderAll();
      if (!quiet) toast('Refreshed from the repository');
    } catch (err) {
      toast(`Could not refresh: ${err.message}`);
    }
  }

  async function saveToGitHub() {
    const s = loadSettings();
    if (!s.token) {
      toast('Add a GitHub token in Settings to save');
      openSettings();
      return;
    }
    if (!state.ops.length) {
      toast('Nothing to save');
      return;
    }
    const btn = $('#btnSave');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        // Apply the changes to the latest repository copy so mail-sync updates survive.
        const remote = await readRemote(s);
        const next = applyOps(remote.records, state.ops);
        const res = await fetch(contentsUrl(s), {
          method: 'PUT',
          headers: { ...ghHeaders(s.token), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: `Dashboard update: ${state.ops.length} change${state.ops.length === 1 ? '' : 's'}`,
            content: encodeB64(`${JSON.stringify(next, null, 2)}\n`),
            sha: remote.sha,
            branch: s.branch,
          }),
        });
        if (res.status === 409 && attempt === 1) continue; // file moved underneath; reread and retry
        if (!res.ok) throw new Error(`GitHub save failed (${res.status})`);
        state.base = next;
        state.ops = [];
        recompute();
        renderAll();
        toast('Saved to GitHub. The site updates in about a minute.');
        break;
      }
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      renderSyncBar();
    }
  }

  // ---------- render ----------

  function scopeText(rows) {
    const total = state.records.length;
    if (!state.months) return `All time · ${rows.length} of ${total} records`;
    const label = new Date(`${cutoffISO()}T00:00:00`).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric',
    });
    return `Last ${state.months} months, since ${label} · ${rows.length} of ${total} records`;
  }

  function renderHeader(rows) {
    $('#pageTitle').textContent = TITLES[state.view];
    $('#scopeLabel').textContent = scopeText(rows);
  }

  function renderKpis(rows) {
    const n = rows.length;
    const count = (fn) => rows.filter(fn).length;
    const share = (k) => (n ? `${Math.round((k / n) * 100)}% of visible` : 'none in this window');
    const corr = count((r) => r.role === 'Corresponding');
    const co = count((r) => r.role === 'Co-author');
    const sub = count((r) => r.status === 'Submitted');
    const acc = count((r) => r.status === 'Accepted');
    const rej = count((r) => r.status === 'Rejected');
    const rev = count((r) => /^Revision/.test(r.status));
    const needs = state.records.filter((r) => r.needsAction).length;

    const cards = [
      ['Manuscripts', n, `${state.records.length} recorded in total`, '#1f3866'],
      ['Corresponding', corr, share(corr), '#2563eb'],
      ['Co-author', co, share(co), '#7c3aed'],
      ['Submitted', sub, share(sub), '#0ea5e9'],
      ['Accepted', acc, share(acc), '#16a34a'],
      ['Rejected', rej, share(rej), '#dc2626'],
      ['Revisions', rev, share(rev), '#d97706'],
      ['Needs my action', needs, 'always shown, any date', '#be123c'],
    ];

    $('#kpis').innerHTML = cards.map(([label, value, sub2, color]) => `
      <div class="kpi" style="--c:${color}">
        <span class="l">${esc(label)}</span>
        <span class="v">${value}</span>
        <span class="s">${esc(sub2)}</span>
      </div>`).join('');
  }

  function makeChart(id, type, labels, data, colors) {
    if (typeof Chart === 'undefined') return;
    if (state.charts[id]) state.charts[id].destroy();
    const isBar = type === 'bar';
    state.charts[id] = new Chart($(`#${id}`), {
      type,
      data: {
        labels,
        datasets: [{
          data,
          backgroundColor: colors,
          borderColor: '#ffffff',
          borderWidth: isBar ? 0 : 2,
          borderRadius: isBar ? 8 : 0,
          maxBarThickness: 44,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: isBar ? undefined : '68%',
        plugins: {
          legend: { display: !isBar, position: 'bottom', labels: { usePointStyle: true, padding: 16 } },
        },
        scales: isBar
          ? {
            x: { grid: { display: false } },
            y: { beginAtZero: true, ticks: { precision: 0 }, grid: { color: '#eef2f7' } },
          }
          : undefined,
      },
    });
  }

  function renderTimeline(rows) {
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth(), 1);
    let start;
    const cut = cutoffISO();
    if (cut) {
      start = new Date(`${cut}T00:00:00`);
    } else {
      const dates = state.records.map(recordDate).filter(Boolean).sort();
      start = dates.length ? new Date(`${dates[0]}T00:00:00`) : end;
    }
    start = new Date(start.getFullYear(), start.getMonth(), 1);

    const keys = [];
    for (let d = new Date(start); d <= end; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    const labels = keys.map((k) => {
      const [y, m] = k.split('-');
      return new Date(Number(y), Number(m) - 1, 1).toLocaleString('en-GB', { month: 'short', year: '2-digit' });
    });
    const data = keys.map((k) => rows.filter((r) => (recordDate(r) || '').startsWith(k)).length);
    makeChart('chartTimeline', 'bar', labels, data, '#3b5fb0');
  }

  function renderStatus(rows) {
    const present = STATUSES.filter((s) => rows.some((r) => r.status === s));
    makeChart(
      'chartStatus', 'doughnut', present,
      present.map((s) => rows.filter((r) => r.status === s).length),
      present.map(colorOf),
    );
  }

  function renderPipeline(rows) {
    const present = STATUSES
      .map((s) => ({ s, n: rows.filter((r) => r.status === s).length }))
      .filter((x) => x.n > 0);
    const max = Math.max(1, ...present.map((x) => x.n));
    $('#pipeline').innerHTML = present.length
      ? present.map(({ s, n }) => `
        <div class="pipe-row" style="--c:${colorOf(s)}">
          <span class="pipe-name"><span class="dot"></span>${esc(s)}</span>
          <span class="pipe-track"><span class="pipe-fill" style="width:${(n / max) * 100}%"></span></span>
          <span class="pipe-n">${n}</span>
        </div>`).join('')
      : '<div class="empty">No manuscripts in this window.</div>';
  }

  function renderActions() {
    const open = state.records
      .filter((r) => r.needsAction)
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority)
        || String(a.no).localeCompare(String(b.no), undefined, { numeric: true }));
    $('#actionSub').textContent = `${open.length} open · shown regardless of date`;
    $('#actions').innerHTML = open.length
      ? open.map((r) => `
        <button class="action" data-edit="${esc(r.id)}" style="--p:${PRIORITY_COLOR[r.priority] || '#94a3b8'}">
          <span class="t">${ttl(r.title)}</span>${prioChip(r.priority)}
          <span class="j">No. ${esc(r.no)} · ${esc(r.journal)}</span>
          <span class="n">${esc(r.nextAction)}</span>
        </button>`).join('')
      : '<div class="empty">Nothing waiting on you.</div>';
  }

  function renderTable(rows) {
    $('#count').textContent = `${rows.length} shown`;
    const body = $('#inventory tbody');
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="9"><div class="empty">No manuscripts match these filters.</div></td></tr>';
      return;
    }
    body.innerHTML = rows.map((r) => `
      <tr>
        <td>${esc(r.no)}</td>
        <td class="role">${esc(r.role)}</td>
        <td class="journal">${esc(r.journal)}</td>
        <td class="title">
          <div class="t">${ttl(r.title)}</div>
          ${r.manuscriptId && r.manuscriptId !== 'Not captured' ? `<div class="id">${esc(r.manuscriptId)}</div>` : ''}
        </td>
        <td>${pill(r.status)}</td>
        <td>${esc(r.latestEvent)}<div class="muted">${esc(r.eventDate)}</div></td>
        <td>${esc(r.nextAction)}</td>
        <td>${prioChip(r.priority)}</td>
        <td class="actions-col">
          <button data-edit="${esc(r.id)}">Edit</button>
          <button class="del" data-del="${esc(r.id)}">Delete</button>
        </td>
      </tr>`).join('');

    $$('#inventory thead th[data-sort]').forEach((th) => {
      if (th.dataset.sort === state.sortKey) th.dataset.dir = state.sortDir;
      else delete th.dataset.dir;
    });
  }

  function renderBoard(rows) {
    const present = STATUSES.filter((s) => rows.some((r) => r.status === s));
    $('#board').innerHTML = present.length
      ? present.map((s) => {
        const items = rows.filter((r) => r.status === s);
        return `
          <div class="col">
            <div class="col-head">${pill(s)}<span class="count">${items.length}</span></div>
            ${items.map((r) => `
              <button class="card-mini" data-edit="${esc(r.id)}">
                <div class="t">${ttl(r.title)}</div>
                <div class="j">No. ${esc(r.no)} · ${esc(r.journal)}</div>
                <div class="row">${prioChip(r.priority)}<span class="role">${esc(r.role)}</span></div>
                <div class="n">${esc(r.nextAction)}</div>
              </button>`).join('')}
          </div>`;
      }).join('')
      : '<div class="empty card">No manuscripts match these filters.</div>';
  }

  function renderAll() {
    const rows = visible();
    renderHeader(rows);
    renderKpis(rows);
    renderTimeline(rows);
    renderStatus(rows);
    renderPipeline(rows);
    renderActions();
    renderTable(filtered());
    renderBoard(filtered());
    renderSyncBar();
  }

  function renderLists() {
    renderHeader(visible());
    renderTable(filtered());
    renderBoard(filtered());
  }

  function setView(view) {
    state.view = view;
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    $$('.view').forEach((s) => s.classList.toggle('active', s.dataset.panel === view));
    renderHeader(visible());
  }

  // ---------- record form ----------

  function nextNo() {
    const max = Math.max(0, ...state.records.map((r) => parseInt(r.no, 10) || 0));
    return String(max + 1);
  }

  function openForm(rec) {
    const f = $('#form');
    f.reset();
    state.editingId = rec ? rec.id : null;
    $('#formTitle').textContent = rec ? `Edit No. ${rec.no}` : 'New manuscript';
    FIELDS.forEach((k) => { f.elements[k].value = rec?.[k] ?? ''; });
    f.elements.needsAction.checked = Boolean(rec?.needsAction);
    if (!rec) {
      f.elements.no.value = nextNo();
      f.elements.role.value = 'Corresponding';
      f.elements.status.value = 'Submitted';
      f.elements.priority.value = 'Normal';
    }
    $('#dlg').showModal();
    f.elements.journal.focus();
  }

  function onSave(e) {
    e.preventDefault();
    const f = $('#form');
    const data = {};
    FIELDS.forEach((k) => { data[k] = f.elements[k].value.trim(); });
    data.needsAction = f.elements.needsAction.checked;

    if (!data.no || !data.journal || !data.title) {
      toast('No., Journal and Title are required');
      return;
    }

    if (state.editingId) {
      // Store only the fields that changed, so automatic updates to other fields survive.
      const old = state.records.find((r) => r.id === state.editingId);
      const changed = {};
      ALL_FIELDS.forEach((k) => {
        const fallback = k === 'needsAction' ? false : '';
        if (data[k] !== (old?.[k] ?? fallback)) changed[k] = data[k];
      });
      if (Object.keys(changed).length) pushUpdate(state.editingId, changed);
    } else {
      pushAdd({ ...data, id: `m${Date.now().toString(36)}` });
    }
    $('#dlg').close();
    recompute();
    renderAll();
    toast(`Saved No. ${data.no} in this browser. Click "Save to GitHub" to publish.`);
  }

  // ---------- settings ----------

  function openSettings() {
    const s = loadSettings();
    const f = $('#settingsForm');
    f.elements.repo.value = s.repo;
    f.elements.branch.value = s.branch;
    f.elements.token.value = '';
    f.elements.token.placeholder = s.token ? 'Token saved. Leave blank to keep it.' : 'github_pat_…';
    $('#settings').showModal();
  }

  function onSettingsSave(e) {
    e.preventDefault();
    const f = $('#settingsForm');
    const current = loadSettings();
    saveSettings({
      repo: f.elements.repo.value.trim() || DEFAULT_REPO,
      branch: f.elements.branch.value.trim() || 'main',
      token: f.elements.token.value.trim() || current.token,
    });
    $('#settings').close();
    toast('Settings saved');
    refreshFromGitHub({ quiet: true });
  }

  // ---------- export / import ----------

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCsv() {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [ALL_FIELDS.join(',')];
    state.records.forEach((r) => lines.push(ALL_FIELDS.map((c) => cell(r[c])).join(',')));
    download('manuscripts.csv', lines.join('\n'), 'text/csv');
    toast('CSV downloaded');
  }

  function exportJson() {
    download('manuscripts.json', JSON.stringify(state.records, null, 2), 'application/json');
    toast('JSON downloaded');
  }

  // Turns an imported list into changes against what is on screen now.
  function replaceFromList(list) {
    const current = state.records;
    const ids = new Set(list.map((r) => r.id));
    current.filter((r) => !ids.has(r.id)).forEach((r) => pushDelete(r.id));
    list.forEach((r) => {
      const old = current.find((x) => x.id === r.id);
      if (!old) {
        pushAdd({ ...r });
        return;
      }
      const changed = {};
      ALL_FIELDS.forEach((k) => {
        if ((r[k] ?? '') !== (old[k] ?? '')) changed[k] = r[k];
      });
      if (Object.keys(changed).length) pushUpdate(r.id, changed);
    });
  }

  async function importJson(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data)) throw new Error('the file must contain a JSON array of records');
      if (!confirm(`Apply the ${data.length} records in this file? Records missing from it are marked for deletion until you save.`)) return;
      replaceFromList(data.map((r, i) => ({ id: `i${Date.now().toString(36)}${i}`, ...r })));
      recompute();
      renderAll();
      toast('Imported. Click "Save to GitHub" to publish.');
    } catch (err) {
      toast(`Import failed: ${err.message}`);
    }
  }

  // ---------- toast ----------

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3600);
  }

  // ---------- events ----------

  function bindEvents() {
    $$('.nav-item').forEach((btn) => btn.addEventListener('click', () => {
      setView(btn.dataset.view);
      renderLists();
    }));

    $$('#periodSeg button').forEach((btn) => btn.addEventListener('click', () => {
      state.months = Number(btn.dataset.months);
      $$('#periodSeg button').forEach((b) => b.classList.toggle('on', b === btn));
      renderAll();
    }));

    $('#search').addEventListener('input', renderLists);
    ['#filterRole', '#filterStatus', '#filterPriority'].forEach((sel) => $(sel).addEventListener('change', renderLists));

    $$('#inventory thead th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.sort;
      state.sortDir = key === state.sortKey ? -state.sortDir : 1;
      state.sortKey = key;
      renderLists();
    }));

    const onEdit = (e) => {
      const edit = e.target.closest('[data-edit]');
      const del = e.target.closest('[data-del]');
      if (edit) {
        openForm(state.records.find((r) => r.id === edit.dataset.edit));
      } else if (del) {
        const rec = state.records.find((r) => r.id === del.dataset.del);
        if (rec && confirm(`Delete No. ${rec.no}: ${rec.title}? It is removed on the next "Save to GitHub".`)) {
          pushDelete(rec.id);
          recompute();
          renderAll();
          toast(`Deleted No. ${rec.no} in this browser`);
        }
      }
    };
    $('#inventory tbody').addEventListener('click', onEdit);
    $('#board').addEventListener('click', onEdit);
    $('#actions').addEventListener('click', onEdit);

    $('#btnAdd').addEventListener('click', () => openForm(null));
    $('#btnClose').addEventListener('click', () => $('#dlg').close());
    $('#btnCancel').addEventListener('click', () => $('#dlg').close());
    $('#form').addEventListener('submit', onSave);

    $('#btnSave').addEventListener('click', saveToGitHub);
    $('#btnDiscard').addEventListener('click', () => {
      if (!confirm(`Discard ${state.ops.length} unsaved change(s)?`)) return;
      state.ops = [];
      recompute();
      renderAll();
      toast('Unsaved changes discarded');
    });
    $('#btnRefresh').addEventListener('click', () => refreshFromGitHub());

    $('#btnSettings').addEventListener('click', openSettings);
    $('#btnSettingsCancel').addEventListener('click', () => $('#settings').close());
    $('#btnSettingsClose').addEventListener('click', () => $('#settings').close());
    $('#settingsForm').addEventListener('submit', onSettingsSave);
    $('#btnForgetToken').addEventListener('click', () => {
      saveSettings({ ...loadSettings(), token: '' });
      $('#settings').close();
      toast('Token removed from this browser');
      renderSyncBar();
    });

    $('#btnExportCsv').addEventListener('click', exportCsv);
    $('#btnExportJson').addEventListener('click', exportJson);
    $('#fileImport').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) importJson(file);
    });
  }

  function populateControls() {
    const opts = (list) => list.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    $('#filterRole').innerHTML = '<option value="">All roles</option>' + opts(ROLES);
    $('#filterStatus').innerHTML = '<option value="">All statuses</option>' + opts(STATUSES);
    $('#filterPriority').innerHTML = '<option value="">All priorities</option>' + opts(PRIORITIES);
    $('#form').elements.role.innerHTML = opts(ROLES);
    $('#form').elements.status.innerHTML = opts(STATUSES);
    $('#form').elements.priority.innerHTML = opts(PRIORITIES);
  }

  async function init() {
    if (typeof Chart !== 'undefined') {
      Chart.defaults.font.family = "'Times New Roman', Times, serif";
      Chart.defaults.color = '#64748b';
    }
    populateControls();
    bindEvents();
    try {
      state.ops = JSON.parse(localStorage.getItem(OPS_KEY) || '[]');
    } catch (_) {
      state.ops = [];
    }
    const remote = await readRemote(loadSettings());
    state.base = remote.records;
    recompute();
    renderAll();
  }

  init().catch((err) => {
    document.querySelector('.content main').insertAdjacentHTML(
      'afterbegin',
      `<p class="error">Could not load the data: ${esc(err.message)}. Open the site over http (GitHub Pages or a local server), not as a file.</p>`,
    );
  });
})();
