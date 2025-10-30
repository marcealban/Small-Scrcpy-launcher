const {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  screen,
  Tray,
  Menu,
  nativeImage,
  nativeTheme,
  systemPreferences
} = require('electron');
const path = require('path');
const os = require('os');
const { exec, spawn } = require('child_process');
const windowTracker = require('./windowTracker');
const fs = require('fs');
const https = require('https');
const { pipeline } = require('stream');
const { promisify } = require('util');
const { pathToFileURL } = require('url');
const pipelineAsync = promisify(pipeline);

const WINDOW_WIDTH = 416;
const WINDOW_HEIGHT = 616;

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      bringMainWindowToFront();
      if (!mainWindow.isFocused()) mainWindow.focus();
      return;
    }

    app.whenReady().then(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        if (!mainWindow.isVisible()) mainWindow.show();
        bringMainWindowToFront();
        if (!mainWindow.isFocused()) mainWindow.focus();
      } else {
        createWindow();
      }
    });
  });
}

let mainWindow;
let settingsWindow;
let shortcutsWindow;
let floatingButtonWindow;
let currentDevice = '';
let tray = null;
let isAppQuitting = false;
let mainWindowLoaded = false;
let pendingLauncherUpdatePayload = null;
const base = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
const adb = process.platform === 'win32' ? `"${path.join(base, 'adb.exe')}"` : 'adb';
const scrcpyExecutable = process.platform === 'win32' ? path.join(base, 'scrcpy.exe') : 'scrcpy';
const ICON_CACHE_DIR = path.join(base, 'cache_iconos');
let PREF_PATH;
const DEFAULT_GLOBAL_SETTINGS = {
  closeOnVdClose: true,
  mirrorBitRate: 10,
  appBitRate: 8,
  turnScreenOffOnApps: false,
  turnScreenOffOnMirror: false,
  preventDeviceSleep: true,
  autoStartAudio: true,
  startWithWindows: false
};

const fsp = fs.promises;
const resourcesDir = path.join(__dirname, 'Resources');
const ICON_PATH = path.join(resourcesDir, 'icon.png');
const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
const executablePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
const rawAppVersion = typeof app.getVersion === 'function' ? app.getVersion() : '';
const appVersion = typeof rawAppVersion === 'string' && rawAppVersion.trim()
  ? rawAppVersion.trim()
  : '0.0.0';
const DEFAULT_USER_AGENT = `SmallScrcpyLauncher/${appVersion}`;

const STARTUP_DIR = process.platform === 'win32'
  ? path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  : null;

const STARTUP_LNK = STARTUP_DIR ? path.join(STARTUP_DIR, 'Scrcpy Launcher (Inicio automático).lnk') : null;
const ICON_EXTRACTOR_FILENAME = 'IconExtractor.apk';
const ICON_EXTRACTOR_RESOURCE_PATH = path.join(resourcesDir, ICON_EXTRACTOR_FILENAME);
const SCRCPY_RELEASE_API = 'https://api.github.com/repos/Genymobile/scrcpy/releases/latest';
const LAUNCHER_RELEASE_API = 'https://api.github.com/repos/marcealban/Small-Scrcpy-launcher/releases/latest';
const LAUNCHER_RELEASE_LATEST_URL = 'https://github.com/marcealban/Small-Scrcpy-launcher/releases/latest';
const SCRCPY_MARKER_PREFIX = 'scrcpy-win64-v';
const SCRCPY_DOWNLOAD_IDENTIFIER = 'scrcpy-win64';
const SCRCPY_ARCHIVE_EXTENSION = '.zip';
const SCRCPY_USER_AGENT = DEFAULT_USER_AGENT;
const SCRCPY_MAX_REDIRECTS = 5;
const DOWNLOAD_CONTEXT_INITIAL = 'initial';
const DOWNLOAD_CONTEXT_UPDATE = 'update';

function getPortableBridgePaths() {
  const dir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'SmallScrcpyLauncher', 'StartupBridge');
  const vbs = path.join(dir, 'launch.vbs');
  return { dir, vbs };
}

function startupEnvAvailable() {
  if (process.platform !== 'win32') return false;
  if (!process.env.APPDATA || !process.env.LOCALAPPDATA) {
    console.warn('Startup feature unavailable: missing APPDATA/LOCALAPPDATA');
    return false;
  }
  return Boolean(STARTUP_DIR && STARTUP_LNK);
}

function devLog(...args) {
  if (process.env.NODE_ENV === 'development') {
    console.log('[startup]', ...args);
  }
}

async function runPSScript(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return run(
    `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
    { cwd: base, windowsHide: true }
  );
}

function psEscape(str = '') {
  return String(str).replace(/'/g, "''");
}

async function createShortcut({ lnkPath, targetPath, args = '', iconPath, workingDir }) {
  const ps = `
$W = New-Object -ComObject WScript.Shell
$S = $W.CreateShortcut('${psEscape(lnkPath)}')
$S.TargetPath = '${psEscape(targetPath)}'
$S.Arguments = '${psEscape(args)}'
$S.WorkingDirectory = '${psEscape(workingDir)}'
$S.IconLocation = '${psEscape(iconPath)}'
$S.Description = 'Scrcpy Launcher al iniciar sesión'
$S.Save()
  `.trim();
  await runPSScript(ps);
}

async function removeShortcut(lnkPath) {
  try {
    await fsp.unlink(lnkPath);
  } catch {}
}

function buildVbsContent(targetExe, args = '') {
  const t = String(targetExe).replace(/"/g, '""');
  const a = String(args).replace(/"/g, '""');
  return [
    'On Error Resume Next',
    'Dim fso : Set fso = CreateObject("Scripting.FileSystemObject")',
    'If Err.Number <> 0 Then WScript.Quit',
    `target = "${t}"`,
    'If fso.FileExists(target) Then',
    '  Dim sh : Set sh = CreateObject("WScript.Shell")',
    `  sh.Run """" & target & """" & " ${a}", 0, False`,
    'End If'
  ].join('\r\n');
}

async function ensureStartupEnabled(enabled) {
  if (!startupEnvAvailable()) {
    devLog('Startup environment not available');
    return false;
  }

  const iconPath = ICON_PATH;
  const workingDir = base;

  if (!enabled) {
    await removeShortcut(STARTUP_LNK);
    if (isPortable) {
      const { dir, vbs } = getPortableBridgePaths();
      try { await fsp.unlink(vbs); } catch {}
      if (fsp.rm) {
        try { await fsp.rm(dir, { recursive: true, force: true }); } catch {}
      } else {
        try { await fsp.rmdir(dir, { recursive: true }); } catch {}
      }
    }
    devLog('Disabled startup');
    return false;
  }

  if (isPortable) {
    const { dir, vbs } = getPortableBridgePaths();
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(vbs, buildVbsContent(executablePath, ''), 'utf8');
    await createShortcut({
      lnkPath: STARTUP_LNK,
      targetPath: vbs,
      args: '',
      iconPath,
      workingDir
    });
    devLog('Enabled startup (portable via VBS bridge)', { vbs, exe: executablePath });
    return true;
  }

  await createShortcut({
    lnkPath: STARTUP_LNK,
    targetPath: process.execPath,
    args: '',
    iconPath,
    workingDir
  });
  devLog('Enabled startup (installed)', { exe: process.execPath });
  return true;
}

async function isStartupEnabled() {
  if (!startupEnvAvailable()) {
    return false;
  }
  try {
    await fsp.access(STARTUP_LNK, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function syncStartupIfNeeded() {
  if (!isPortable) return;
  if (!startupEnvAvailable()) return;
  if (!(await isStartupEnabled())) return;

  const { vbs } = getPortableBridgePaths();
  try {
    const vbsContent = await fsp.readFile(vbs, 'utf8');
    const match = vbsContent.match(/target\s*=\s*"([^"]+)"/i);
    const currentExe = process.env.PORTABLE_EXECUTABLE_FILE;
    if (match && match[1] && currentExe && match[1] !== currentExe) {
      devLog('Portable path changed; resyncing VBS bridge', { from: match[1], to: currentExe });
      await ensureStartupEnabled(true);
    }
  } catch (error) {
    devLog('syncStartupIfNeeded read error; attempting recreate', error?.message);
    await ensureStartupEnabled(true);
  }
}

let latestReleaseCache = null;
let ongoingScrcpyDownload = null;
let installedScrcpyInfo = null;

let cachedGlobalSettings = null;
let cachedAppLabels = new Map();
let autoHideModeEnabled = false;
let autoHideCurrentlyVisible = false;
let autoHideActivationMoveTimer = null;
let autoHideActivationMoveDeferred = null;
let autoHideActivationMoveCompleted = false;
let cursorBroadcastInterval = null;
let lastCursorBroadcastPayload = null;
let awaitingInitialRevealAck = false;
let pendingIconExtractionContinue = null;
let ensureIconExtractorPromise = null;
let mainWindowTemporaryTopTimer = null;

async function ensureIconExtractorAvailable() {
  if (!ensureIconExtractorPromise) {
    ensureIconExtractorPromise = (async () => {
      try {
        await fsp.access(ICON_EXTRACTOR_RESOURCE_PATH, fs.constants.F_OK);
      } catch (error) {
        console.error('No se encontró IconExtractor.apk en los recursos de la aplicación:', error);
        throw new Error('No se encontró IconExtractor.apk en los recursos de la aplicación.');
      }

      const destinationPath = path.join(base, ICON_EXTRACTOR_FILENAME);
      const resolvedSource = path.resolve(ICON_EXTRACTOR_RESOURCE_PATH);
      const resolvedDestination = path.resolve(destinationPath);

      try {
        await fsp.access(destinationPath, fs.constants.F_OK);
        return destinationPath;
      } catch {
        /* Continue to copy the resource */
      }

      if (resolvedSource === resolvedDestination) {
        return destinationPath;
      }

      try {
        await fsp.copyFile(ICON_EXTRACTOR_RESOURCE_PATH, destinationPath);
        return destinationPath;
      } catch (error) {
        console.error('No se pudo copiar IconExtractor.apk al directorio base:', error);
        throw new Error('No se pudo preparar IconExtractor.apk en el directorio de la aplicación.');
      }
    })();
  }

  return ensureIconExtractorPromise;
}

function getSystemAccentColor() {
  if (!systemPreferences || typeof systemPreferences.getAccentColor !== 'function') {
    return null;
  }

  try {
    let accent = systemPreferences.getAccentColor();
    if (!accent) return null;

    if (accent.startsWith('#')) {
      accent = accent.slice(1);
    }

    if (accent.length === 8) {
      accent = accent.slice(2);
    }

    if (accent.length !== 6) {
      return null;
    }

    const red = accent.slice(process.platform === 'win32' ? 4 : 0, process.platform === 'win32' ? 6 : 2);
    const green = accent.slice(process.platform === 'win32' ? 2 : 2, process.platform === 'win32' ? 4 : 4);
    const blue = accent.slice(process.platform === 'win32' ? 0 : 4, process.platform === 'win32' ? 2 : 6);

    if (process.platform === 'win32') {
      return `#${red}${green}${blue}`.toLowerCase();
    }

    return `#${accent.toLowerCase()}`;
  } catch (error) {
    console.error('No se pudo obtener el color de énfasis del sistema:', error);
    return null;
  }
}

function getThemePayload(explicitAccent) {
  const shouldUseDarkColors = nativeTheme ? Boolean(nativeTheme.shouldUseDarkColors) : true;
  const accentColor = explicitAccent || getSystemAccentColor() || '#0078d4';
  return {
    theme: shouldUseDarkColors ? 'dark' : 'light',
    accentColor
  };
}

function sendThemeUpdate(targetWindow, payload) {
  if (!targetWindow || targetWindow.isDestroyed()) return;
  try {
    targetWindow.webContents.send('theme-updated', payload);
  } catch (error) {
    console.error('No se pudo enviar la actualización de tema:', error);
  }
}

function broadcastThemeUpdate(explicitAccent) {
  const payload = getThemePayload(explicitAccent);
  if (mainWindow && !mainWindow.isDestroyed()) {
    sendThemeUpdate(mainWindow, payload);
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    sendThemeUpdate(settingsWindow, payload);
  }
  if (shortcutsWindow && !shortcutsWindow.isDestroyed()) {
    sendThemeUpdate(shortcutsWindow, payload);
  }
  if (floatingButtonWindow && !floatingButtonWindow.isDestroyed()) {
    sendThemeUpdate(floatingButtonWindow, payload);
  }
  return payload;
}

if (nativeTheme && typeof nativeTheme.on === 'function') {
  nativeTheme.on('updated', () => {
    broadcastThemeUpdate();
  });
}

if (systemPreferences && typeof systemPreferences.on === 'function') {
  try {
    systemPreferences.on('accent-color-changed', () => {
      broadcastThemeUpdate();
    });
  } catch (error) {
    console.error('No se pudo suscribir a los cambios de color de énfasis:', error);
  }
}

function destroyTray() {
  if (tray) {
    try {
      tray.destroy();
    } catch (error) {
      console.error('No se pudo destruir el icono de bandeja:', error);
    }
    tray = null;
  }
}

function handleTrayActivation() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  bringMainWindowToFront();
  if (!mainWindow.isFocused()) mainWindow.focus();
  if (autoHideModeEnabled) {
    applyAutoHideState(false, { notifyRenderer: true });
  }
}

function buildTrayMenuTemplate() {
  return [
    {
      label: 'Configuración',
      click: () => {
        createSettingsWindow();
      }
    },
    {
      label: 'Atajos de teclado',
      click: () => {
        createShortcutsWindow();
      }
    },
    { type: 'separator' },
    {
      label: 'Salir',
      click: () => {
        initiateAppQuit();
      }
    }
  ];
}

function popupTrayContextMenu(sourceWindow) {
  try {
    ensureTray();
    const menu = Menu.buildFromTemplate(buildTrayMenuTemplate());
    const windowOption = sourceWindow && !sourceWindow.isDestroyed() ? sourceWindow : mainWindow;
    menu.popup({
      window: windowOption && !windowOption.isDestroyed() ? windowOption : undefined
    });
  } catch (error) {
    console.error('No se pudo mostrar el menú de la bandeja:', error);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  try {
    const menu = Menu.buildFromTemplate(buildTrayMenuTemplate());
    tray.setContextMenu(menu);
  } catch (error) {
    console.error('No se pudo actualizar el menú de la bandeja:', error);
  }
}

function ensureTray() {
  if (tray) {
    updateTrayMenu();
    return tray;
  }
  if (!ICON_PATH) return tray;
  try {
    const iconImage = nativeImage.createFromPath(ICON_PATH);
    if (iconImage && !iconImage.isEmpty()) {
      tray = new Tray(iconImage);
    } else {
      tray = new Tray(ICON_PATH);
    }
    tray.setToolTip('Scrcpy Launcher');
    tray.on('click', handleTrayActivation);
    tray.on('double-click', handleTrayActivation);
    updateTrayMenu();
  } catch (error) {
    console.error('No se pudo crear el icono de bandeja:', error);
  }
  return tray;
}

function ensureFloatingButtonHierarchy() {
  if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;
  try {
    floatingButtonWindow.setAlwaysOnTop(true, 'screen-saver');
    if (typeof floatingButtonWindow.setVisibleOnAllWorkspaces === 'function') {
      floatingButtonWindow.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true
      });
    }
    if (typeof floatingButtonWindow.moveTop === 'function') {
      floatingButtonWindow.moveTop();
    }
  } catch (error) {
    console.error('No se pudo asegurar la jerarquía del botón flotante:', error);
  }
}

function bringMainWindowToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  try {
    const wasAlwaysOnTop =
      typeof mainWindow.isAlwaysOnTop === 'function' && mainWindow.isAlwaysOnTop();

    if (mainWindowTemporaryTopTimer) {
      clearTimeout(mainWindowTemporaryTopTimer);
      mainWindowTemporaryTopTimer = null;
    }

    mainWindow.setAlwaysOnTop(true, 'screen-saver');
    if (typeof mainWindow.moveTop === 'function') {
      mainWindow.moveTop();
    }
    ensureFloatingButtonHierarchy();

    if (!wasAlwaysOnTop) {
      mainWindowTemporaryTopTimer = setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        try {
          mainWindow.setAlwaysOnTop(false);
        } catch (error) {
          console.error('No se pudo restablecer el estado AlwaysOnTop de la ventana principal:', error);
        }
        ensureFloatingButtonHierarchy();
      }, 250);
      if (mainWindowTemporaryTopTimer && typeof mainWindowTemporaryTopTimer.unref === 'function') {
        mainWindowTemporaryTopTimer.unref();
      }
    }
  } catch (error) {
    console.error('No se pudo llevar la ventana principal al frente:', error);
  }
}

function stopCursorBroadcasting() {
  if (cursorBroadcastInterval) {
    clearInterval(cursorBroadcastInterval);
    cursorBroadcastInterval = null;
  }
  lastCursorBroadcastPayload = null;
}

function startCursorBroadcasting() {
  if (cursorBroadcastInterval) return;
  if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;

  cursorBroadcastInterval = setInterval(() => {
    if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) {
      stopCursorBroadcasting();
      return;
    }

    try {
      const point = screen.getCursorScreenPoint();
      const display = point
        ? screen.getDisplayNearestPoint(point)
        : screen.getPrimaryDisplay();

      const payload = {
        x: typeof point?.x === 'number' ? point.x : 0,
        y: typeof point?.y === 'number' ? point.y : 0,
        displayBounds: display?.bounds
          ? {
              x: typeof display.bounds.x === 'number' ? display.bounds.x : 0,
              y: typeof display.bounds.y === 'number' ? display.bounds.y : 0,
              width: typeof display.bounds.width === 'number' ? display.bounds.width : undefined,
              height: typeof display.bounds.height === 'number' ? display.bounds.height : undefined
            }
          : null
      };

      const previous = lastCursorBroadcastPayload;
      if (
        previous &&
        previous.x === payload.x &&
        previous.y === payload.y &&
        ((previous.displayBounds === null && payload.displayBounds === null) ||
          (previous.displayBounds &&
            payload.displayBounds &&
            previous.displayBounds.x === payload.displayBounds.x &&
            previous.displayBounds.y === payload.displayBounds.y))
      ) {
        return;
      }

      lastCursorBroadcastPayload = payload;
      floatingButtonWindow.webContents.send('floating-button-cursor-position', payload);
    } catch (error) {
      console.error('No se pudo transmitir la posición del cursor:', error);
    }
  }, 50);

  if (cursorBroadcastInterval && typeof cursorBroadcastInterval.unref === 'function') {
    cursorBroadcastInterval.unref();
  }
}

function initiateAppQuit() {
  if (isAppQuitting) return;
  isAppQuitting = true;
  try {
    app.quit();
  } catch (error) {
    console.error('No se pudo cerrar la aplicación desde la bandeja:', error);
  }
}

function requestAutoHideHide(options = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const payload = {
    type: 'hide',
    immediate: Boolean(options.immediate)
  };
  try {
    mainWindow.webContents.send('auto-hide-command', payload);
  } catch (error) {
    console.error('No se pudo enviar la orden de auto ocultamiento:', error);
  }
}

function clearAutoHideActivationMoveTimer() {
  if (autoHideActivationMoveTimer) {
    clearInterval(autoHideActivationMoveTimer);
    autoHideActivationMoveTimer = null;
  }
}

function settleAutoHideActivationMove(success, options = {}) {
  const { reason, silent } = options;
  const deferred = autoHideActivationMoveDeferred;
  autoHideActivationMoveDeferred = null;

  clearAutoHideActivationMoveTimer();

  if (success) {
    autoHideActivationMoveCompleted = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setPosition(0, 0);
      } catch (error) {
        console.error('No se pudo fijar la posición final del auto ocultamiento:', error);
      }
    }
    if (deferred && typeof deferred.resolve === 'function') {
      deferred.resolve(true);
    }
    return true;
  }

  autoHideActivationMoveCompleted = false;
  if (!silent && deferred && typeof deferred.reject === 'function') {
    const rejectionReason =
      reason instanceof Error ? reason : new Error('Auto-hide activation move cancelled');
    deferred.reject(rejectionReason);
  }

  return false;
}

function cancelAutoHideActivationMove(options = {}) {
  const wasActive = Boolean(autoHideActivationMoveTimer || autoHideActivationMoveDeferred);
  const { reason, silent } = options;
  settleAutoHideActivationMove(false, { reason, silent });
  return wasActive;
}

function startAutoHideActivationMove(duration) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    autoHideActivationMoveCompleted = false;
    return false;
  }

  const totalDuration = Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : 0;

  let startX = 0;
  let startY = 0;
  try {
    const position = mainWindow.getPosition();
    if (Array.isArray(position) && position.length >= 2) {
      startX = Number.isFinite(position[0]) ? position[0] : 0;
      startY = Number.isFinite(position[1]) ? position[1] : 0;
    }
  } catch (error) {
    console.error('No se pudo obtener la posición inicial para la animación de auto ocultamiento:', error);
  }

  const targetX = 0;
  const targetY = 0;

  autoHideActivationMoveCompleted = false;

  if ((startX === targetX && startY === targetY) || totalDuration === 0) {
    try {
      mainWindow.setPosition(targetX, targetY);
    } catch (error) {
      console.error('No se pudo fijar la posición final del auto ocultamiento:', error);
    }
    autoHideActivationMoveCompleted = true;
    return true;
  }

  cancelAutoHideActivationMove({ reason: new Error('Reemplazando animación de activación') });

  return new Promise((resolve, reject) => {
    autoHideActivationMoveDeferred = { resolve, reject };

    const startTime = Date.now();
    const intervalMs = Math.max(10, Math.round(totalDuration / 60) || 16);

    const step = () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        settleAutoHideActivationMove(false, { reason: new Error('Ventana principal no disponible') });
        return;
      }

      const elapsed = Date.now() - startTime;
      const progress = totalDuration > 0 ? Math.min(1, elapsed / totalDuration) : 1;
      const nextX = Math.round(startX + (targetX - startX) * progress);
      const nextY = Math.round(startY + (targetY - startY) * progress);

      try {
        mainWindow.setPosition(nextX, nextY);
      } catch (error) {
        console.error('No se pudo mover la ventana durante la animación de auto ocultamiento:', error);
        settleAutoHideActivationMove(false, { reason: error });
        return;
      }

      if (progress >= 1) {
        settleAutoHideActivationMove(true);
      }
    };

    autoHideActivationMoveTimer = setInterval(step, intervalMs);
    if (typeof autoHideActivationMoveTimer.unref === 'function') {
      autoHideActivationMoveTimer.unref();
    }

    step();
  });
}

function applyAutoHideState(enabled, options = {}) {
  autoHideModeEnabled = Boolean(enabled);

  if (!autoHideModeEnabled) {
    cancelAutoHideActivationMove({ silent: true });
    autoHideActivationMoveCompleted = false;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (typeof mainWindow.setMovable === 'function') {
      mainWindow.setMovable(!autoHideModeEnabled);
    }
    if (typeof mainWindow.setSkipTaskbar === 'function') {
      try {
        mainWindow.setSkipTaskbar(autoHideModeEnabled);
      } catch (error) {
        console.error('No se pudo actualizar la visibilidad en la barra de tareas:', error);
      }
    }
    if (autoHideModeEnabled) {
      if (!autoHideActivationMoveCompleted) {
        try {
          mainWindow.setPosition(0, 0);
        } catch {
          /* noop */
        }
      } else {
        autoHideActivationMoveCompleted = false;
      }
    }
  }

  if (!autoHideModeEnabled) {
    autoHideCurrentlyVisible = false;
  }

  if (autoHideModeEnabled) {
    ensureTray();
  } else {
    destroyTray();
  }

  if (floatingButtonWindow && !floatingButtonWindow.isDestroyed()) {
    floatingButtonWindow.webContents.send('auto-hide-mode-changed', autoHideModeEnabled);
    floatingButtonWindow.webContents.send('auto-hide-visibility', autoHideCurrentlyVisible);
  }

  ensureFloatingButtonHierarchy();

  updateMainWindowPointerInteractivity();

  if (mainWindow && !mainWindow.isDestroyed() && options.notifyRenderer) {
    mainWindow.webContents.send('auto-hide-preference-changed', autoHideModeEnabled);
  }

  return autoHideModeEnabled;
}

