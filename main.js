const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { exec } = require('child_process');
const fs = require('fs');

const WINDOW_WIDTH = 432;
const WINDOW_HEIGHT = 648;

let mainWindow;
let settingsWindow;
let shortcutsWindow;
let currentDevice = '';
const base = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
const adb = process.platform === 'win32' ? `"${path.join(base, 'adb.exe')}"` : 'adb';
const scrcpy = process.platform === 'win32' ? `"${path.join(base, 'scrcpy.exe')}"` : 'scrcpy';
const aapt2 = process.platform === 'win32' ? `"${path.join(base, 'aapt2.exe')}"` : 'aapt2';
let PREF_PATH;
let appLabelCache = null;
const labelQueue = [];
const queuedLabelPackages = new Set();
let isProcessingLabels = false;
const TEMP_APK_NAME = '__tmp_app_label.apk';
const DEFAULT_GLOBAL_SETTINGS = {
  closeOnVdClose: true,
  mirrorBitRate: 10,
  appBitRate: 8,
  turnScreenOffOnApps: false,
  turnScreenOffOnMirror: false,
  preventDeviceSleep: true
};

function sanitizeBitRate(value) {
  if (value === undefined || value === null) return undefined;
  const normalized = typeof value === 'string' ? value.trim() : value;
  if (normalized === '') return undefined;
  const num = Number(normalized);
  if (!Number.isFinite(num)) return undefined;
  const int = Math.round(num);
  if (int < 1) return 1;
  if (int > 32) return 32;
  return int;
}

