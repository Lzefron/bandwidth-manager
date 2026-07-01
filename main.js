const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execSync } = require('child_process');

const PORT = 5741;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const BACKEND_DIR = path.join(__dirname, 'backend');

let mainWindow;
let backendPid = null;

function pythonExe() {
  const venvPython = path.join(BACKEND_DIR, 'venv', 'Scripts', 'python.exe');
  if (fs.existsSync(venvPython)) return venvPython;
  return 'python';
}

// `net session` only succeeds for an elevated (Administrator) process.
function isElevated() {
  try {
    execSync('net session', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 860,
    minHeight: 560,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    frame: false,
    backgroundColor: '#0d1117',
    show: false
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

function sendEngineStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('engine-status', payload);
  }
}

// The capture/throttle engine needs to intercept traffic system-wide (WinDivert),
// which requires Administrator rights. We keep the Electron UI itself unelevated
// and only elevate the small Python backend process via a single UAC prompt -
// unless the whole app is already running elevated, in which case we spawn it
// directly and skip the redundant prompt.
function launchElevatedBackend() {
  const appPy = path.join(BACKEND_DIR, 'app.py');
  const py = pythonExe();

  if (isElevated()) {
    return new Promise((resolve) => {
      const child = spawn(py, [appPy, String(PORT)], { cwd: BACKEND_DIR, windowsHide: true });
      backendPid = child.pid;
      child.on('error', (err) => {
        sendEngineStatus({ state: 'error', message: `Could not launch backend: ${err.message}` });
        resolve(false);
      });
      sendEngineStatus({ state: 'starting', message: 'Backend starting, waiting for it to come online...' });
      pollForReady().then(resolve);
    });
  }

  return new Promise((resolve) => {
    // Note: Start-Process's -Verb RunAs cannot be combined with
    // -RedirectStandardOutput/-RedirectStandardError (PowerShell rejects that
    // parameter set), so the Python side logs to backend/engine.log itself instead.
    const psCommand = [
      '$ErrorActionPreference = "Stop";',
      `$p = Start-Process -FilePath '${py}'`,
      `-ArgumentList @('${appPy}','${PORT}')`,
      `-WorkingDirectory '${BACKEND_DIR}'`,
      '-WindowStyle Hidden -Verb RunAs -PassThru;',
      'Write-Output $p.Id'
    ].join(' ');

    const bootstrap = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCommand]);

    let stdout = '';
    let stderr = '';
    bootstrap.stdout.on('data', (d) => { stdout += d.toString(); });
    bootstrap.stderr.on('data', (d) => { stderr += d.toString(); });

    bootstrap.on('close', (code) => {
      if (code !== 0) {
        sendEngineStatus({ state: 'error', message: 'Elevation was cancelled or failed. Click Retry to try again.' , detail: stderr.trim() });
        resolve(false);
        return;
      }
      const pidMatch = stdout.trim().match(/\d+/);
      backendPid = pidMatch ? parseInt(pidMatch[0], 10) : null;
      sendEngineStatus({ state: 'starting', message: 'Backend starting, waiting for it to come online...' });
      pollForReady().then(resolve);
    });

    bootstrap.on('error', (err) => {
      sendEngineStatus({ state: 'error', message: `Could not launch backend: ${err.message}` });
      resolve(false);
    });
  });
}

async function pollForReady(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/status`);
      if (res.ok) {
        const data = await res.json();
        if (data.running) {
          sendEngineStatus({ state: 'running', message: 'Engine running.' });
          return true;
        }
        if (data.error) {
          sendEngineStatus({ state: 'error', message: `Engine failed to start: ${data.error}` });
          return false;
        }
      }
    } catch (e) {
      // backend not up yet, keep polling
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  sendEngineStatus({ state: 'error', message: 'Timed out waiting for the backend to start.' });
  return false;
}

ipcMain.handle('start-backend', async () => {
  return launchElevatedBackend();
});

ipcMain.handle('get-base-url', () => BASE_URL);

ipcMain.on('win-minimize', () => mainWindow?.minimize());
ipcMain.on('win-maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize();
  else mainWindow?.maximize();
});
ipcMain.on('win-close', () => mainWindow?.close());

app.whenReady().then(() => {
  createWindow();
  launchElevatedBackend();
});

app.on('window-all-closed', () => {
  fetch(`${BASE_URL}/api/shutdown`, { method: 'POST' }).catch(() => {});
  if (process.platform !== 'darwin') app.quit();
});