function updateMainWindowPointerInteractivity() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const shouldIgnore = autoHideModeEnabled && !autoHideCurrentlyVisible;
  try {
    mainWindow.setIgnoreMouseEvents(shouldIgnore, { forward: true });
  } catch (error) {
    console.error('No se pudo actualizar la interactividad de la ventana principal:', error);
  }
}

async function ensureResourceFile(fileName) {
  if (!fileName) return null;
  const targetPath = path.join(base, fileName);
  try {
    await fsp.access(targetPath, fs.constants.F_OK);
    return targetPath;
  } catch {
    // continue to copy
  }

  const sourcePath = path.join(resourcesDir, fileName);
  try {
    await fsp.access(sourcePath, fs.constants.F_OK);
  } catch (error) {
    console.error(`No se encontró ${fileName} en los recursos:`, error);
    return null;
  }

  try {
    await fsp.copyFile(sourcePath, targetPath);
    return targetPath;
  } catch (error) {
    console.error(`No se pudo copiar ${fileName} al directorio base:`, error);
    return null;
  }
}

function run(command, options = {}) {
  const execOptions = {
    cwd: base,
    windowsHide: true,
    ...options
  };
  if (!execOptions.cwd) {
    execOptions.cwd = base;
  }

  return new Promise((resolve, reject) => {
    console.log(`🔧 Ejecutando (shell): ${command}`);
    const child = exec(command, execOptions, (error, stdout, stderr) => {
      if (error) {
        const message = stderr?.trim() || stdout?.trim() || error.message || `El comando falló: ${command}`;
        const err = new Error(message);
        err.code = error.code;
        err.stdout = stdout;
        err.stderr = stderr;
        console.error(`❌ Error al ejecutar comando: ${message}`);
        reject(err);
        return;
      }
      console.log('✅ Comando ejecutado exitosamente');
      resolve(stdout);
    });

    child.on('error', (error) => {
      console.error(`❌ Error al iniciar comando: ${error.message}`);
      reject(error);
    });
  });
}

function sanitizeWifiTarget(target = '') {
  return typeof target === 'string' ? target.trim() : '';
}

function collectWifiCandidates(ip, port) {
  const ipTrimmed = sanitizeWifiTarget(ip);
  const portTrimmed = sanitizeWifiTarget(port);
  const requestedTarget = ipTrimmed ? (portTrimmed ? `${ipTrimmed}:${portTrimmed}` : ipTrimmed) : '';
  const baseTarget = ipTrimmed;
  const fallbackTarget = ipTrimmed && !portTrimmed ? `${ipTrimmed}:5555` : '';
  const candidates = new Set(
    [requestedTarget, baseTarget, fallbackTarget]
      .filter(Boolean)
      .map(value => value.toLowerCase())
  );
  return { requestedTarget, baseTarget, fallbackTarget, candidates };
}

function parseWifiConnectOutput(output, ip, port) {
  const { requestedTarget, baseTarget, fallbackTarget, candidates } = collectWifiCandidates(ip, port);
  const trimmedOutput = typeof output === 'string' ? output.trim() : '';
  const normalizedOutput = trimmedOutput.toLowerCase();
  const reportedTargetMatch = trimmedOutput.match(/^(?:connected to|already connected to)\s+(.+)$/i);
  const reportedTarget = sanitizeWifiTarget(reportedTargetMatch ? reportedTargetMatch[1] : '');
  if (reportedTarget) {
    candidates.add(reportedTarget.toLowerCase());
  }

  let success = false;
  candidates.forEach(candidate => {
    if (normalizedOutput === `connected to ${candidate}` || normalizedOutput === `already connected to ${candidate}`) {
      success = true;
    }
  });

  const resolvedTarget = sanitizeWifiTarget(reportedTarget || requestedTarget || baseTarget || fallbackTarget);
  return { success, target: resolvedTarget, message: trimmedOutput };
}

function parseWifiDisconnectOutput(output, target) {
  const sanitizedTarget = sanitizeWifiTarget(target);
  const normalizedTarget = sanitizedTarget.toLowerCase();
  const trimmedOutput = typeof output === 'string' ? output.trim() : '';
  const normalizedOutput = trimmedOutput.toLowerCase();
  const successMessages = new Set([
    `disconnected ${normalizedTarget}`,
    `disconnected from ${normalizedTarget}`,
    'disconnected everything'
  ]);
  const success = normalizedTarget ? successMessages.has(normalizedOutput) : normalizedOutput === 'disconnected everything';
  return { success, target: sanitizedTarget, message: trimmedOutput };
}

function broadcastWifiState({ connected, target, sender }) {
  const channel = connected ? 'wifi-connected' : 'wifi-disconnected';
  const sanitizedTarget = sanitizeWifiTarget(target);
  const payload = sanitizedTarget ? [sanitizedTarget] : [];
  const recipients = new Set();

  if (sender && typeof sender.send === 'function' && !sender.isDestroyed?.()) {
    recipients.add(sender);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    recipients.add(mainWindow.webContents);
  }

  recipients.forEach((contents) => {
    try {
      contents.send(channel, ...payload);
    } catch (error) {
      console.error('No se pudo enviar el estado de conexión Wi-Fi:', error);
    }
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendIconExtractionProgress(payload = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const sanitized = {
    stage: typeof payload.stage === 'string' ? payload.stage : undefined,
    message: typeof payload.message === 'string' ? payload.message : undefined,
    requiresUserAction: Boolean(payload.requiresUserAction),
    isError: Boolean(payload.isError),
    timestamp: Date.now()
  };
  try {
    mainWindow.webContents.send('icon-extraction-progress', sanitized);
  } catch (error) {
    console.error('No se pudo enviar el progreso de extracción de iconos:', error);
  }
}

function waitForIconExtractionContinue() {
  if (pendingIconExtractionContinue && pendingIconExtractionContinue.promise) {
    return pendingIconExtractionContinue.promise;
  }

  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });

  pendingIconExtractionContinue = {
    resolve: () => {
      if (resolvePromise) {
        resolvePromise();
        resolvePromise = null;
      }
    },
    promise
  };

  return promise;
}

function resolveIconExtractionContinue() {
  if (pendingIconExtractionContinue && typeof pendingIconExtractionContinue.resolve === 'function') {
    pendingIconExtractionContinue.resolve();
  }
  pendingIconExtractionContinue = null;
}

function clearIconExtractionContinue() {
  pendingIconExtractionContinue = null;
}

async function isIconExtractorInstalled(deviceId) {
  const baseCommand = buildAdbCommand('shell pm list packages', deviceId);
  const command = process.platform === 'win32'
    ? `${baseCommand} | findstr com.iconextractor`
    : `${baseCommand} | grep com.iconextractor`;
  try {
    const output = (await run(command)).trim();
    return output.includes('package:com.iconextractor');
  } catch {
    return false;
  }
}

async function installIconExtractor(deviceId) {
  const apkPath = await ensureIconExtractorAvailable();
  const quotedApk = `"${apkPath}"`;
  try {
    await run(buildAdbCommand(`install -r ${quotedApk}`, deviceId));
    return true;
  } catch (error) {
    console.error('No se pudo instalar IconExtractor:', error);
    throw new Error('Por favor habilite la instalación de aplicaciones USB en las opciones de desarrollador.');
  }
}

function launchExtractionScrcpy(deviceId) {
  const args = [];
  if (deviceId) {
    args.push('-s', deviceId);
  }
  args.push(
    '--max-fps=10',
    '--new-display=600x400/100',
    '--start-app=com.iconextractor',
    '--window-title',
    'Extrayendo',
    '--no-audio'
  );
  console.log(`🔧 Ejecutando (spawn): ${scrcpyExecutable} ${args.join(' ')}`);
  const child = spawn(scrcpyExecutable, args, {
    cwd: base,
    windowsHide: true,
    stdio: 'ignore'
  });
  child.on('error', (error) => {
    console.error('No se pudo iniciar scrcpy para la extracción de iconos:', error);
  });
  return child;
}

async function waitForIconExtractorPid(deviceId, { timeoutMs = 5000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const output = (await run(buildAdbCommand('shell pidof com.iconextractor', deviceId))).trim();
      if (output) {
        return output;
      }
    } catch (error) {
      const message = `${error?.message || ''}`;
      if (message.includes('device offline')) {
        throw error;
      }
    }
    await delay(intervalMs);
  }
  throw new Error('No se pudo inicializar Icon Extractor.');
}

async function waitForRemoteFileAppearance(remotePath, { timeoutMs, intervalMs, notFoundMessage }, deviceId) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const output = (await run(buildAdbCommand(`shell ls "${remotePath}"`, deviceId))).trim();
      if (output) {
        return true;
      }
    } catch (error) {
      const stderr = `${error?.stderr || ''}`;
      const message = `${error?.message || ''}`;
      if (!stderr.includes('No such file or directory') && !message.includes('No such file or directory')) {
        console.warn(`Fallo al comprobar ${remotePath}:`, error?.message || error);
      }
    }
    await delay(intervalMs);
  }
  throw new Error(notFoundMessage || `No se encontró ${remotePath}`);
}

async function pullAppsJson(remoteBase, localAppsPath, deviceId) {
  fs.mkdirSync(path.dirname(localAppsPath), { recursive: true });
  const cmd = buildAdbCommand(`pull -a "${path.posix.join(remoteBase, 'apps.json')}" "${localAppsPath}"`, deviceId);
  await run(cmd);
}

async function copyExtractedIcons(remoteBase, deviceId) {
  const tempDir = path.join(base, 'cache_iconos_tmp');
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
  fs.mkdirSync(tempDir, { recursive: true });

  const pullCmd = buildAdbCommand(`pull "${remoteBase}" "${tempDir}"`, deviceId);
  await run(pullCmd);

  const pulledRoot = path.join(tempDir, path.basename(remoteBase));
  const sourceDir = fs.existsSync(pulledRoot) ? pulledRoot : tempDir;

  fs.mkdirSync(ICON_CACHE_DIR, { recursive: true });

  if (process.platform === 'win32') {
    const robocopy = `robocopy "${sourceDir}" "${ICON_CACHE_DIR}" /E /XC /XN /XO`;
    await run(robocopy).catch((error) => {
      console.warn('robocopy finalizó con código no cero, se ignora si es benigno:', error?.message || error);
    });
  } else {
    const copyRecursive = (fromDir, toDir) => {
      const entries = fs.readdirSync(fromDir, { withFileTypes: true });
      for (const entry of entries) {
        const fromPath = path.join(fromDir, entry.name);
        const toPath = path.join(toDir, entry.name);
        if (entry.isDirectory()) {
          fs.mkdirSync(toPath, { recursive: true });
          copyRecursive(fromPath, toPath);
        } else {
          fs.mkdirSync(path.dirname(toPath), { recursive: true });
          if (!fs.existsSync(toPath)) {
            fs.copyFileSync(fromPath, toPath);
          }
        }
      }
    };
    copyRecursive(sourceDir, ICON_CACHE_DIR);
  }

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {}
}

function iconPathToFileUrl(rawPath, pkg) {
  const candidates = [];
  if (typeof rawPath === 'string' && rawPath.trim()) {
    const normalized = rawPath.trim().replace(/\\/g, path.sep);
    if (normalized.startsWith('file://')) {
      try {
        return new URL(normalized).href;
      } catch {
        /* ignore invalid url */
      }
    }
    const absolute = path.isAbsolute(normalized)
      ? normalized
      : path.join(ICON_CACHE_DIR, normalized);
    candidates.push(absolute);
  }

  if (pkg && typeof pkg === 'string' && pkg.trim()) {
    const cleanPkg = pkg.trim();
    candidates.push(path.join(ICON_CACHE_DIR, `${cleanPkg}.png`));
    candidates.push(path.join(ICON_CACHE_DIR, cleanPkg, 'icon.png'));
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const stats = fs.statSync(candidate);
      if (stats && stats.isFile()) {
        return pathToFileURL(candidate).href;
      }
    } catch {
      /* ignore missing files */
    }
  }

  return undefined;
}

