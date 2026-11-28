(() => {
  'use strict';

  const STORE_KEY = 'manuscript-tracker-v1';
  const ROLES = ['Corresponding', 'Co-author', 'Confirm role'];
  const STATUSES = [
    'Submitted',
    'Revision required',
    'Revision due',
    'Decision received (outcome unread)',
    'Transfer offered',
    'Accepted',
    'Rejected',
    'Confirmation pending',
  ];
  const PRIORITIES = ['Urgent', 'High', 'Normal'];
  const FIELDS = [
    'no', 'role', 'journal', 'title', 'manuscriptId', 'submitted',
    'latestEvent', 'eventDate', 'status', 'nextAction', 'priority', 'threads',
  ];
  const EXPORT_COLS = [...FIELDS, 'needsAction'];
  const PALETTE = ['#1f3866', '#3d5a94', '#6f8cc0', '#a3b6d9', '#c9d5ea', '#8a6d3b', '#b7792b', '#5d7a5a'];

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  let records = [];
  let sortKey = 'no';
  let sortDir = 1;
  let editingId = null;
  const charts = {};

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const options = (list, selected) => list
    .map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`)
    .join('');

  const statusClass = (s) => {
    if (s === 'Accepted') return 'good';
    if (s === 'Rejected') return 'bad';
    if (s === 'Submitted') return 'info';
    if (/^(Revision|Transfer|Decision)/.test(s)) return 'warn';
    return 'neutral';
  };

  const priorityRank = (p) => ({ Urgent: 0, High: 1, Normal: 2 }[p] ?? 3);

  // ---------- data ----------

  async function loadRecords() {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved) {
      try {
        records = JSON.parse(saved);
        return;
      } catch (_) {
        localStorage.removeItem(STORE_KEY);
      }
    }
    const res = await fetch('data/manuscripts.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`data/manuscripts.json returned ${res.status}`);
    records = await res.json();
  }

  function persist() {
    localStorage.setItem(STORE_KEY, JSON.stringify(records));
  }

  function nextNo() {
    const max = Math.max(0, ...records.map((r) => parseInt(r.no, 10) || 0));
    return String(max + 1);
  }

  // ---------- rendering ----------

  function render() {
    renderDashboard();
    renderInventory();
  }

  function renderDashboard() {
    const count = (fn) => records.filter(fn).length;
    const kpis = [
      ['Total manuscripts', records.length],
      ['Corresponding', count((r) => r.role === 'Corresponding')],
      ['Co-author', count((r) => r.role === 'Co-author')],
      ['Submitted', count((r) => r.status === 'Submitted')],
      ['Accepted', count((r) => r.status === 'Accepted')],
      ['Rejected', count((r) => r.status === 'Rejected')],
      ['Transfer offered', count((r) => r.status === 'Transfer offered')],
      ['Revision due or required', count((r) => /^Revision/.test(r.status))],
      ['Needs my action', count((r) => r.needsAction)],
    ];
    $('#kpis').innerHTML = kpis
      .map(([label, value]) => `<div class="kpi"><span class="v">${value}</span><span class="l">${esc(label)}</span></div>`)
      .join('');

    const statusLabels = STATUSES.filter((s) => count((r) => r.status === s) > 0);
    makeChart('chartStatus', 'bar', statusLabels,
      statusLabels.map((s) => count((r) => r.status === s)));

    const roleLabels = ROLES.filter((r) => count((x) => x.role === r) > 0);
    makeChart('chartRole', 'doughnut', roleLabels,
      roleLabels.map((r) => count((x) => x.role === r)));

    const open = records
      .filter((r) => r.needsAction)
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));

    $('#actions').innerHTML = `
      <thead><tr><th>No.</th><th>Journal</th><th>Manuscript</th><th>Next action</th><th>Priority</th></tr></thead>
      <tbody>${open.length ? open.map((r) => `
        <tr>
          <td>${esc(r.no)}</td>
          <td>${esc(r.journal)}</td>
          <td>${esc(r.title)}</td>
          <td>${esc(r.nextAction)}</td>
          <td><span class="prio ${esc(r.priority).toLowerCase()}">${esc(r.priority)}</span></td>
        </tr>`).join('') : '<tr><td colspan="5">Nothing waiting on you.</td></tr>'}
      </tbody>`;
  }

  function makeChart(id, type, labels, data) {
    if (typeof Chart === 'undefined') return;
    if (charts[id]) charts[id].destroy();
    const isBar = type === 'bar';
    charts[id] = new Chart($(`#${id}`), {
      type,
      data: {
        labels,
        datasets: [{
          data,
          backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length]),
          borderColor: '#ffffff',
          borderWidth: 1,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: isBar ? 'y' : 'x',
        plugins: { legend: { display: !isBar, position: 'bottom' } },
        scales: isBar ? { x: { beginAtZero: true, ticks: { precision: 0 } } } : undefined,
      },
    });
  }

  function filteredRecords() {
    const q = $('#search').value.trim().toLowerCase();
    const role = $('#filterRole').value;
    const status = $('#filterStatus').value;
    const priority = $('#filterPriority').value;
    return records
      .filter((r) => !role || r.role === role)
      .filter((r) => !status || r.status === status)
      .filter((r) => !priority || r.priority === priority)
      .filter((r) => !q || [r.journal, r.title, r.manuscriptId, r.nextAction, r.latestEvent]
        .join(' ').toLowerCase().includes(q))
      .sort((a, b) => sortDir * String(a[sortKey] ?? '')
        .localeCompare(String(b[sortKey] ?? ''), undefined, { numeric: true }));
  }

  function renderInventory() {
    const rows = filteredRecords();
    $('#count').textContent =
      `${rows.length} of ${records.length} records. Edits are saved in this browser; export JSON and commit it to data/manuscripts.json to share them.`;

    $('#inventory tbody').innerHTML = rows.map((r) => `
      <tr>
        <td>${esc(r.no)}</td>
        <td>${esc(r.role)}</td>
        <td>${esc(r.journal)}</td>
        <td class="title">${esc(r.title)}</td>
        <td class="mono">${esc(r.manuscriptId)}</td>
        <td><span class="badge ${statusClass(r.status)}">${esc(r.status)}</span></td>
        <td>${esc(r.latestEvent)}</td>
        <td>${esc(r.eventDate)}</td>
        <td>${esc(r.nextAction)}</td>
        <td><span class="prio ${esc(r.priority).toLowerCase()}">${esc(r.priority)}</span></td>
        <td class="rowbtns">
          <button data-edit="${esc(r.id)}">Edit</button>
          <button class="danger" data-del="${esc(r.id)}">Delete</button>
        </td>
      </tr>`).join('');

    $$('#inventory thead th[data-sort]').forEach((th) => {
      const key = th.dataset.sort;
      th.textContent = th.textContent.replace(/ [▲▼]$/, '');
      if (key === sortKey) th.textContent += sortDir === 1 ? ' ▲' : ' ▼';
    });
  }

  // ---------- form ----------

  function openForm(rec) {
    const f = $('#form');
    f.reset();
    editingId = rec ? rec.id : null;
    $('#formTitle').textContent = rec ? `Edit No. ${rec.no}` : 'Add manuscript';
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
      alert('No., Journal and Title are required.');
      return;
    }

    if (editingId) {
      const i = records.findIndex((r) => r.id === editingId);
      if (i !== -1) records[i] = { ...data, id: editingId };
    } else {
      records.push({ ...data, id: `m${Date.now().toString(36)}` });
    }
    persist();
    $('#dlg').close();
    render();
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
    const lines = [EXPORT_COLS.join(',')];
    records.forEach((r) => lines.push(EXPORT_COLS.map((c) => cell(r[c])).join(',')));
    download('manuscripts.csv', lines.join('\n'), 'text/csv');
  }

  function exportJson() {
    download('manuscripts.json', JSON.stringify(records, null, 2), 'application/json');
  }

  async function importJson(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data)) throw new Error('The file must contain a JSON array of records.');
      if (!confirm(`Replace the ${records.length} current records with the ${data.length} records in this file?`)) return;
      records = data.map((r, i) => ({ id: `i${i}${Date.now().toString(36)}`, ...r }));
      persist();
      render();
    } catch (err) {
      alert(`Import failed: ${err.message}`);
    }
  }

  // ---------- events ----------

  function bindEvents() {
    $$('.tab').forEach((btn) => btn.addEventListener('click', () => {
      $$('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
      if (btn.dataset.tab === 'inventory') renderInventory();
    }));

    ['#search', '#filterRole', '#filterStatus', '#filterPriority']
      .forEach((sel) => $(sel).addEventListener('input', renderInventory));

    $$('#inventory thead th[data-sort]').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.sort;
      sortDir = key === sortKey ? -sortDir : 1;
      sortKey = key;
      renderInventory();
    }));

    $('#inventory tbody').addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit]');
      const del = e.target.closest('[data-del]');
      if (edit) {
        openForm(records.find((r) => r.id === edit.dataset.edit));
      } else if (del) {
        const rec = records.find((r) => r.id === del.dataset.del);
        if (rec && confirm(`Delete No. ${rec.no}: ${rec.title}?`)) {
          records = records.filter((r) => r.id !== rec.id);
          persist();
          render();
        }
      }
    });

    $('#btnAdd').addEventListener('click', () => openForm(null));
    $('#btnCancel').addEventListener('click', () => $('#dlg').close());
    $('#form').addEventListener('submit', onSave);
    $('#btnExportCsv').addEventListener('click', exportCsv);
    $('#btnExportJson').addEventListener('click', exportJson);
    $('#fileImport').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) importJson(file);
    });
    $('#btnReset').addEventListener('click', async () => {
      if (!confirm('Discard edits made in this browser and reload the data from data/manuscripts.json?')) return;
      localStorage.removeItem(STORE_KEY);
      await loadRecords();
      render();
    });
  }

  function populateControls() {
    $('#filterRole').innerHTML = '<option value="">All roles</option>' + options(ROLES);
    $('#filterStatus').innerHTML = '<option value="">All statuses</option>' + options(STATUSES);
    $('#filterPriority').innerHTML = '<option value="">All priorities</option>' + options(PRIORITIES);
    $('#form').elements.role.innerHTML = options(ROLES);
    $('#form').elements.status.innerHTML = options(STATUSES);
    $('#form').elements.priority.innerHTML = options(PRIORITIES);
  }

  async function init() {
    populateControls();
    bindEvents();
    await loadRecords();
    render();
  }

  init().catch((err) => {
    document.querySelector('main').insertAdjacentHTML(
      'afterbegin',
      `<p class="error">Could not load the data: ${esc(err.message)}. Open the site over http (GitHub Pages or a local server), not as a file.</p>`,
    );
  });
})();
