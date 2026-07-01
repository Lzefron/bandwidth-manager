document.getElementById('btn-min').addEventListener('click', () => window.api.winMinimize());
document.getElementById('btn-max').addEventListener('click', () => window.api.winMaximize());
document.getElementById('btn-close').addEventListener('click', () => window.api.winClose());

let baseUrl = '';
let currentPriorityPid = null;
let pollTimer = null;

const banner = document.getElementById('status-banner');
const tbody = document.getElementById('proc-tbody');
const emptyState = document.getElementById('empty-state');
const priorityLabel = document.getElementById('priority-label');
const clearPriorityBtn = document.getElementById('btn-clear-priority');
const throttleSelect = document.getElementById('throttle-select');

function formatBytes(bytesPerSec) {
  if (bytesPerSec < 1024) return `${bytesPerSec} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatTotal(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function setBanner(state, message) {
  banner.className = `status-banner state-${state}`;
  banner.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = message;
  banner.appendChild(text);
  if (state === 'error') {
    const retryBtn = document.createElement('button');
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', () => {
      setBanner('starting', 'Retrying elevation...');
      window.api.startBackend();
    });
    banner.appendChild(retryBtn);
  }
}

window.api.onEngineStatus((payload) => {
  setBanner(payload.state, payload.message);
  if (payload.state === 'running' && !pollTimer) {
    startPolling();
  }
});

async function setPriority(pid) {
  currentPriorityPid = pid;
  try {
    await fetch(`${baseUrl}/api/prioritize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid })
    });
  } catch (e) {
    // ignore, next poll will reconcile
  }
}

clearPriorityBtn.addEventListener('click', () => setPriority(null));

throttleSelect.addEventListener('change', async () => {
  const kbps = Number(throttleSelect.value);
  try {
    await fetch(`${baseUrl}/api/throttle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kbps })
    });
  } catch (e) {
    // ignore
  }
});

function renderProcesses(data) {
  const rows = data.processes || [];
  currentPriorityPid = data.priority_pid ?? null;

  clearPriorityBtn.disabled = currentPriorityPid == null;
  priorityLabel.textContent = currentPriorityPid == null
    ? "No app prioritized — all traffic flows normally."
    : "Priority app is getting full speed; everything else is capped.";

  emptyState.style.display = rows.length === 0 ? 'block' : 'none';

  tbody.innerHTML = '';
  for (const row of rows) {
    const tr = document.createElement('tr');
    if (row.prioritized) tr.classList.add('prioritized');

    const nameTd = document.createElement('td');
    const nameWrap = document.createElement('div');
    nameWrap.className = 'proc-name';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = row.name;
    nameWrap.appendChild(nameSpan);
    if (row.prioritized) {
      const tag = document.createElement('span');
      tag.className = 'priority-tag';
      tag.textContent = 'PRIORITY';
      nameWrap.appendChild(tag);
    }
    nameTd.appendChild(nameWrap);

    const pidTd = document.createElement('td');
    pidTd.textContent = row.pid === 0 ? '-' : row.pid;

    const downTd = document.createElement('td');
    downTd.textContent = formatBytes(row.down_rate);

    const upTd = document.createElement('td');
    upTd.textContent = formatBytes(row.up_rate);

    const totalTd = document.createElement('td');
    totalTd.textContent = formatTotal(row.down_total + row.up_total);

    const actionTd = document.createElement('td');
    if (row.pid !== 0) {
      const btn = document.createElement('button');
      btn.className = 'prioritize-btn' + (row.prioritized ? ' active' : '');
      btn.textContent = row.prioritized ? 'Prioritized' : 'Prioritize';
      btn.addEventListener('click', () => setPriority(row.prioritized ? null : row.pid));
      actionTd.appendChild(btn);
    }

    tr.append(nameTd, pidTd, downTd, upTd, totalTd, actionTd);
    tbody.appendChild(tr);
  }
}

async function pollOnce() {
  try {
    const res = await fetch(`${baseUrl}/api/processes`);
    const data = await res.json();
    renderProcesses(data);
  } catch (e) {
    // backend momentarily unreachable, keep last render
  }
}

function startPolling() {
  pollOnce();
  pollTimer = setInterval(pollOnce, 1000);
}

async function init() {
  baseUrl = await window.api.getBaseUrl();
  setBanner('starting', 'Starting engine...');
}

init();