async function readExtractedAppsFromDisk() {
  const appsPath = path.join(ICON_CACHE_DIR, 'apps.json');
  let raw;
  try {
    raw = await fsp.readFile(appsPath, 'utf8');
  } catch (error) {
    const err = new Error('No se pudo leer la lista de aplicaciones extraídas.');
    err.cause = error;
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const err = new Error('No se pudo interpretar la lista de aplicaciones extraídas.');
    err.cause = error;
    throw err;
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.apps)
      ? parsed.apps
      : [];

  const normalized = list
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const pkg = typeof entry.package === 'string' && entry.package.trim()
        ? entry.package.trim()
        : typeof entry.packageName === 'string' && entry.packageName.trim()
          ? entry.packageName.trim()
          : typeof entry.pkg === 'string' && entry.pkg.trim()
            ? entry.pkg.trim()
            : '';
      if (!pkg) return null;

      const name = typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim()
        : typeof entry.label === 'string' && entry.label.trim()
          ? entry.label.trim()
          : pkg;

      const iconCandidate = typeof entry.icon === 'string' && entry.icon.trim()
        ? entry.icon
        : typeof entry.iconPath === 'string' && entry.iconPath.trim()
          ? entry.iconPath
          : typeof entry.path === 'string' && entry.path.trim()
            ? entry.path
            : '';

      const icon = iconPathToFileUrl(iconCandidate, pkg);

      return {
        package: pkg,
        name,
        icon,
        processing: false
      };
    })
    .filter(Boolean);

  const nextLabelCache = new Map();
  for (const app of normalized) {
    if (!app || typeof app !== 'object') continue;
    const pkg = typeof app.package === 'string' ? app.package.trim() : '';
    const name = typeof app.name === 'string' ? app.name.trim() : '';
    if (!pkg || !name) continue;
    nextLabelCache.set(pkg, name);
  }
  cachedAppLabels = nextLabelCache;

  return normalized;
}

async function cleanupExtraction(deviceId, scrcpyProcess) {
  if (scrcpyProcess && !scrcpyProcess.killed) {
    try {
      scrcpyProcess.kill();
    } catch (error) {
      console.warn('No se pudo cerrar la ventana de extracción de scrcpy:', error);
    }
  }
  await run(buildAdbCommand('shell rm -r "/sdcard/Download/cache_iconos"', deviceId)).catch(() => {});
  await run(buildAdbCommand('shell am force-stop com.iconextractor', deviceId)).catch(() => {});
}

async function buildPresentLists() {
  // Construye las listas a partir del cache local en PC
  const presentIcons = new Set();
  if (fs.existsSync(ICON_CACHE_DIR)) {
    for (const name of fs.readdirSync(ICON_CACHE_DIR)) {
      if (name.toLowerCase().endsWith('.png')) {
        // nombre de archivo: <package>.png
        presentIcons.add(name.slice(0, -4));
      }
    }
  }

  // Construir mapa paquete -> versionCode desde apps.json si existe
  const presentVersions = {};
  const appsJsonPath = path.join(ICON_CACHE_DIR, 'apps.json');
  if (fs.existsSync(appsJsonPath)) {
    const raw = fs.readFileSync(appsJsonPath, 'utf8').trim();
    if (raw.length) {
      let data;
      try {
        data = JSON.parse(raw);
      } catch (e) {
        console.warn('[buildPresentLists] apps.json inválido, usando versiones vacías:', e);
        data = null;
      }
      // apps.json puede ser un array directo o un objeto { apps: [...] }
      const arr = Array.isArray(data) ? data : (Array.isArray(data?.apps) ? data.apps : []);
      for (const entry of arr) {
        const pkg = entry?.packageName;
        const v = entry?.versionCode;
        if (typeof pkg === 'string' && Number.isFinite(Number(v))) {
          presentVersions[pkg] = Number(v);
        }
      }
    }
  }

  return { presentIcons: Array.from(presentIcons), presentVersions };
}

async function pushPresentLists(deviceId) {
  const remoteBase = '/sdcard/Download/cache_iconos';

  // 1) Asegurar carpeta remota
  await run(buildAdbCommand(`shell mkdir -p "${remoteBase}"`, deviceId));

  // 2) Construir JSON locales
  const { presentIcons, presentVersions } = await buildPresentLists();

  // 3) Materializar a disco temporal
  const tmpDir = path.join(process.cwd(), 'icon_lists_tmp');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const presentIconsPath = path.join(tmpDir, 'present_icons.json');
  const presentVersionsPath = path.join(tmpDir, 'present_versions.json');

  // Siempre escribir ambos: [] y {} son válidos si no hay datos
  fs.writeFileSync(presentIconsPath, JSON.stringify(presentIcons), 'utf8');
  fs.writeFileSync(presentVersionsPath, JSON.stringify(presentVersions), 'utf8');

  // 4) Subirlos al móvil
  await run(buildAdbCommand(`push "${presentIconsPath}" "${remoteBase}/present_icons.json"`, deviceId));
  await run(buildAdbCommand(`push "${presentVersionsPath}" "${remoteBase}/present_versions.json"`, deviceId));

  // 5) (Opcional, útil para depurar) Listar lo que quedó en el móvil
  // await run(buildAdbCommand(`shell ls -l "${remoteBase}"`, deviceId));

  // No eliminar tmpDir aquí si lo quieres inspeccionar al fallar; si no, puedes limpiarlo:
  // fs.rmSync(tmpDir, { recursive: true, force: true });
}

async function runIconExtractionFlow(deviceId) {
  const remoteBase = '/sdcard/Download/cache_iconos';
  const localAppsPath = path.join(ICON_CACHE_DIR, 'apps.json');
  fs.mkdirSync(ICON_CACHE_DIR, { recursive: true });

  sendIconExtractionProgress({
    stage: 'starting',
    message: 'Preparando extracción de iconos...'
  });

  let scrcpyProcess = null;

  try {
    sendIconExtractionProgress({
      stage: 'checking-installation',
      message: 'Verificando Icon Extractor en el dispositivo...'
    });

    const isInstalled = await isIconExtractorInstalled(deviceId);

    if (!isInstalled) {
      sendIconExtractionProgress({
        stage: 'installing',
        message: 'Instalando Icon Extractor en el dispositivo...'
      });

      await installIconExtractor(deviceId);

      sendIconExtractionProgress({
        stage: 'installation-succeeded',
        message: 'Icon Extractor instalado correctamente.'
      });

      await run(buildAdbCommand('shell am start -n com.iconextractor/.MainActivity', deviceId));

      sendIconExtractionProgress({
        stage: 'awaiting-permissions',
        message: 'Por favor acepte los permisos en el dispositivo y dé click en continuar.',
        requiresUserAction: true
      });

      await waitForIconExtractionContinue();

      sendIconExtractionProgress({
        stage: 'permissions-confirmed',
        message: 'Continuando con la extracción...'
      });
    } else {
      sendIconExtractionProgress({
        stage: 'already-installed',
        message: 'Icon Extractor ya está disponible en el dispositivo.'
      });
    }

    sendIconExtractionProgress({
      stage: 'launching-scrcpy',
      message: 'Iniciando entorno de extracción...'
    });

    scrcpyProcess = launchExtractionScrcpy(deviceId);

    sendIconExtractionProgress({
      stage: 'waiting-app',
      message: 'Esperando que Icon Extractor inicie...'
    });

    await waitForIconExtractorPid(deviceId);

    sendIconExtractionProgress({
      stage: 'triggering-extraction',
      message: 'Iniciando extracción de iconos...'
    });

    await pushPresentLists(deviceId);

    await run(buildAdbCommand('shell am broadcast -n com.iconextractor/.StartExtractionReceiver -a com.iconextractor.START_EXTRACTION --receiver-foreground', deviceId));

    sendIconExtractionProgress({
      stage: 'waiting-start-flag',
      message: 'Esperando confirmación de inicio de extracción...'
    });

    await waitForRemoteFileAppearance(`${remoteBase}/start.flag`, {
      timeoutMs: 5000,
      intervalMs: 500,
      notFoundMessage: 'No se pudo inicializar la extracción.'
    }, deviceId);

    sendIconExtractionProgress({
      stage: 'waiting-apps-json',
      message: 'Esperando lista de aplicaciones...'
    });

    await waitForRemoteFileAppearance(`${remoteBase}/apps.json`, {
      timeoutMs: 10000,
      intervalMs: 500,
      notFoundMessage: 'No se encontró la lista de aplicaciones.'
    }, deviceId);

    sendIconExtractionProgress({
      stage: 'pulling-apps',
      message: 'Copiando lista de aplicaciones...'
    });

    await pullAppsJson(remoteBase, localAppsPath, deviceId);

    sendIconExtractionProgress({
      stage: 'apps-json-ready',
      message: 'Lista de aplicaciones disponible. Cargando nombres...'
    });

    sendIconExtractionProgress({
      stage: 'waiting-finish-flag',
      message: 'Esperando finalización de la extracción...'
    });

    await waitForRemoteFileAppearance(`${remoteBase}/finish.flag`, {
      timeoutMs: 60000,
      intervalMs: 500,
      notFoundMessage: 'No se pudo completar la extracción de iconos.'
    }, deviceId);

    sendIconExtractionProgress({
      stage: 'copying-icons',
      message: 'Copiando iconos al equipo...'
    });

    await copyExtractedIcons(remoteBase, deviceId);

    sendIconExtractionProgress({
      stage: 'completed',
      message: 'Extracción completada exitosamente.'
    });
  } catch (error) {
    resolveIconExtractionContinue();
    sendIconExtractionProgress({
      stage: 'error',
      message: error?.message || 'No se pudo completar la extracción de iconos.',
      isError: true
    });
    throw error;
  } finally {
    clearIconExtractionContinue();
    await cleanupExtraction(deviceId, scrcpyProcess);
  }
}

function spawnAsync(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`🔧 Ejecutando: ${command} ${args.join(' ')}`);
    if (options.cwd) {
      console.log(`📁 Directorio de trabajo: ${options.cwd}`);
    }

    const child = spawn(command, args, { ...options, windowsHide: true });
    let stdout = '';
    let stderr = '';

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
    }

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
    }

    child.on('error', (error) => {
      console.error(`❌ Error al ejecutar comando: ${error.message}`);
      reject(error);
    });

    child.on('close', (code) => {
      if (code === 0) {
        console.log('✅ Comando ejecutado exitosamente');
        resolve({ code, stdout, stderr });
        return;
      }

      console.error(`❌ Comando falló con código ${code}`);
      if (stderr) console.error(`STDERR: ${stderr}`);
      if (stdout) console.error(`STDOUT: ${stdout}`);

      const error = new Error(stderr.trim() || stdout.trim() || `El comando ${command} finalizó con código ${code}.`);
      error.code = code;
      error.stdout = stdout;
      error.stderr = stderr;
      reject(error);
    });
  });
}