function buildWindowTitleArg(title) {
  if (typeof title !== 'string') return '';
  const normalized = title.trim().replace(/\s+/g, ' ');
  if (!normalized) return '';
  if (process.platform === 'win32') {
    const escaped = normalized.replace(/"/g, '""');
    return ` --window-title="${escaped}"`;
  }
  const escaped = normalized.replace(/(["\\\$`])/g, '\\$1');
  return ` --window-title="${escaped}"`;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    frame: false,
    resizable: false,
    transparent: true,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.once('ready-to-show', () => {
    const [x, y] = mainWindow.getPosition();
    mainWindow.setPosition(x - 7, y - 7);
    mainWindow.show();
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.on('closed', () => {
    if (settingsWindow) {
      settingsWindow.close();
      settingsWindow = null;
    }
    if (shortcutsWindow) {
      shortcutsWindow.close();
      shortcutsWindow = null;
    }
    mainWindow = null;
  });
}

function createSettingsWindow() {
  if (settingsWindow) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.focus();
    return settingsWindow;
  }

  settingsWindow = new BrowserWindow({
    width: 556,
    height: 560,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    transparent: true,
    backgroundColor: '#00000000',
    parent: mainWindow || undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  settingsWindow.setMenuBarVisibility(false);

  settingsWindow.once('ready-to-show', () => {
    const [x, y] = settingsWindow.getPosition();
    settingsWindow.setPosition(x - 7, y - 7);
    settingsWindow.show();
  });

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });

  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  return settingsWindow;
}

function createShortcutsWindow() {
  if (shortcutsWindow) {
    if (shortcutsWindow.isMinimized()) shortcutsWindow.restore();
    shortcutsWindow.focus();
    return shortcutsWindow;
  }

  shortcutsWindow = new BrowserWindow({
    width: 556,
    height: 640,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    transparent: true,
    backgroundColor: '#00000000',
    parent: mainWindow || undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  shortcutsWindow.setMenuBarVisibility(false);

  shortcutsWindow.once('ready-to-show', () => {
    const [x, y] = shortcutsWindow.getPosition();
    shortcutsWindow.setPosition(x - 7, y - 7);
    shortcutsWindow.show();
  });

  shortcutsWindow.on('closed', () => {
    shortcutsWindow = null;
  });

  shortcutsWindow.loadFile(path.join(__dirname, 'shortcuts.html'));
  return shortcutsWindow;
}

app.whenReady().then(() => {
  PREF_PATH = path.join(app.getPath('userData'), 'preferences.json');
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.on('move-window', (event, deltaX, deltaY) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
  const [x, y] = win.getPosition();
  const nextX = Math.round(x + deltaX);
  const nextY = Math.round(y + deltaY);
  win.setPosition(nextX, nextY);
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

function getAppLabelCache() {
  if (appLabelCache) return appLabelCache;
  const prefs = readPrefs();
  appLabelCache = { ...(prefs.__appLabels || {}) };
  return appLabelCache;
}

function persistAppLabels(labels) {
  const prefs = readPrefs();
  prefs.__appLabels = labels;
  writePrefs(prefs);
  appLabelCache = labels;
}

function getCachedLabel(pkg) {
  return getAppLabelCache()[pkg];
}

function rememberAppLabel(pkg, label) {
  if (!pkg || !label) return;
  const labels = { ...getAppLabelCache() };
  if (labels[pkg] === label) return;
  labels[pkg] = label;
  persistAppLabels(labels);
}

function buildAdbCommand(args, deviceOverride) {
  const override = typeof deviceOverride === 'string' ? deviceOverride.trim() : '';
  const activeDevice = override || (typeof currentDevice === 'string' ? currentDevice.trim() : '');
  const deviceArgs = activeDevice ? ` -s ${activeDevice}` : '';
  return `${adb}${deviceArgs} ${args}`;
}

function queueAppLabels(packages = []) {
  const labels = getAppLabelCache();
  packages.forEach(pkg => {
    if (!pkg || labels[pkg] || queuedLabelPackages.has(pkg)) return;
    queuedLabelPackages.add(pkg);
    labelQueue.push(pkg);
  });
  processLabelQueue();
}

async function processLabelQueue() {
  if (isProcessingLabels) return;
  isProcessingLabels = true;
  while (labelQueue.length) {
    const pkg = labelQueue.shift();
    queuedLabelPackages.delete(pkg);
    if (!pkg || getCachedLabel(pkg)) continue;

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('package-label-started', pkg);
    }

    let label = null;
    try {
      label = await extractLabelForPackage(pkg);
      if (label) {
        rememberAppLabel(pkg, label);
      }
    } catch (error) {
      console.error(`Failed to extract label for ${pkg}:`, error);
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('package-label-updated', {
        package: pkg,
        name: label || pkg,
        success: Boolean(label)
      });
    }
  }
  isProcessingLabels = false;
}

async function extractLabelForPackage(pkg) {
  const tempApkPath = path.join(base, TEMP_APK_NAME);
  try {
    const pathOutput = await run(buildAdbCommand(`shell pm path ${pkg}`));
    const lines = pathOutput
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    if (!lines.length) return null;
    const remoteLine = lines.find(line => line.includes('base.apk')) || lines[0];
    if (!remoteLine) return null;
    const remotePath = remoteLine.startsWith('package:') ? remoteLine.slice('package:'.length).trim() : remoteLine;
    if (!remotePath) return null;

    try {
      if (fs.existsSync(tempApkPath)) fs.unlinkSync(tempApkPath);
    } catch {
      // ignore
    }

    await run(buildAdbCommand(`pull "${remotePath}" "${TEMP_APK_NAME}"`));
    if (!fs.existsSync(tempApkPath)) return null;

    const dumpOutput = await run(`${aapt2} dump badging "${TEMP_APK_NAME}"`);
    return parseLabelFromDump(dumpOutput);
  } finally {
    try {
      if (fs.existsSync(tempApkPath)) fs.unlinkSync(tempApkPath);
    } catch {
      // ignore
    }
  }
}

function parseLabelFromDump(output) {
  if (!output) return null;
  const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const esLine = lines.find(line => line.startsWith("application-label-es:'"));
  const genericLine = lines.find(line => line.startsWith("application-label:'"));
  const line = esLine || genericLine;
  if (!line) return null;
  const match = line.match(/:'((?:\\'|[^'])*)'/);
  if (!match) return null;
  return match[1].replace(/\\'/g, "'");
}

function sanitizeGlobalSettings(settings = {}) {
  const sanitized = {};
  if (typeof settings.closeOnVdClose === 'boolean') {
    sanitized.closeOnVdClose = settings.closeOnVdClose;
  }
  if (typeof settings.turnScreenOffOnApps === 'boolean') {
    sanitized.turnScreenOffOnApps = settings.turnScreenOffOnApps;
  }
  if (typeof settings.turnScreenOffOnMirror === 'boolean') {
    sanitized.turnScreenOffOnMirror = settings.turnScreenOffOnMirror;
  }
  if (typeof settings.preventDeviceSleep === 'boolean') {
    sanitized.preventDeviceSleep = settings.preventDeviceSleep;
  }
  const mirrorBitRate = sanitizeBitRate(settings.mirrorBitRate);
  if (mirrorBitRate !== undefined) {
    sanitized.mirrorBitRate = mirrorBitRate;
  }
  const appBitRate = sanitizeBitRate(settings.appBitRate);
  if (appBitRate !== undefined) {
    sanitized.appBitRate = appBitRate;
  }
  return sanitized;
}

function extractGlobalSettings(prefs) {
  return { ...DEFAULT_GLOBAL_SETTINGS, ...(prefs.__globalSettings || {}) };
}

function getGlobalSettings() {
  const prefs = readPrefs();
  return extractGlobalSettings(prefs);
}

function saveGlobalSettings(newSettings = {}) {
  const prefs = readPrefs();
  const merged = { ...extractGlobalSettings(prefs), ...sanitizeGlobalSettings(newSettings) };
  prefs.__globalSettings = merged;
  writePrefs(prefs);
  return merged;
}

function run(command) {
  return new Promise(resolve => {
    exec(command, { cwd: base, windowsHide: true }, (error, stdout, stderr) => {
      resolve(error ? (stderr || error.message) : stdout);
    });
  });
}

function parseAdbDevicesOutput(output = '') {
  const lines = output.split(/\r?\n/).slice(1).map(line => line.trim()).filter(Boolean);
  return lines
    .map(line => {
      const parts = line.split(/\s+/).filter(Boolean);
      if (!parts.length) {
        return null;
      }
      const id = parts.shift() || '';
      if (!id) {
        return null;
      }
      const state = (parts.shift() || '').toLowerCase();
      const details = parts.join(' ');
      return {
        id,
        state,
        details,
        raw: line
      };
    })
    .filter(Boolean);
}

async function fetchAdbDevices() {
  const output = await run(`${adb} devices`);
  const devices = parseAdbDevicesOutput(output);
  return { output, devices };
}

ipcMain.handle('close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.handle('connect', async () => {
  const { output, devices } = await fetchAdbDevices();
  if (devices.length === 1 && devices[0].state === 'device') {
    currentDevice = devices[0].id;
  } else {
    currentDevice = '';
  }
  return { output, devices };
});

ipcMain.handle('refresh-devices', async () => {
  return fetchAdbDevices();
});

ipcMain.handle('disconnect-device', async (_event, deviceId) => {
  const target = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!target) return '';
  return run(`${adb} disconnect ${target}`);
});

ipcMain.handle('reconnect-device', async (_event, deviceId) => {
  const target = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!target) return '';
  return run(`${adb} connect ${target}`);
});

ipcMain.handle('set-current-device', async (_event, deviceId) => {
  if (typeof deviceId === 'string') {
    currentDevice = deviceId.trim();
  } else {
    currentDevice = '';
  }
  return currentDevice;
});

ipcMain.handle('connect-wifi', async (event, ip, port) => {
  return await run(`${adb} connect ${ip}:${port}`);
});

ipcMain.handle('list-packages', async (_event, deviceId) => {
  const override = typeof deviceId === 'string' ? deviceId.trim() : '';
  const adbShell = buildAdbCommand('shell "cmd package query-activities -a android.intent.action.MAIN -c android.intent.category.LAUNCHER --brief"', override);
  const cmd =
    `${adbShell} | ` +
    `powershell -noprofile -command "$input | ForEach-Object { ($_ -split '/')[0] } | Sort-Object -Unique"`;
  const out = await run(cmd);
  const packages = out
    .split('\n')
    .map(l => l.trim())
    .filter(l => /^[\w\.]+$/.test(l));
  const labels = getAppLabelCache();
  const apps = packages.map(pkg => {
    const label = labels[pkg];
    return {
      package: pkg,
      name: label || pkg,
      hasLabel: Boolean(label)
    };
  });
  const missing = packages.filter(pkg => !labels[pkg]);
  if (missing.length) {
    const pendingPackages = [...missing];
    setTimeout(() => queueAppLabels(pendingPackages), 0);
  }
  return apps;
});

ipcMain.handle('launch-app', async (event, pkg, config) => {
  config = config && typeof config === 'object' ? config : {};
  const prefs = readPrefs();
  const globalSettings = extractGlobalSettings(prefs);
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

  let cmd = `${scrcpy} --no-audio`;
  if (globalSettings.preventDeviceSleep !== false) {
    cmd += ' --stay-awake';
  }
  if (globalSettings.closeOnVdClose !== false) {
    cmd += ' --no-vd-destroy-content';
  }
  if (device) cmd += ` -s ${device}`;
  const appBitRate = Number(globalSettings.appBitRate);
  if (appBitRate) cmd += ` --video-bit-rate=${appBitRate}M`;
  if (resolution) cmd += ` --new-display=${resolution}/${density}`;
  if (globalSettings.turnScreenOffOnApps) {
    cmd += ' --turn-screen-off';
  }
  cmd += ` --start-app=${pkg}`;
  const rawWindowTitle =
    (typeof config.appName === 'string' && config.appName.trim()) || getCachedLabel(pkg) || pkg;
  const windowTitleArg = buildWindowTitleArg(rawWindowTitle);
  if (windowTitleArg) {
    cmd += windowTitleArg;
  }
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
  const settings = getGlobalSettings();
  const bitRate = Number(settings.mirrorBitRate) || DEFAULT_GLOBAL_SETTINGS.mirrorBitRate;
  let cmd = `${scrcpy} --no-audio`;
  if (settings.preventDeviceSleep !== false) {
    cmd += ' --stay-awake';
  }
  if (bitRate) cmd += ` --video-bit-rate=${bitRate}M`;
  if (settings.turnScreenOffOnMirror) {
    cmd += ' --turn-screen-off';
  }
  if (currentDevice) cmd += ` -s ${currentDevice}`;
  run(cmd);
});

ipcMain.handle('activate-audio', () => {
  const settings = getGlobalSettings();
  const bitRate = Number(settings.mirrorBitRate) || DEFAULT_GLOBAL_SETTINGS.mirrorBitRate;
  let cmd = `${scrcpy} --no-video --no-control`;
  if (settings.preventDeviceSleep !== false) {
    cmd += ' --stay-awake';
  }
  if (bitRate) cmd += ` --video-bit-rate=${bitRate}M`;
  if (currentDevice) cmd += ` -s ${currentDevice}`;
  run(cmd);
});

ipcMain.handle('open-settings', () => {
  createSettingsWindow();
  return true;
});

ipcMain.handle('open-shortcuts', () => {
  createShortcutsWindow();
  return true;
});

ipcMain.handle('close-shortcuts', () => {
  if (shortcutsWindow) {
    shortcutsWindow.close();
  }
  return true;
});

ipcMain.handle('get-global-settings', () => {
  return getGlobalSettings();
});

ipcMain.handle('update-global-settings', (event, settings) => {
  return saveGlobalSettings(settings);
});

ipcMain.handle('reset-app-counts', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('reset-app-counts');
  }
  return true;
});
