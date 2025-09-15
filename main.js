const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { exec, execSync, spawn } = require('child_process');
const fs = require('fs');

let mainWindow;
let currentDevice = '';
const base = path.dirname(process.execPath);
const adb = process.platform === 'win32' ? `"${path.join(base, 'adb.exe')}"` : 'adb';
const scrcpy = process.platform === 'win32' ? `"${path.join(base, 'scrcpy.exe')}"` : 'scrcpy';
let PREF_PATH;

// En Windows verificamos si la aplicación se está ejecutando con
// privilegios de administrador. Si no es así, relanzamos el ejecutable
// solicitando elevación y cerramos el proceso actual.
if (process.platform === 'win32') {
  let isAdmin = false;
  try {
    const out = execSync('powershell -Command "(New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)"', { stdio: 'pipe' })
      .toString()
      .trim()
      .toLowerCase();
    isAdmin = out === 'true';
  } catch {}

  if (!isAdmin) {
    spawn('powershell', [
      '-Command',
      `Start-Process -FilePath \"${process.execPath}\" -WorkingDirectory \"${base}\" -Verb RunAs`
    ], { detached: true });
    app.quit();
  }
}

// Electron no puede ejecutarse como root en Linux sin el flag --no-sandbox.
// Si la aplicación se ejecuta con privilegios elevados en un entorno
// Linux, añadimos dicho flag para evitar que el proceso termine de
// inmediato sin mostrar la ventana.
if (process.platform !== 'win32' && process.getuid && process.getuid() === 0) {
  app.commandLine.appendSwitch('no-sandbox');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 400,
    height: 600,
    frame: false,
    resizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  PREF_PATH = path.join(app.getPath('userData'), 'preferences.json');
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function readPrefs() {
  if (!PREF_PATH) return {};
  try {
    return JSON.parse(fs.readFileSync(PREF_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function writePrefs(prefs) {
  if (!PREF_PATH) return;
  fs.writeFileSync(PREF_PATH, JSON.stringify(prefs, null, 2));
}

function run(command) {
  return new Promise(resolve => {
    exec(command, { cwd: base, windowsHide: true }, (error, stdout, stderr) => {
      resolve(error ? (stderr || error.message) : stdout);
    });
  });
}

ipcMain.handle('close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('connect', async () => {
  const output = await run(`${adb} devices`);
  const lines = output.split('\n').slice(1).map(l => l.trim()).filter(Boolean);
  const devices = lines.filter(l => l.endsWith('device')).map(l => l.split('\t')[0]);
  if (devices.length === 1) currentDevice = devices[0];
  return { output, devices };
});

ipcMain.handle('connect-wifi', async (event, ip, port) => {
  return await run(`${adb} connect ${ip}:${port}`);
});

ipcMain.handle('list-packages', async () => {
  const cmd = `${adb} shell "cmd package query-activities -a android.intent.action.MAIN -c android.intent.category.LAUNCHER --brief" | powershell -noprofile -command "$input | ForEach-Object { ($_ -split '/')[0] } | Sort-Object -Unique"`;
  const out = await run(cmd);
  return out.split('\n').map(l => l.trim()).filter(l => /^[\w\.]+$/.test(l)).map(pkg => ({ package: pkg, name: pkg }));
});

ipcMain.handle('launch-app', async (event, pkg, config) => {
  const prefs = readPrefs();
  if (config.saveForThis) {
    prefs[pkg] = { orientation: config.orientation, width: config.width, height: config.height, density: config.density };
    writePrefs(prefs);
  }
  if (config.saveForAll) {
    prefs['*'] = { orientation: config.orientation, width: config.width, height: config.height, density: config.density };
    writePrefs(prefs);
  }

  const pref = prefs[pkg] || prefs['*'] || {};
  const orientation = config.orientation || pref.orientation;
  let width = config.width || pref.width;
  let height = config.height || pref.height;
  let density = config.density || pref.density || 200;

  if (!width || !height) {
    if (orientation === 'horizontal') {
      const res = await run(`powershell -command "& { $r=Get-CimInstance Win32_VideoController | Select-Object -First 1 CurrentHorizontalResolution,CurrentVerticalResolution; $r.CurrentHorizontalResolution.ToString() + 'x' + $r.CurrentVerticalResolution }"`);
      const parts = res.trim().split('x');
      width = parts[0];
      height = parts[1];
    } else if (orientation === 'vertical') {
      const h = await run(`powershell -command "& { $r=Get-CimInstance Win32_VideoController | Select-Object -First 1 CurrentHorizontalResolution,CurrentVerticalResolution; $r.CurrentVerticalResolution.ToString() }"`);
      height = h.trim();
      width = Math.round(parseInt(height,10) * 9 / 16);
    }
  }

  const resolution = width && height ? `${width}x${height}` : undefined;
  const device = currentDevice;

  let cmd = `${scrcpy} --no-audio --stay-awake`;
  if (device) cmd += ` -s ${device}`;
  if (resolution) cmd += ` --new-display=${resolution}/${density}`;
  cmd += ` --start-app=${pkg}`;
  run(cmd);
  return true;
});

ipcMain.handle('get-preferences', (event, pkg) => {
  const prefs = readPrefs();
  return prefs[pkg] || null;
});

ipcMain.handle('reset-preferences', (event, pkg) => {
  const prefs = readPrefs();
  delete prefs[pkg];
  writePrefs(prefs);
  return true;
});

ipcMain.handle('mirror-screen', () => {
  let cmd = `${scrcpy} --no-audio --video-bit-rate=5M --stay-awake`;
  if (currentDevice) cmd += ` -s ${currentDevice}`;
  run(cmd);
});

ipcMain.handle('activate-audio', () => {
  let cmd = `${scrcpy} --no-video --no-control --stay-awake`;
  if (currentDevice) cmd += ` -s ${currentDevice}`;
  run(cmd);
});