function fileExistsSync(targetPath) {
  try {
    fs.accessSync(targetPath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeVersion(version) {
  if (version === undefined || version === null) return null;
  const value = String(version).trim();
  if (!value) return null;
  const withoutPrefix = value.replace(/^v/i, '');
  if (!withoutPrefix) return null;
  const rawParts = withoutPrefix.split('.');
  const parts = [];
  for (let i = 0; i < rawParts.length && parts.length < 3; i += 1) {
    const segment = rawParts[i];
    if (typeof segment !== 'string') {
      parts.push('0');
      continue;
    }
    const match = segment.match(/^(\d+)/);
    parts.push(match ? match[1] : '0');
  }
  while (parts.length < 3) {
    parts.push('0');
  }
  return parts.join('.');
}

function normalizeTag(version) {
  const normalized = normalizeVersion(version);
  return normalized ? `v${normalized}` : null;
}

function compareVersions(a, b) {
  const parse = (input) => {
    const normalized = normalizeVersion(input);
    if (!normalized) return [0, 0, 0];
    return normalized.split('.').map((part) => Number.parseInt(part, 10) || 0);
  };
  const left = parse(a);
  const right = parse(b);
  const maxLength = Math.max(left.length, right.length);
  for (let i = 0; i < maxLength; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff > 0) return 1;
    if (diff < 0) return -1;
  }
  return 0;
}

function extractVersionFromMarker(name) {
  if (typeof name !== 'string') return null;
  if (!name.startsWith(SCRCPY_MARKER_PREFIX)) return null;
  return normalizeVersion(name.slice(SCRCPY_MARKER_PREFIX.length));
}

function extractVersionFromAssetName(name) {
  if (typeof name !== 'string') return null;
  const markerMatch = name.match(/scrcpy-win64-v([\d.]+)/i);
  if (markerMatch && markerMatch[1]) {
    return normalizeVersion(markerMatch[1]);
  }
  const genericMatch = name.match(/v([\d.]+)/i);
  if (genericMatch && genericMatch[1]) {
    return normalizeVersion(genericMatch[1]);
  }
  return null;
}

async function listMarkerDirectories() {
  try {
    const entries = await fsp.readdir(base, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(SCRCPY_MARKER_PREFIX))
      .map((entry) => entry.name);
  } catch (error) {
    return [];
  }
}

async function getInstalledMarkerInfo(forceRefresh = false) {
  if (!forceRefresh && installedScrcpyInfo) {
    return installedScrcpyInfo;
  }
  const markers = await listMarkerDirectories();
  if (!markers.length) {
    installedScrcpyInfo = null;
    return null;
  }
  let selectedMarker = markers[0];
  let selectedVersion = extractVersionFromMarker(selectedMarker) || '0.0.0';
  for (let i = 1; i < markers.length; i += 1) {
    const marker = markers[i];
    const version = extractVersionFromMarker(marker) || '0.0.0';
    if (compareVersions(version, selectedVersion) > 0) {
      selectedMarker = marker;
      selectedVersion = version;
    }
  }
  installedScrcpyInfo = { markerName: selectedMarker, version: selectedVersion };
  return installedScrcpyInfo;
}

function emitScrcpyEvent(type, payload = {}) {
  if (!type) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('scrcpy-lifecycle-event', { type, payload });
  }
}

function deliverLauncherUpdatePayload() {
  if (!pendingLauncherUpdatePayload) return;
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindowLoaded) return;
  try {
    mainWindow.webContents.send('launcher-update-available', pendingLauncherUpdatePayload);
  } catch (error) {
    console.error('No se pudo enviar la notificación de actualización del launcher:', error);
  }
}

function queueLauncherUpdatePayload(payload) {
  pendingLauncherUpdatePayload = payload;
  deliverLauncherUpdatePayload();
}

const SCRCPY_ERROR_MESSAGES = {
  network: 'Error de conexión a internet.',
  download: 'Error en la descarga.',
  extract: 'Error en la descompresión.',
  corrupt: 'Archivo corrupto.',
};

function getScrcpyErrorPayload(error) {
  if (!error) {
    return { code: 'unknown', message: 'Ocurrió un error inesperado.' };
  }
  const code = typeof error.code === 'string' ? error.code : (error.code ? String(error.code) : 'unknown');
  const message = typeof error.userMessage === 'string' && error.userMessage.trim()
    ? error.userMessage.trim()
    : (SCRCPY_ERROR_MESSAGES[code] || 'Ocurrió un error inesperado.');
  return { code, message };
}

function fetchJson(url, redirectCount = 0, userAgent = SCRCPY_USER_AGENT) {
  return new Promise((resolve, reject) => {
    if (!url) {
      const error = new Error('URL inválida.');
      error.code = 'network';
      reject(error);
      return;
    }
    if (redirectCount > SCRCPY_MAX_REDIRECTS) {
      const error = new Error('Demasiadas redirecciones.');
      error.code = 'network';
      reject(error);
      return;
    }
    const normalizedAgent = typeof userAgent === 'string' && userAgent.trim()
      ? userAgent.trim()
      : SCRCPY_USER_AGENT;
    const request = https.get(url, {
      headers: {
        'User-Agent': normalizedAgent,
        Accept: 'application/vnd.github+json',
        'Accept-Encoding': 'identity',
      },
    }, (response) => {
      const { statusCode = 0, headers = {} } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.resume();
        const redirected = new URL(headers.location, url).toString();
        resolve(fetchJson(redirected, redirectCount + 1, normalizedAgent));
        return;
      }
      if (statusCode !== 200) {
        response.resume();
        const error = new Error(`Respuesta inesperada (${statusCode}).`);
        error.code = 'network';
        reject(error);
        return;
      }
      let raw = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        raw += chunk;
      });
      response.on('end', () => {
        try {
          const parsed = JSON.parse(raw);
          resolve(parsed);
        } catch (parseError) {
          const error = parseError instanceof Error ? parseError : new Error('Respuesta inválida.');
          error.code = 'network';
          reject(error);
        }
      });
    });
    request.on('error', (error) => {
      const err = error instanceof Error ? error : new Error(String(error || 'Error de red.'));
      err.code = 'network';
      reject(err);
    });
  });
}

function extractChangelogSummary(raw) {
  if (typeof raw !== 'string') {
    return '';
  }

  const lines = raw.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line.trim().toLowerCase().startsWith('**scrcpy v'));
  if (startIndex === -1) {
    return raw.trim();
  }

  const result = [];
  let encounteredList = false;

  for (let index = startIndex; index < lines.length; index += 1) {
    const originalLine = lines[index];
    const trimmed = originalLine.trim();

    if (index !== startIndex) {
      if (!trimmed && encounteredList) {
        break;
      }
      if (trimmed.startsWith('---')) {
        break;
      }
      if (trimmed.startsWith('<a ')) {
        break;
      }
      if (/^#+\s+/u.test(trimmed)) {
        break;
      }
    }

    result.push(trimmed ? originalLine.trimEnd() : '');
    if (trimmed.startsWith('- ')) {
      encounteredList = true;
    }
  }

  const summary = result.join('\n').trim();
  return summary || raw.trim();
}

async function fetchLatestRelease(force = false) {
  if (!force && latestReleaseCache) {
    return latestReleaseCache;
  }
  const data = await fetchJson(SCRCPY_RELEASE_API, 0, SCRCPY_USER_AGENT);
  if (!data || typeof data !== 'object') {
    const error = new Error('No se pudo obtener la información de la versión.');
    error.code = 'network';
    throw error;
  }
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const asset = assets.find((item) => {
    if (!item || typeof item !== 'object') return false;
    const { name, browser_download_url: downloadUrl } = item;
    if (typeof name !== 'string' || typeof downloadUrl !== 'string') return false;
    const normalizedName = name.toLowerCase();
    return normalizedName.includes(SCRCPY_DOWNLOAD_IDENTIFIER) && normalizedName.endsWith(SCRCPY_ARCHIVE_EXTENSION);
  });
  if (!asset || typeof asset.browser_download_url !== 'string') {
    const error = new Error('No se encontró el paquete de Windows x64.');
    error.code = 'download';
    throw error;
  }

  const normalizedVersion = normalizeVersion(data.tag_name) || extractVersionFromAssetName(asset.name);
  if (!normalizedVersion) {
    const error = new Error('No se pudo determinar la versión de scrcpy.');
    error.code = 'corrupt';
    throw error;
  }

  const tagName = normalizeTag(data.tag_name) || normalizeTag(normalizedVersion) || null;
  const releaseName = typeof data.name === 'string' && data.name.trim()
    ? data.name.trim()
    : `scrcpy ${tagName || normalizeTag(normalizedVersion) || ''}`.trim();
  const rawChangelog = typeof data.body === 'string' ? data.body : '';
  const changelog = extractChangelogSummary(rawChangelog);

  latestReleaseCache = {
    raw: data,
    asset: {
      name: typeof asset.name === 'string'
        ? asset.name
        : `${SCRCPY_DOWNLOAD_IDENTIFIER}-${tagName || normalizedVersion}${SCRCPY_ARCHIVE_EXTENSION}`,
      url: asset.browser_download_url,
      size: Number(asset.size) || null,
    },
    normalizedVersion,
    tagName,
    releaseName,
    changelog,
  };
  return latestReleaseCache;
}

async function fetchLatestLauncherRelease() {
  const data = await fetchJson(LAUNCHER_RELEASE_API, 0, DEFAULT_USER_AGENT);
  if (!data || typeof data !== 'object') {
    const error = new Error('No se pudo obtener la información de la versión del launcher.');
    error.code = 'network';
    throw error;
  }

  const normalizedVersion = normalizeVersion(data.tag_name || data.name);
  if (!normalizedVersion) {
    const error = new Error('No se pudo determinar la versión del launcher.');
    error.code = 'corrupt';
    throw error;
  }

  const rawChangelog = typeof data.body === 'string' ? data.body : '';
  const changelog = extractChangelogSummary(rawChangelog);
  const releaseUrl = typeof data.html_url === 'string' && data.html_url.trim()
    ? data.html_url.trim()
    : LAUNCHER_RELEASE_LATEST_URL;

  const assets = Array.isArray(data.assets) ? data.assets : [];
  let portableAsset = null;
  let setupAsset = null;
  let firstDownloadableAsset = null;

  assets.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    const { browser_download_url: downloadUrl } = entry;
    if (typeof downloadUrl !== 'string') return;
    const trimmedUrl = downloadUrl.trim();
    if (!trimmedUrl) return;
    const normalizedAsset = {
      name: typeof entry.name === 'string' ? entry.name : '',
      url: trimmedUrl,
    };
    if (!firstDownloadableAsset) {
      firstDownloadableAsset = normalizedAsset;
    }
    const name = typeof entry.name === 'string' ? entry.name.toLowerCase() : '';
    if (!portableAsset && name.includes('portable')) {
      portableAsset = normalizedAsset;
    }
    if (!setupAsset && (name.includes('setup') || name.includes('installer') || name.includes('instalador'))) {
      setupAsset = normalizedAsset;
    }
  });

  let recommendedAsset = isPortable ? (portableAsset || setupAsset) : (setupAsset || portableAsset);
  if (!recommendedAsset) {
    recommendedAsset = firstDownloadableAsset;
  }

  return {
    version: normalizedVersion,
    changelog,
    releaseUrl,
    recommendedAsset: recommendedAsset || null,
  };
}

async function checkLauncherUpdate() {
  try {
    const latest = await fetchLatestLauncherRelease();
    if (!latest || !latest.version) {
      return false;
    }

    const localVersion = normalizeVersion(appVersion) || '0.0.0';
    if (compareVersions(latest.version, localVersion) <= 0) {
      return false;
    }

    const payload = {
      version: latest.version,
      changelog: latest.changelog,
      releaseUrl: latest.releaseUrl || LAUNCHER_RELEASE_LATEST_URL,
    };

    if (latest.recommendedAsset) {
      payload.recommendedAsset = latest.recommendedAsset;
    }

    queueLauncherUpdatePayload(payload);
    return true;
  } catch (error) {
    console.error('No se pudo verificar la actualización del launcher:', error);
    return false;
  }
}

async function removePathIfExists(targetPath) {
  if (!targetPath) return;
  try {
    await fsp.rm(targetPath, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

async function downloadFile(url, destination, onProgress) {
  let resolved = false;
  let rejectedError = null;
  let current = 0;
  try {
    await new Promise((resolve, reject) => {
      const attempt = (nextUrl, redirectCount = 0) => {
        if (!nextUrl) {
          const error = new Error('URL inválida.');
          error.code = 'download';
          reject(error);
          return;
        }
        if (redirectCount > SCRCPY_MAX_REDIRECTS) {
          const error = new Error('Demasiadas redirecciones en la descarga.');
          error.code = 'download';
          reject(error);
          return;
        }
        const request = https.get(nextUrl, {
          headers: {
            'User-Agent': SCRCPY_USER_AGENT,
            Accept: 'application/octet-stream',
            'Accept-Encoding': 'identity',
          },
        }, (response) => {
          const { statusCode = 0, headers = {} } = response;
          if (statusCode >= 300 && statusCode < 400 && headers.location) {
            response.resume();
            const redirected = new URL(headers.location, nextUrl).toString();
            attempt(redirected, redirectCount + 1);
            return;
          }
          if (statusCode !== 200) {
            response.resume();
            const error = new Error(`Error de descarga (${statusCode}).`);
            error.code = statusCode === 404 ? 'download' : 'network';
            reject(error);
            return;
          }
          const total = Number(headers['content-length']) || 0;
          current = 0;
          const fileStream = fs.createWriteStream(destination);
          response.on('data', (chunk) => {
            current += chunk.length;
            if (typeof onProgress === 'function') {
              const percent = total > 0 ? Math.min(100, (current / total) * 100) : null;
              onProgress({ received: current, total, percent });
            }
          });
          response.on('error', (error) => {
            fileStream.destroy();
            const err = error instanceof Error ? error : new Error(String(error || 'Error en la descarga.'));
            const originalCode = error && error.code ? String(error.code) : undefined;
            if (!err.code) err.code = originalCode === 'ENOTFOUND' ? 'network' : 'download';
            reject(err);
          });
          pipeline(response, fileStream, (error) => {
            if (error) {
              const err = error instanceof Error ? error : new Error(String(error || 'Error en la descarga.'));
              const originalCode = error && error.code ? String(error.code) : undefined;
              if (!err.code) {
                err.code = originalCode === 'ENOTFOUND' ? 'network' : 'download';
              }
              reject(err);
              return;
            }
            resolve();
          });
        });
        request.on('error', (error) => {
          const err = error instanceof Error ? error : new Error(String(error || 'Error en la descarga.'));
          const originalCode = error && error.code ? String(error.code) : undefined;
          if (!err.code) err.code = originalCode === 'ENOTFOUND' ? 'network' : 'download';
          reject(err);
        });
      };
      attempt(url);
    });
    resolved = true;
  } catch (error) {
    rejectedError = error;
    throw error;
  } finally {
    if (!resolved && rejectedError) {
      await removePathIfExists(destination);
    }
  }
}

async function extractArchive(archivePath) {
  return new Promise((resolve, reject) => {
    const extraction = spawn('tar', ['-xf', archivePath], { cwd: base, windowsHide: true });
    let stderr = '';
    extraction.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    extraction.on('error', (error) => {
      const err = error instanceof Error ? error : new Error(String(error || 'Error al descomprimir.'));
      err.code = err.code || 'extract';
      reject(err);
    });
    extraction.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      const error = new Error(stderr.trim() || `La descompresión finalizó con código ${code}.`);
      error.code = 'extract';
      reject(error);
    });
  });
}

async function finalizeScrcpyInstallation({ normalizedVersion, expectedMarker, existingMarkers }) {
  const existingSet = existingMarkers instanceof Set ? existingMarkers : new Set(existingMarkers || []);
  let markers = await listMarkerDirectories();
  let markerName = markers.includes(expectedMarker) ? expectedMarker : null;
  if (!markerName) {
    const newMarkers = markers.filter((marker) => !existingSet.has(marker));
    if (newMarkers.length) {
      markerName = newMarkers[0];
    } else if (markers.length) {
      markerName = markers[0];
    }
  }
  if (!markerName) {
    const error = new Error('No se encontró la carpeta extraída de scrcpy.');
    error.code = 'corrupt';
    throw error;
  }
  if (markerName !== expectedMarker) {
    await removePathIfExists(path.join(base, expectedMarker));
    await fsp.rename(path.join(base, markerName), path.join(base, expectedMarker));
    markerName = expectedMarker;
  }

  const markerPath = path.join(base, markerName);
  const contents = await fsp.readdir(markerPath);
  for (const entry of contents) {
    const source = path.join(markerPath, entry);
    const destination = path.join(base, entry);
    await removePathIfExists(destination);
    await fsp.rename(source, destination);
  }

  markers = await listMarkerDirectories();
  for (const marker of markers) {
    if (marker !== markerName) {
      await removePathIfExists(path.join(base, marker));
    }
  }

  installedScrcpyInfo = { markerName, version: normalizedVersion };
  return markerName;
}

async function downloadAndInstallScrcpy(release, context) {
  if (!release || !release.asset || !release.asset.url) {
    const error = new Error('No hay un paquete de descarga disponible.');
    error.code = 'download';
    throw error;
  }
  if (ongoingScrcpyDownload) {
    const error = new Error('Ya existe una descarga en progreso.');
    error.code = 'busy';
    throw error;
  }

  ongoingScrcpyDownload = context;
  const normalizedVersion = release.normalizedVersion;
  const expectedMarker = `${SCRCPY_MARKER_PREFIX}${normalizedVersion}`;
  const archiveName = release.asset.name && release.asset.name.endsWith(SCRCPY_ARCHIVE_EXTENSION)
    ? release.asset.name
    : `${expectedMarker}${SCRCPY_ARCHIVE_EXTENSION}`;
  const archivePath = path.join(base, archiveName);
  const startEvent = context === DOWNLOAD_CONTEXT_UPDATE ? 'update-started' : 'initial-download-started';
  emitScrcpyEvent(startEvent, {
    version: normalizedVersion,
    releaseName: release.releaseName,
    size: release.asset.size || null,
  });

  const existingMarkers = new Set(await listMarkerDirectories());
  await removePathIfExists(archivePath);
  await removePathIfExists(path.join(base, expectedMarker));

  try {
    emitScrcpyEvent('download-stage', { context, stage: 'downloading' });
    await downloadFile(release.asset.url, archivePath, (progress) => {
      emitScrcpyEvent('download-progress', { context, ...progress });
    });

    emitScrcpyEvent('download-stage', { context, stage: 'extracting' });
    await extractArchive(archivePath);

    emitScrcpyEvent('download-stage', { context, stage: 'installing' });
    await finalizeScrcpyInstallation({
      normalizedVersion,
      expectedMarker,
      existingMarkers,
    });

    const completeEvent = context === DOWNLOAD_CONTEXT_UPDATE ? 'update-complete' : 'initial-download-complete';
    emitScrcpyEvent(completeEvent, {
      version: normalizedVersion,
      releaseName: release.releaseName,
    });
  } catch (error) {
    const payload = getScrcpyErrorPayload(error);
    const event = context === DOWNLOAD_CONTEXT_UPDATE ? 'update-error' : 'initial-download-error';
    emitScrcpyEvent(event, payload);
    if (error && typeof error === 'object') {
      error.scrcpyHandled = true;
    }
    throw error;
  } finally {
    ongoingScrcpyDownload = null;
    await removePathIfExists(archivePath);
  }
}

async function initializeScrcpyLifecycle() {
  const adbPath = path.join(base, 'adb.exe');
  const hasAdb = fs.existsSync(adbPath);
  const installed = await getInstalledMarkerInfo(true);
  let release;
  try {
    release = await fetchLatestRelease();
  } catch (error) {
    if (!hasAdb || !installed) {
      const payload = getScrcpyErrorPayload(error);
      emitScrcpyEvent('initial-download-error', payload);
    } else {
      const payload = getScrcpyErrorPayload(error);
      emitScrcpyEvent('update-check-error', payload);
    }
    return;
  }

  if (!hasAdb || !installed) {
    try {
      await downloadAndInstallScrcpy(release, DOWNLOAD_CONTEXT_INITIAL);
    } catch (error) {
      console.error('Error instalando scrcpy por primera vez:', error);
    }
    return;
  }

  if (compareVersions(installed.version, release.normalizedVersion) < 0) {
    emitScrcpyEvent('update-available', {
      currentVersion: installed.version,
      version: release.normalizedVersion,
      releaseName: release.releaseName,
      tagName: release.tagName,
      changelog: release.changelog,
      size: release.asset.size || null,
    });
  }
}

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

function buildWindowTitleArgs(title) {
  if (typeof title !== 'string') return [];
  const normalized = title.trim().replace(/\s+/g, ' ');
  if (!normalized) return [];
  return ['--window-title', normalized];
}

function normalizeKeepAppOpenPreference(value) {
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 0) return true;
    if (value === 0) return false;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (!normalized || normalized === 'inherit' || normalized === 'default' || normalized === 'global') {
      return null;
    }
    if (['keep', 'mantener', 'stay', 'true', '1', 'open', 'mantener-abierta'].includes(normalized)) {
      return true;
    }
    if (['close', 'cerrar', 'destroy', 'false', '0'].includes(normalized)) {
      return false;
    }
  }
  return null;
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
  if (typeof settings.autoStartAudio === 'boolean') {
    sanitized.autoStartAudio = settings.autoStartAudio;
  }
  if (typeof settings.startWithWindows === 'boolean') {
    sanitized.startWithWindows = settings.startWithWindows;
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

function getGlobalSettings(forceReload = false) {
  if (!forceReload && cachedGlobalSettings) {
    return cachedGlobalSettings;
  }
  const prefs = readPrefs();
  cachedGlobalSettings = extractGlobalSettings(prefs);
  return cachedGlobalSettings;
}

function saveGlobalSettings(newSettings = {}) {
  const prefs = readPrefs();
  const merged = { ...extractGlobalSettings(prefs), ...sanitizeGlobalSettings(newSettings) };
  prefs.__globalSettings = merged;
  writePrefs(prefs);
  cachedGlobalSettings = merged;
  return merged;
}

const scrcpySessions = new Map();
let nextScrcpySessionId = 1;
let activeVideoSessions = 0;

const audioState = {
  sessionId: null,
  requestedAutomatically: false,
  requestedManually: false,
  keepAliveWithoutVideo: false,
  closing: false,
  suppressedByUser: false
};

function isVideoSession(session) {
  return Boolean(session && (session.type === 'app' || session.type === 'mirror'));
}

function hasVisibleVideoSession() {
  for (const session of scrcpySessions.values()) {
    if (isVideoSession(session) && session.windowVisible) {
      return true;
    }
  }
  return false;
}

function getAudioSession() {
  if (audioState.sessionId && scrcpySessions.has(audioState.sessionId)) {
    return scrcpySessions.get(audioState.sessionId);
  }
  for (const session of scrcpySessions.values()) {
    if (session.type === 'audio') {
      audioState.sessionId = session.id;
      return session;
    }
  }
  audioState.sessionId = null;
  return null;
}

function getAudioStateForRenderer() {
  return {
    active: Boolean(getAudioSession()),
    activeVideoSessions,
    requestedAutomatically: audioState.requestedAutomatically,
    requestedManually: audioState.requestedManually,
    keepAliveWithoutVideo: audioState.keepAliveWithoutVideo,
    closing: audioState.closing,
    suppressedByUser: audioState.suppressedByUser
  };
}

function notifyAudioStateChange() {
  const state = getAudioStateForRenderer();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('audio-state-changed', state);
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('audio-state-changed', state);
  }
}

function requestAudioShutdown(session, options = {}) {
  if (!session || !session.process) return;
  if (session.closing) return;
  const suppressedByUser = Boolean(options.suppressedByUser);
  session.closing = true;
  audioState.closing = true;
  audioState.suppressedByUser = suppressedByUser;
  try {
    session.process.kill();
  } catch (error) {
    console.error('Failed to stop audio session:', error);
    audioState.closing = false;
  }
  notifyAudioStateChange();
}

function shouldMaintainAudio() {
  if (audioState.requestedManually && audioState.keepAliveWithoutVideo) {
    return true;
  }
  if (audioState.suppressedByUser && !audioState.requestedManually) {
    return false;
  }
  if (activeVideoSessions > 0 && hasVisibleVideoSession()) {
    if (audioState.requestedManually || audioState.requestedAutomatically) {
      return true;
    }
    const settings = getGlobalSettings();
    return settings.autoStartAudio !== false;
  }
  return false;
}

function maybeEnsureAudioForVideo() {
  const audioSession = getAudioSession();
  if (audioSession) {
    if (audioState.closing) {
      audioState.closing = false;
      audioSession.closing = false;
    }
    audioSession.hasLinkedVideo = true;
    audioSession.manualPersistWithoutVideo = false;
    audioState.keepAliveWithoutVideo = false;
    notifyAudioStateChange();
    return;
  }
  if (!hasVisibleVideoSession()) {
    return;
  }
  if (audioState.suppressedByUser && !audioState.requestedManually) {
    return;
  }
  if (audioState.requestedManually) {
    audioState.suppressedByUser = false;
    startAudioSession({ requestedManually: true });
    return;
  }
  const settings = getGlobalSettings();
  if (settings.autoStartAudio !== false) {
    audioState.requestedAutomatically = true;
    audioState.suppressedByUser = false;
    startAudioSession({ requestedAutomatically: true });
  } else {
    audioState.requestedAutomatically = false;
    notifyAudioStateChange();
  }
}

function handleNoVideoSessions(options = {}) {
  const force = Boolean(options.force);
  if (audioState.requestedManually && audioState.keepAliveWithoutVideo) {
    notifyAudioStateChange();
    return;
  }
  if (!force && activeVideoSessions !== 0 && hasVisibleVideoSession()) {
    return;
  }
  audioState.requestedAutomatically = false;
  audioState.requestedManually = false;
  audioState.keepAliveWithoutVideo = false;
  const audioSession = getAudioSession();
  if (audioSession) {
    requestAudioShutdown(audioSession);
  } else {
    notifyAudioStateChange();
  }
}

function onScrcpyWindowVisibilityChanged(sessionId, visible) {
  const session = scrcpySessions.get(sessionId);
  if (!session || !isVideoSession(session)) {
    return;
  }
  const wasVisible = Boolean(session.windowVisible);
  session.windowVisible = Boolean(visible);
  session.lastSeenAt = Date.now();
  if (session.windowVisible) {
    maybeEnsureAudioForVideo();
    notifyAudioStateChange();
    return;
  }
  if (wasVisible && !hasVisibleVideoSession()) {
    handleNoVideoSessions({ force: true });
  } else {
    notifyAudioStateChange();
  }
}

function onAudioSessionTerminated(session) {
  if (audioState.sessionId === session.id) {
    audioState.sessionId = null;
  }
  const wasClosing = audioState.closing || session.closing;
  session.closing = false;
  if (wasClosing) {
    audioState.closing = false;
    audioState.keepAliveWithoutVideo = audioState.requestedManually && audioState.keepAliveWithoutVideo;
    if (!audioState.keepAliveWithoutVideo) {
      audioState.requestedManually = false;
    }
    audioState.requestedAutomatically = false;
    notifyAudioStateChange();
    return;
  }
  audioState.closing = false;
  audioState.suppressedByUser = true;
  audioState.requestedAutomatically = false;
  audioState.requestedManually = false;
  audioState.keepAliveWithoutVideo = false;
  notifyAudioStateChange();
}

function onVideoSessionTerminated() {
  if (activeVideoSessions > 0) {
    activeVideoSessions -= 1;
    if (activeVideoSessions < 0) activeVideoSessions = 0;
  }
  if (activeVideoSessions === 0) {
    handleNoVideoSessions();
  } else {
    notifyAudioStateChange();
  }
}

function launchScrcpyProcess(executable, args = [], metadata = {}) {
  const finalArgs = Array.isArray(args) ? args : [];
  const spawnOptions = {
    cwd: base,
    stdio: 'ignore'
  };
  if (process.platform === 'win32' && metadata && metadata.type === 'audio') {
    spawnOptions.windowsHide = true;
  }
  let child;
  try {
    child = spawn(executable, finalArgs, spawnOptions);
  } catch (error) {
    console.error('Failed to launch scrcpy:', error);
    return null;
  }

  const id = nextScrcpySessionId++;
  const session = {
    id,
    command: [executable, ...finalArgs].join(' '),
    process: child,
    type: metadata.type || 'unknown',
    title: metadata.title || '',
    package: metadata.package,
    requestedAutomatically: Boolean(metadata.requestedAutomatically),
    requestedManually: Boolean(metadata.requestedManually),
    manualPersistWithoutVideo: Boolean(metadata.manualPersistWithoutVideo),
    closing: false,
    windowVisible: Boolean(metadata.windowVisible),
    lastSeenAt: metadata.lastSeenAt || 0
  };

  scrcpySessions.set(id, session);

  if (session.type === 'audio') {
    audioState.sessionId = id;
    audioState.closing = false;
  } else if (isVideoSession(session)) {
    activeVideoSessions += 1;
    audioState.keepAliveWithoutVideo = false;
    session.windowVisible = process.platform !== 'win32';
    session.lastSeenAt = session.windowVisible ? Date.now() : 0;
    if (process.platform === 'win32') {
      windowTracker.register(session.id, session.title, (visible) => {
        onScrcpyWindowVisibilityChanged(session.id, visible);
      });
    } else {
      maybeEnsureAudioForVideo();
    }
  }

  const finalize = () => {
    if (session.finalized) return;
    session.finalized = true;
    if (isVideoSession(session)) {
      windowTracker.unregister(session.id);
    }
    scrcpySessions.delete(id);
    if (session.type === 'audio') {
      onAudioSessionTerminated(session);
    } else if (isVideoSession(session)) {
      onVideoSessionTerminated();
    }
    notifyAudioStateChange();
  };

  child.on('close', finalize);
  child.on('error', (error) => {
    console.error(`scrcpy ${session.type || 'session'} error:`, error);
    finalize();
  });

  notifyAudioStateChange();
  return session;
}

function startAudioSession(options = {}) {
  const requestedAutomatically = Boolean(options.requestedAutomatically);
  const requestedManually = Boolean(options.requestedManually);
  const existing = getAudioSession();
  if (existing) {
    audioState.suppressedByUser = false;
    if (requestedAutomatically) {
      audioState.requestedAutomatically = true;
      existing.requestedAutomatically = true;
    }
    if (requestedManually) {
      audioState.requestedManually = true;
      existing.requestedManually = true;
      existing.manualPersistWithoutVideo = activeVideoSessions === 0;
      audioState.keepAliveWithoutVideo = existing.manualPersistWithoutVideo;
    } else if (activeVideoSessions > 0) {
      audioState.keepAliveWithoutVideo = false;
      existing.manualPersistWithoutVideo = false;
    }
    audioState.closing = false;
    existing.closing = false;
    notifyAudioStateChange();
    return existing;
  }

  audioState.suppressedByUser = false;
  if (requestedAutomatically) {
    audioState.requestedAutomatically = true;
  }
  if (requestedManually) {
    audioState.requestedManually = true;
    audioState.keepAliveWithoutVideo = activeVideoSessions === 0;
  } else if (activeVideoSessions > 0) {
    audioState.keepAliveWithoutVideo = false;
  }
  audioState.closing = false;

  const args = ['--no-video', '--no-control'];
  if (currentDevice) args.push('-s', currentDevice);
  const windowTitleArgs = buildWindowTitleArgs('scrcpy audio');
  if (windowTitleArgs.length) {
    args.push(...windowTitleArgs);
  }

  const session = launchScrcpyProcess(scrcpyExecutable, args, {
    type: 'audio',
    title: 'scrcpy audio',
    requestedAutomatically: audioState.requestedAutomatically,
    requestedManually: audioState.requestedManually,
    manualPersistWithoutVideo: audioState.keepAliveWithoutVideo
  });

  return session;
}

function applyGlobalSettings(settings) {
  if (!settings) return;
  if (settings.autoStartAudio === false) {
    audioState.requestedAutomatically = false;
    if (!audioState.requestedManually && activeVideoSessions > 0) {
      const audioSession = getAudioSession();
      if (audioSession) {
        requestAudioShutdown(audioSession);
      }
    }
  } else if (activeVideoSessions > 0) {
    maybeEnsureAudioForVideo();
  }
  notifyAudioStateChange();
}

function createWindow() {
  mainWindowLoaded = false;
  mainWindow = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    frame: false,
    resizable: false,
    transparent: true,
    backgroundColor: '#00000000',
    show: false,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    ensureFloatingButtonHierarchy();
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.webContents.once('did-finish-load', () => {
    mainWindowLoaded = true;
    initializeScrcpyLifecycle();
    broadcastThemeUpdate();
    deliverLauncherUpdatePayload();
  });

  mainWindow.on('show', ensureFloatingButtonHierarchy);
  mainWindow.on('focus', ensureFloatingButtonHierarchy);

  mainWindow.on('blur', () => {
    if (!autoHideModeEnabled) return;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    requestAutoHideHide();
  });

  mainWindow.on('close', event => {
    if (isAppQuitting) {
      return;
    }
    if (autoHideModeEnabled) {
      event.preventDefault();
      requestAutoHideHide();
      try {
        mainWindow.hide();
      } catch {
        /* noop */
      }
      return;
    }
    isAppQuitting = true;
  });

  mainWindow.on('closed', () => {
    if (settingsWindow) {
      settingsWindow.close();
      settingsWindow = null;
    }
    if (shortcutsWindow) {
      shortcutsWindow.close();
      shortcutsWindow = null;
    }
    if (floatingButtonWindow) {
      floatingButtonWindow.close();
      floatingButtonWindow = null;
    }
    mainWindowLoaded = false;
    mainWindow = null;
  });
}

function createFloatingButtonWindow() {
  if (floatingButtonWindow) return floatingButtonWindow;

  const primaryDisplay = screen.getPrimaryDisplay();
  const displayBounds = primaryDisplay?.bounds || {};
  const displayHeight = displayBounds?.height || WINDOW_HEIGHT;
  const displayX = typeof displayBounds?.x === 'number' ? displayBounds.x : 0;
  const displayY = typeof displayBounds?.y === 'number' ? displayBounds.y : 0;
  const buttonSize = Math.min(Math.round(displayHeight * 0.0444), 214);

  floatingButtonWindow = new BrowserWindow({
    width: buttonSize,
    height: buttonSize,
    x: displayX - 1,
    y: displayY - 1,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'floating-preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  floatingButtonWindow.setAlwaysOnTop(true, 'screen-saver');
  floatingButtonWindow.setIgnoreMouseEvents(true, { forward: true });
  ensureFloatingButtonHierarchy();

  floatingButtonWindow.once('ready-to-show', () => {
    if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;
    floatingButtonWindow.showInactive();
    ensureFloatingButtonHierarchy();
  });

  floatingButtonWindow.on('closed', () => {
    stopCursorBroadcasting();
    awaitingInitialRevealAck = false;
    floatingButtonWindow = null;
  });

  floatingButtonWindow.loadFile(path.join(__dirname, 'Floating_button.html'));
  floatingButtonWindow.webContents.once('did-finish-load', () => {
    if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;
    floatingButtonWindow.webContents.send('auto-hide-mode-changed', autoHideModeEnabled);
    floatingButtonWindow.webContents.send('auto-hide-visibility', autoHideCurrentlyVisible);
    startCursorBroadcasting();
    ensureFloatingButtonHierarchy();
  });
  return floatingButtonWindow;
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
    icon: ICON_PATH,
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
  settingsWindow.webContents.once('did-finish-load', () => {
    broadcastThemeUpdate();
  });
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
    icon: ICON_PATH,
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
  shortcutsWindow.webContents.once('did-finish-load', () => {
    broadcastThemeUpdate();
  });
  return shortcutsWindow;
}

app.whenReady().then(async () => {
  try {
    await ensureIconExtractorAvailable();
  } catch (error) {
    console.error('Error preparando IconExtractor.apk:', error);
  }
  PREF_PATH = path.join(app.getPath('userData'), 'preferences.json');
  let startupApplied = false;
  try {
    const settings = getGlobalSettings(true);
    if (settings && typeof settings.startWithWindows === 'boolean') {
      startupApplied = await ensureStartupEnabled(settings.startWithWindows);
      if (startupApplied) {
        try {
          await syncStartupIfNeeded();
        } catch (syncError) {
          console.error('No se pudo sincronizar el inicio automático portable:', syncError);
        }
      }
    }
  } catch (error) {
    console.error('No se pudo preparar la opción de inicio automático:', error);
  }
  createWindow();
  createFloatingButtonWindow();
  broadcastThemeUpdate();
  checkLauncherUpdate().catch((error) => {
    console.error('Fallo inesperado al comprobar actualizaciones del launcher:', error);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  isAppQuitting = true;
  destroyTray();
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

ipcMain.on('floating-button-set-interactive', (_event, interactive) => {
  if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;
  const shouldIgnore = !interactive;
  floatingButtonWindow.setIgnoreMouseEvents(shouldIgnore, { forward: true });
  if (!shouldIgnore) {
    ensureFloatingButtonHierarchy();
  }
});

ipcMain.on('floating-button-clicked', () => {
  if (!autoHideModeEnabled) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (autoHideCurrentlyVisible) {
    requestAutoHideHide();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  bringMainWindowToFront();
  if (!mainWindow.isFocused()) mainWindow.focus();
  mainWindow.webContents.send('auto-hide-command', { type: 'show' });
});

ipcMain.on('floating-button-context-menu', () => {
  if (!autoHideModeEnabled) return;
  if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;
  popupTrayContextMenu(floatingButtonWindow);
});

ipcMain.handle('auto-hide-start-activation-move', async (_event, duration) => {
  try {
    return await startAutoHideActivationMove(duration);
  } catch (error) {
    console.error('No se pudo iniciar el movimiento físico del auto ocultamiento:', error);
    throw error;
  }
});

ipcMain.handle('auto-hide-cancel-activation-move', () => {
  const cancelled = cancelAutoHideActivationMove({
    reason: new Error('Cancelado por el renderizador'),
    silent: false
  });
  return cancelled;
});

ipcMain.handle('request-initial-auto-hide-reveal', async () => {
  if (!autoHideModeEnabled) return false;

  createFloatingButtonWindow();
  if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return false;

  try {
    awaitingInitialRevealAck = true;
    startCursorBroadcasting();
    floatingButtonWindow.webContents.send('floating-button-initial-reveal');
    ensureFloatingButtonHierarchy();
    return true;
  } catch (error) {
    awaitingInitialRevealAck = false;
    console.error('No se pudo solicitar la animación inicial del botón flotante:', error);
    return false;
  }
});

ipcMain.on('floating-button-initial-reveal-complete', () => {
  const shouldNotify = awaitingInitialRevealAck;
  awaitingInitialRevealAck = false;

  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (!shouldNotify && !autoHideModeEnabled) return;

  try {
    mainWindow.webContents.send('initial-auto-hide-reveal-ready');
  } catch (error) {
    console.error('No se pudo notificar la animación inicial del botón flotante:', error);
  }
});

ipcMain.handle('get-theme-info', () => getThemePayload());

ipcMain.handle('set-auto-hide-enabled', (_event, enabled) => {
  return applyAutoHideState(enabled, { notifyRenderer: false });
});

ipcMain.on('auto-hide-visibility', (_event, visible) => {
  autoHideCurrentlyVisible = Boolean(visible);
  updateMainWindowPointerInteractivity();
  if (!floatingButtonWindow || floatingButtonWindow.isDestroyed()) return;
  floatingButtonWindow.webContents.send('auto-hide-visibility', autoHideCurrentlyVisible);
  ensureFloatingButtonHierarchy();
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

function buildAdbCommand(args, deviceOverride) {
  const override = typeof deviceOverride === 'string' ? deviceOverride.trim() : '';
  const activeDevice = override || (typeof currentDevice === 'string' ? currentDevice.trim() : '');
  const deviceArgs = activeDevice ? ` -s ${activeDevice}` : '';
  return `${adb}${deviceArgs} ${args}`;
}

ipcMain.handle('scrcpy-start-update', async () => {
  if (ongoingScrcpyDownload) {
    return { started: false, reason: 'busy' };
  }
  try {
    const release = latestReleaseCache || await fetchLatestRelease();
    const installed = await getInstalledMarkerInfo();
    if (installed && compareVersions(installed.version, release.normalizedVersion) >= 0) {
      return { started: false, reason: 'up-to-date' };
    }
    await downloadAndInstallScrcpy(release, DOWNLOAD_CONTEXT_UPDATE);
    return { started: true };
  } catch (error) {
    if (error && error.code === 'busy') {
      return { started: false, reason: 'busy' };
    }
    const payload = getScrcpyErrorPayload(error);
    if (!error || !error.scrcpyHandled) {
      emitScrcpyEvent('update-error', payload);
    }
    return { started: false, reason: payload.code };
  }
});

ipcMain.handle('scrcpy-retry-initial-download', async () => {
  await initializeScrcpyLifecycle();
  return true;
});

ipcMain.handle('open-external', async (_event, url) => {
  if (typeof url !== 'string') return false;
  const normalized = url.trim();
  if (!normalized) return false;
  try {
    await shell.openExternal(normalized);
    return true;
  } catch (error) {
    console.error('Failed to open external link:', error);
    return false;
  }
});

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
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (autoHideModeEnabled) {
    requestAutoHideHide();
    try {
      mainWindow.hide();
    } catch {
      /* noop */
    }
    return false;
  }
  initiateAppQuit();
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  } catch {
    /* noop */
  }
  return true;
});

ipcMain.handle('quit-app', () => {
  initiateAppQuit();
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  } catch {
    /* noop */
  }
  return true;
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

ipcMain.handle('disconnect-device', async (event, deviceId) => {
  const target = sanitizeWifiTarget(deviceId);
  if (!target) return '';
  let output = '';
  try {
    output = await run(`${adb} disconnect ${target}`);
  } catch (error) {
    const message = typeof error?.message === 'string' ? error.message : '';
    if (message && /no such device/i.test(message)) {
      const friendlyMessage = target
        ? `El dispositivo ${target} ya no está conectado.`
        : 'El dispositivo ya no está conectado.';
      broadcastWifiState({ connected: false, target, sender: event?.sender });
      return friendlyMessage;
    }
    throw error;
  }
  if (target.includes(':')) {
    const { success } = parseWifiDisconnectOutput(output, target);
    if (success) {
      broadcastWifiState({ connected: false, target, sender: event?.sender });
    }
  }
  return output;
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
  const connectTarget = [ip, port]
    .filter(part => {
      if (typeof part === 'string') {
        return Boolean(part.trim());
      }
      return Boolean(part);
    })
    .map(part => (typeof part === 'string' ? part.trim() : part));
  const target = connectTarget.filter(Boolean).join(':');
  if (!target) return '';
  const output = await run(`${adb} connect ${target}`);
  const { success, target: resolvedTarget } = parseWifiConnectOutput(output, ip, port);
  if (success) {
    broadcastWifiState({ connected: true, target: resolvedTarget || target, sender: event?.sender });
  }
  return output;
});

ipcMain.handle('run-icon-extraction-flow', async (_event, deviceId) => {
  await runIconExtractionFlow(deviceId || currentDevice || '');
  return true;
});

ipcMain.handle('icon-extraction-continue', async () => {
  resolveIconExtractionContinue();
  return true;
});

ipcMain.handle('load-extracted-apps', async () => {
  const apps = await readExtractedAppsFromDisk();
  return apps;
});

ipcMain.handle('startup:get', async () => {
  if (!startupEnvAvailable()) {
    return { enabled: false, error: 'Función no disponible en este entorno.' };
  }
  try {
    const enabled = await isStartupEnabled();
    return { enabled, error: null };
  } catch (error) {
    console.error('[startup:get] error', error);
    return { enabled: false, error: error.message };
  }
});

ipcMain.handle('startup:set', async (_event, enabled) => {
  if (!startupEnvAvailable()) {
    return { enabled: false, error: 'Función no disponible en este entorno.' };
  }
  try {
    const ok = await ensureStartupEnabled(Boolean(enabled));
    if (ok && isPortable) {
      await syncStartupIfNeeded();
    }
    return { enabled: ok, error: null };
  } catch (error) {
    console.error('[startup:set] error', error);
    return { enabled: false, error: error.message };
  }
});

function getCachedLabel(packageName) {
  if (typeof packageName !== 'string') {
    return null;
  }

  const normalized = packageName.trim();
  if (!normalized) {
    return null;
  }

  if (!(cachedAppLabels instanceof Map)) {
    return null;
  }

  const label = cachedAppLabels.get(normalized);
  if (typeof label === 'string' && label.trim()) {
    return label.trim();
  }

  return null;
}

ipcMain.handle('launch-app', async (event, pkg, config) => {
  config = config && typeof config === 'object' ? config : {};
  const prefs = readPrefs();
  const globalSettings = extractGlobalSettings(prefs);
  cachedGlobalSettings = globalSettings;
  const configKeepPreference = normalizeKeepAppOpenPreference(config.keepAppOpenOnClose);

  const buildStoredPreferencePayload = () => {
    const payload = {};
    if (typeof config.orientation === 'string' && config.orientation) {
      payload.orientation = config.orientation;
    }
    if (config.width !== undefined) {
      payload.width = config.width;
    }
    if (config.height !== undefined) {
      payload.height = config.height;
    }
    if (config.density !== undefined) {
      payload.density = config.density;
    }
    if (typeof configKeepPreference === 'boolean') {
      payload.keepAppOpenOnClose = configKeepPreference;
    }
    return payload;
  };

  const applyPreferenceSave = (key) => {
    const payload = buildStoredPreferencePayload();
    if (Object.keys(payload).length === 0) {
      if (Object.prototype.hasOwnProperty.call(prefs, key)) {
        delete prefs[key];
        return true;
      }
      return false;
    }
    prefs[key] = payload;
    return true;
  };

  let prefsChanged = false;
  if (config.saveForThis) {
    prefsChanged = applyPreferenceSave(pkg) || prefsChanged;
  }
  if (config.saveForAll) {
    prefsChanged = applyPreferenceSave('*') || prefsChanged;
  }
  if (prefsChanged) {
    writePrefs(prefs);
  }

  const pref = prefs[pkg] || prefs['*'] || {};
  const prefKeepPreference = normalizeKeepAppOpenPreference(pref.keepAppOpenOnClose);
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

  const args = ['--no-audio'];
  if (globalSettings.preventDeviceSleep !== false) {
    args.push('--stay-awake');
  }
  const keepAppOpenOnClose =
    typeof configKeepPreference === 'boolean'
      ? configKeepPreference
      : typeof prefKeepPreference === 'boolean'
        ? prefKeepPreference
        : globalSettings.closeOnVdClose !== false;
  if (keepAppOpenOnClose) {
    args.push('--no-vd-destroy-content');
  }
  if (device) args.push('-s', device);
  const appBitRate = Number(globalSettings.appBitRate);
  if (appBitRate) args.push(`--video-bit-rate=${appBitRate}M`);
  if (resolution) args.push(`--new-display=${resolution}/${density}`);
  if (globalSettings.turnScreenOffOnApps) {
    args.push('--turn-screen-off');
  }
  args.push(`--start-app=${pkg}`);
  const rawWindowTitle =
    (typeof config.appName === 'string' && config.appName.trim()) || getCachedLabel(pkg) || pkg;
  const sanitizedTitle = rawWindowTitle ? rawWindowTitle.trim() : '';
  const baseWindowTitle = sanitizedTitle
    ? (sanitizedTitle.toLowerCase().endsWith(' scrcpy') ? sanitizedTitle : `${sanitizedTitle} scrcpy`)
    : 'scrcpy';
  const windowTitleArgs = buildWindowTitleArgs(baseWindowTitle);
  if (windowTitleArgs.length) {
    args.push(...windowTitleArgs);
  }
  const session = launchScrcpyProcess(scrcpyExecutable, args, {
    type: 'app',
    title: baseWindowTitle,
    package: pkg
  });
  return Boolean(session);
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
  const args = ['--no-audio'];
  if (settings.preventDeviceSleep !== false) {
    args.push('--stay-awake');
  }
  if (bitRate) args.push(`--video-bit-rate=${bitRate}M`);
  if (settings.turnScreenOffOnMirror) {
    args.push('--turn-screen-off');
  }
  if (currentDevice) args.push('-s', currentDevice);
  const windowTitleArgs = buildWindowTitleArgs('scrcpy mirror');
  if (windowTitleArgs.length) {
    args.push(...windowTitleArgs);
  }
  launchScrcpyProcess(scrcpyExecutable, args, { type: 'mirror', title: 'scrcpy mirror' });
});

ipcMain.handle('activate-audio', () => {
  const audioSession = getAudioSession();
  if (audioSession) {
    audioState.requestedAutomatically = false;
    audioState.requestedManually = false;
    audioState.keepAliveWithoutVideo = false;
    audioState.suppressedByUser = true;
    const wasClosing = Boolean(audioSession.closing);
    if (!wasClosing) {
      requestAudioShutdown(audioSession, { suppressedByUser: true });
    } else {
      audioState.closing = true;
      notifyAudioStateChange();
    }
    return getAudioStateForRenderer();
  }

  audioState.requestedAutomatically = false;
  audioState.requestedManually = true;
  audioState.keepAliveWithoutVideo = activeVideoSessions === 0;
  audioState.closing = false;
  audioState.suppressedByUser = false;
  startAudioSession({ requestedManually: true });
  return getAudioStateForRenderer();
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
  const merged = saveGlobalSettings(settings);
  applyGlobalSettings(merged);
  return merged;
});

ipcMain.handle('get-audio-state', () => {
  return getAudioStateForRenderer();
});

ipcMain.handle('reset-app-counts', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('reset-app-counts');
  }
  return true;
});
