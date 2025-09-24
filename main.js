const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { exec, spawn } = require('child_process');
const windowTracker = require('./windowTracker');
const fs = require('fs');
const https = require('https');
const { pipeline } = require('stream');

const WINDOW_WIDTH = 432;
const WINDOW_HEIGHT = 648;

let mainWindow;
let settingsWindow;
let shortcutsWindow;
let currentDevice = '';
const base = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
const adb = process.platform === 'win32' ? `"${path.join(base, 'adb.exe')}"` : 'adb';
const scrcpyExecutable = process.platform === 'win32' ? path.join(base, 'scrcpy.exe') : 'scrcpy';
const AAPT2_EXECUTABLE = process.platform === 'win32' ? path.join(base, 'aapt2.exe') : 'aapt2';
let PREF_PATH;
let appLabelCache = null;
const labelQueue = [];
const queuedLabelPackages = new Set();
let isProcessingLabels = false;
const TEMP_APK_NAME = '__tmp_app_label.apk';
let appIconCache = null;
const iconQueue = [];
const queuedIconPackages = new Set();
const failedIconPackages = new Set();
let isProcessingIcons = false;
const DEFAULT_GLOBAL_SETTINGS = {
  closeOnVdClose: true,
  mirrorBitRate: 10,
  appBitRate: 8,
  turnScreenOffOnApps: false,
  turnScreenOffOnMirror: false,
  preventDeviceSleep: true,
  autoStartAudio: true
};

const fsp = fs.promises;
const resourcesDir = path.join(__dirname, 'Resources');
const ICON_PATH = path.join(resourcesDir, 'icon.png');
const AAPT2_FILENAME = 'aapt2.exe';
const ICON_CACHE_DIR_NAME = 'cache_iconos';
const ICON_CACHE_DIR = path.join(base, ICON_CACHE_DIR_NAME);
const ICON_TEMP_PREFIX = 'TEMP_ICON_';
const ICON_DENSITY_ORDER = ['xxhdpi', 'xxxhdpi', 'xhdpi', 'hdpi', 'mdpi'];
const ICON_LAYER_EXTENSIONS = ['.png', '.webp', '.jpg', '.jpeg'];

const SCRCPY_RELEASE_API = 'https://api.github.com/repos/Genymobile/scrcpy/releases/latest';
const SCRCPY_MARKER_PREFIX = 'scrcpy-win64-v';
const SCRCPY_DOWNLOAD_IDENTIFIER = 'scrcpy-win64';
const SCRCPY_ARCHIVE_EXTENSION = '.zip';
const SCRCPY_USER_AGENT = 'SmallScrcpyLauncher/1.0';
const SCRCPY_MAX_REDIRECTS = 5;
const DOWNLOAD_CONTEXT_INITIAL = 'initial';
const DOWNLOAD_CONTEXT_UPDATE = 'update';

let latestReleaseCache = null;
let ongoingScrcpyDownload = null;
let installedScrcpyInfo = null;

let cachedGlobalSettings = null;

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

async function ensureAapt2Available() {
  if (process.platform !== 'win32') return;
  try {
    await ensureResourceFile(AAPT2_FILENAME);
  } catch (error) {
    console.error('No se pudo asegurar la presencia de aapt2.exe:', error);
  }
}

async function runAapt2(args = [], options = {}) {
  if (!Array.isArray(args)) {
    throw new Error('Los argumentos de aapt2 deben proporcionarse como un arreglo.');
  }
  if (process.platform === 'win32') {
    await ensureAapt2Available();
  }
  const spawnOptions = { cwd: options.cwd || base };
  return spawnAsync(AAPT2_EXECUTABLE, args, spawnOptions);
}

async function ensureIconCacheDir() {
  try {
    await fsp.mkdir(ICON_CACHE_DIR, { recursive: true });
  } catch (error) {
    if (error && error.code !== 'EEXIST') {
      throw error;
    }
  }
  return ICON_CACHE_DIR;
}

function sanitizePackageForTemp(pkg) {
  if (typeof pkg !== 'string' || !pkg) return 'app';
  return pkg.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function spawnAsync(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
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
      reject(error);
    });
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ code, stdout, stderr });
        return;
      }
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

let sharpInstance = null;
let ensuringSharpPromise = null;

function tryLoadSharp() {
  try {
    // eslint-disable-next-line global-require
    return require('sharp');
  } catch (error) {
    try {
      const { createRequire } = require('module');
      const candidate = fileExistsSync(path.join(base, 'package.json'))
        ? path.join(base, 'package.json')
        : __filename;
      const customRequire = createRequire(candidate);
      return customRequire('sharp');
    } catch {
      return null;
    }
  }
}

async function ensureSharpAvailable() {
  if (sharpInstance) return sharpInstance;
  if (ensuringSharpPromise) return ensuringSharpPromise;

  ensuringSharpPromise = (async () => {
    let sharp = tryLoadSharp();
    if (sharp) return sharp;

    const npmExecutable = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    try {
      await spawnAsync(npmExecutable, ['install', 'sharp', '--no-audit', '--no-fund'], { cwd: base });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error || 'Error al instalar sharp.'));
      console.error('No se pudo instalar sharp automáticamente:', err);
      throw err;
    }

    sharp = tryLoadSharp();
    if (!sharp) {
      throw new Error('Sharp no está disponible tras intentar instalarlo.');
    }
    return sharp;
  })();

  try {
    sharpInstance = await ensuringSharpPromise;
    return sharpInstance;
  } finally {
    ensuringSharpPromise = null;
  }
}

async function getSharpInstance() {
  if (sharpInstance) return sharpInstance;
  try {
    return await ensureSharpAvailable();
  } catch (error) {
    console.error('No se pudo asegurar la disponibilidad de sharp:', error);
    return null;
  }
}

function parseColorValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-fA-F]{4}$/.test(trimmed)) {
    const a = trimmed[1];
    const r = trimmed[2];
    const g = trimmed[3];
    const b = trimmed[4];
    return { r: parseInt(`${r}${r}`, 16), g: parseInt(`${g}${g}`, 16), b: parseInt(`${b}${b}`, 16), alpha: parseInt(`${a}${a}`, 16) / 255 };
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    const r = parseInt(trimmed.slice(3, 5), 16);
    const g = parseInt(trimmed.slice(5, 7), 16);
    const b = parseInt(trimmed.slice(7, 9), 16);
    const alpha = parseInt(trimmed.slice(1, 3), 16) / 255;
    return { r, g, b, alpha };
  }
  const rgbMatch = trimmed.match(/^rgba?\(([^)]+)\)$/i);
  if (rgbMatch) {
    const parts = rgbMatch[1].split(',').map((part) => part.trim());
    if (parts.length >= 3) {
      const r = Number.parseInt(parts[0], 10);
      const g = Number.parseInt(parts[1], 10);
      const b = Number.parseInt(parts[2], 10);
      const alpha = parts.length > 3 ? Number.parseFloat(parts[3]) : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(alpha)) {
        return { r, g, b, alpha: Math.max(0, Math.min(1, alpha)) };
      }
    }
  }
  return null;
}

async function ensureJavaAvailable() {
  if (process.platform !== 'win32') {
    return 'java';
  }
  const portableJava = path.join(base, 'jre_portable', 'bin', 'java.exe');
  if (fileExistsSync(portableJava)) return portableJava;

  let fallback = null;
  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.startsWith('jdk-') && !entry.name.startsWith('microsoft-jdk-21.')) continue;
      const candidate = path.join(base, entry.name, 'bin', 'java.exe');
      if (fileExistsSync(candidate)) {
        fallback = candidate;
        break;
      }
    }
  } catch {
    /* ignore */
  }
  if (fallback) return fallback;

  const downloadPath = path.join(base, 'openjdk21.zip');
  try {
    await downloadFile('https://aka.ms/download-jdk/microsoft-jdk-21.0.8-windows-x64.zip', downloadPath);
    await extractArchive(downloadPath);
  } catch (error) {
    console.error('No se pudo descargar el JDK portable:', error);
  } finally {
    try {
      await removePathIfExists(downloadPath);
    } catch {
      /* ignore */
    }
  }

  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.startsWith('microsoft-jdk-21.0.') && !entry.name.startsWith('jdk-21.')) continue;
      const targetDir = path.join(base, 'jre_portable');
      if (!fileExistsSync(targetDir)) {
        try {
          await fsp.rename(path.join(base, entry.name), targetDir);
        } catch (error) {
          console.error('No se pudo renombrar el JDK portable:', error);
        }
      }
      break;
    }
  } catch (error) {
    console.error('No se pudo preparar el entorno de Java:', error);
  }

  if (fileExistsSync(portableJava)) return portableJava;

  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.startsWith('jdk-') && !entry.name.startsWith('microsoft-jdk-21.')) continue;
      const candidate = path.join(base, entry.name, 'bin', 'java.exe');
      if (fileExistsSync(candidate)) {
        return candidate;
      }
    }
  } catch {
    /* ignore */
  }

  return 'java';
}

async function ensureApktoolAvailable() {
  const jarPath = path.join(base, 'apktool.jar');
  const batPath = path.join(base, 'apktool.bat');
  if (!fileExistsSync(jarPath)) {
    try {
      await downloadFile('https://bitbucket.org/iBotPeaches/apktool/downloads/apktool_2.9.3.jar', jarPath);
    } catch (error) {
      console.error('No se pudo descargar apktool.jar:', error);
    }
  }
  if (process.platform === 'win32' && !fileExistsSync(batPath)) {
    try {
      await downloadFile('https://raw.githubusercontent.com/iBotPeaches/Apktool/master/scripts/windows/apktool.bat', batPath);
    } catch (error) {
      console.error('No se pudo descargar apktool.bat:', error);
    }
  }
  return fileExistsSync(jarPath) ? jarPath : null;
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

function fetchJson(url, redirectCount = 0) {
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
    const request = https.get(url, {
      headers: {
        'User-Agent': SCRCPY_USER_AGENT,
        Accept: 'application/vnd.github+json',
        'Accept-Encoding': 'identity',
      },
    }, (response) => {
      const { statusCode = 0, headers = {} } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        response.resume();
        const redirected = new URL(headers.location, url).toString();
        resolve(fetchJson(redirected, redirectCount + 1));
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
  const data = await fetchJson(SCRCPY_RELEASE_API);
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

function createWindow() {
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
    const [x, y] = mainWindow.getPosition();
    mainWindow.setPosition(x - 7, y - 7);
    mainWindow.show();
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.webContents.once('did-finish-load', () => {
    initializeScrcpyLifecycle();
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
  return shortcutsWindow;
}

app.whenReady().then(async () => {
  PREF_PATH = path.join(app.getPath('userData'), 'preferences.json');
  await ensureAapt2Available();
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

function getAppIconCache(forceRefresh = false) {
  if (!forceRefresh && appIconCache) return appIconCache;
  const cache = {};
  try {
    if (fileExistsSync(ICON_CACHE_DIR)) {
      const entries = fs.readdirSync(ICON_CACHE_DIR, { withFileTypes: true });
      entries.forEach((entry) => {
        if (!entry.isFile()) return;
        const lower = entry.name.toLowerCase();
        if (!lower.endsWith('.png')) return;
        const pkg = entry.name.slice(0, -4);
        if (!pkg) return;
        cache[pkg] = path.join(ICON_CACHE_DIR, entry.name);
      });
    }
  } catch (error) {
    console.error('No se pudo leer la caché de iconos:', error);
  }
  appIconCache = cache;
  return cache;
}

function getCachedIconPath(pkg) {
  if (!pkg) return null;
  const cache = getAppIconCache();
  return cache[pkg] || null;
}

function getCachedIconUrl(pkg) {
  const iconPath = getCachedIconPath(pkg);
  if (!iconPath) return null;
  try {
    return pathToFileURL(iconPath).href;
  } catch {
    return null;
  }
}

async function saveIconToCache(pkg, sourcePath) {
  if (!pkg || !sourcePath) return null;
  try {
    const cacheDir = await ensureIconCacheDir();
    const destination = path.join(cacheDir, `${pkg}.png`);
    const extension = path.extname(sourcePath).toLowerCase();
    if (extension === '.png') {
      await fsp.copyFile(sourcePath, destination);
    } else {
      const sharp = await getSharpInstance();
      if (!sharp) {
        throw new Error('Sharp no disponible para convertir iconos.');
      }
      await sharp(sourcePath).png().toFile(destination);
    }
    const cache = { ...getAppIconCache() };
    cache[pkg] = destination;
    appIconCache = cache;
    return destination;
  } catch (error) {
    console.error(`No se pudo guardar el icono para ${pkg}:`, error);
    return null;
  }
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

function queueAppIcons(packages = []) {
  const icons = getAppIconCache();
  packages.forEach((pkg) => {
    if (!pkg) return;
    if (icons[pkg] || queuedIconPackages.has(pkg) || failedIconPackages.has(pkg)) return;
    queuedIconPackages.add(pkg);
    iconQueue.push(pkg);
  });
  processIconQueue();
}

async function processIconQueue() {
  if (isProcessingIcons) return;
  isProcessingIcons = true;
  while (iconQueue.length) {
    const pkg = iconQueue.shift();
    queuedIconPackages.delete(pkg);
    if (!pkg || getCachedIconPath(pkg)) continue;

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('package-icon-started', pkg);
    }

    let success = false;
    try {
      const result = await extractIconForPackage(pkg);
      success = Boolean(result);
      if (success) {
        failedIconPackages.delete(pkg);
      } else {
        failedIconPackages.add(pkg);
      }
    } catch (error) {
      console.error(`Failed to extract icon for ${pkg}:`, error);
      failedIconPackages.add(pkg);
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('package-icon-updated', {
        package: pkg,
        icon: success ? getCachedIconUrl(pkg) : null,
        success
      });
    }
  }
  isProcessingIcons = false;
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

    const { stdout: dumpOutput } = await runAapt2(['dump', 'badging', tempApkPath]);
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

async function getPackageApkPaths(pkg) {
  const pathOutput = await run(buildAdbCommand(`shell pm path ${pkg}`));
  return pathOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('package:'))
    .map((line) => line.slice('package:'.length).trim())
    .filter(Boolean);
}

function parseIconInfoFromBadging(output) {
  if (typeof output !== 'string') return null;
  const entries = new Map();
  const regex = /application-icon-([\w-]+):'([^']+)'/g;
  let match = regex.exec(output);
  while (match) {
    const density = match[1];
    const resource = match[2] ? match[2].trim() : '';
    if (density && resource) {
      entries.set(density, resource);
    }
    match = regex.exec(output);
  }
  const fallbackMatch = output.match(/application:\s+label='[^']*'\s+icon='([^']+)'/);
  if (fallbackMatch && fallbackMatch[1]) {
    const resource = fallbackMatch[1].trim();
    if (resource) {
      entries.set('default', resource);
    }
  }
  const searchOrder = [...ICON_DENSITY_ORDER, 'default'];
  for (const density of searchOrder) {
    const resource = entries.get(density);
    if (!resource) continue;
    const extension = path.extname(resource).toLowerCase();
    const type = extension === '.xml' ? 'xml' : 'file';
    return { density, path: resource, type };
  }
  const firstEntry = entries.values().next();
  if (firstEntry && !firstEntry.done) {
    const resource = firstEntry.value;
    const extension = path.extname(resource).toLowerCase();
    return { density: 'default', path: resource, type: extension === '.xml' ? 'xml' : 'file' };
  }
  return null;
}

async function extractFileFromApk(apkPath, resourcePath, destinationDir) {
  if (!apkPath || !resourcePath || !destinationDir) return null;
  const normalizedResource = resourcePath.replace(/^\.\/?/, '').replace(/\\/g, '/');
  try {
    await spawnAsync('tar', ['-xf', apkPath, normalizedResource], { cwd: destinationDir });
  } catch (error) {
    console.error(`No se pudo extraer ${resourcePath} de ${apkPath}:`, error);
    return null;
  }
  const extractedPath = path.join(destinationDir, normalizedResource.split('/').join(path.sep));
  if (fileExistsSync(extractedPath)) {
    return extractedPath;
  }
  return null;
}

async function decodeApkFile(apkPath, outputDir) {
  if (!apkPath || !outputDir) return null;
  const javaPath = await ensureJavaAvailable();
  const apktoolJar = await ensureApktoolAvailable();
  if (!apktoolJar) return null;
  try {
    await removePathIfExists(outputDir);
  } catch {
    /* ignore */
  }
  try {
    await spawnAsync(javaPath, ['-jar', apktoolJar, 'd', '-f', apkPath, '-o', outputDir], { cwd: base });
    return outputDir;
  } catch (error) {
    console.error(`No se pudo decodificar ${apkPath}:`, error);
    return null;
  }
}

function parseAdaptiveIconXml(xmlContent) {
  if (typeof xmlContent !== 'string') return { background: null, foreground: null, monochrome: null };
  const backgroundMatch = xmlContent.match(/<background[^>]*android:drawable="([^"]+)"[^>]*>/i);
  const foregroundMatch = xmlContent.match(/<foreground[^>]*android:drawable="([^"]+)"[^>]*>/i);
  const monochromeMatch = xmlContent.match(/<monochrome[^>]*android:drawable="([^"]+)"[^>]*>/i);
  return {
    background: backgroundMatch ? backgroundMatch[1] : null,
    foreground: foregroundMatch ? foregroundMatch[1] : null,
    monochrome: monochromeMatch ? monochromeMatch[1] : null,
  };
}

function parseAdaptiveIconXmlTreeOutput(output) {
  if (typeof output !== 'string') {
    return { background: null, foreground: null, monochrome: null };
  }
  const result = { background: null, foreground: null, monochrome: null };
  const lines = output.split(/\r?\n/);
  let currentSection = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const elementMatch = line.match(/^E:\s+([^\s(]+)/);
    if (elementMatch) {
      const name = elementMatch[1].toLowerCase();
      if (name === 'background' || name === 'foreground' || name === 'monochrome') {
        currentSection = name;
      } else if (name === 'adaptive-icon') {
        currentSection = null;
      } else {
        currentSection = null;
      }
      continue;
    }
    if (!currentSection) continue;
    const attributeMatch = line.match(/^A:\s+([\w:.-]+)\([^)]*\)=\s*(.+)$/);
    if (!attributeMatch) continue;
    const attributeName = attributeMatch[1];
    if (!attributeName.toLowerCase().endsWith('drawable')) continue;
    const rawValue = attributeMatch[2].split(/\s+/)[0];
    if (!result[currentSection]) {
      result[currentSection] = rawValue ? rawValue.trim() : null;
    }
  }
  return result;
}

function isResourceIdReference(value) {
  if (typeof value !== 'string') return false;
  return /^@0x[0-9a-f]+$/i.test(value.trim());
}

function extractResourceNamesForIds(resourcesOutput, targetIds) {
  const found = new Map();
  if (typeof resourcesOutput !== 'string' || !targetIds || !targetIds.size) {
    return found;
  }
  const regexes = [
    /resource\s+0x([0-9a-fA-F]+)\s+([^\s]+)/g,
    /spec\s+resource\s+0x([0-9a-fA-F]+)\s+([^\s]+)/g,
  ];
  const wanted = new Set(targetIds);
  for (const regex of regexes) {
    regex.lastIndex = 0;
    let match = regex.exec(resourcesOutput);
    while (match) {
      const id = `0x${match[1].toLowerCase()}`;
      if (wanted.has(id) && !found.has(id)) {
        found.set(id, match[2]);
        if (found.size === wanted.size) {
          return found;
        }
      }
      match = regex.exec(resourcesOutput);
    }
  }
  return found;
}

async function normalizeAdaptiveIconReferences(refs = {}, localApks = []) {
  const normalized = { ...refs };
  const pending = Object.entries(normalized)
    .map(([key, value]) => ({ key, value: typeof value === 'string' ? value.trim() : value }))
    .filter((entry) => entry.value && isResourceIdReference(entry.value));
  if (!pending.length) {
    return normalized;
  }

  const unresolved = new Map();
  for (const entry of pending) {
    const id = entry.value.slice(1).toLowerCase();
    if (!unresolved.has(id)) {
      unresolved.set(id, []);
    }
    unresolved.get(id).push(entry.key);
  }

  const targetIds = new Set(unresolved.keys());
  for (const apk of localApks) {
    if (!targetIds.size) break;
    let resourcesOutput = '';
    try {
      const { stdout } = await runAapt2(['dump', 'resources', apk.localPath]);
      resourcesOutput = stdout;
    } catch (error) {
      console.error(`No se pudo analizar la tabla de recursos de ${apk.localName}:`, error);
      continue;
    }
    const found = extractResourceNamesForIds(resourcesOutput, targetIds);
    for (const [id, name] of found.entries()) {
      const keys = unresolved.get(id);
      if (!keys) continue;
      for (const key of keys) {
        normalized[key] = name ? `@${name}` : normalized[key];
      }
      unresolved.delete(id);
      targetIds.delete(id);
    }
  }

  return normalized;
}

async function dumpAdaptiveIconTree(iconPathInApk, localApks = []) {
  if (!iconPathInApk) return null;
  for (const apk of localApks) {
    try {
      const { stdout } = await runAapt2(['dump', 'xmltree', '--file', iconPathInApk, apk.localPath]);
      if (typeof stdout === 'string' && stdout.includes('adaptive-icon')) {
        return stdout;
      }
    } catch (error) {
      // Intenta con el siguiente APK
    }
  }
  return null;
}

function parseResourceReference(reference) {
  if (typeof reference !== 'string') return null;
  const trimmed = reference.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('res/')) {
    return { type: 'path', path: trimmed };
  }
  const match = trimmed.match(/^@(?:(\w+):)?([\w-]+)\/([\w\-.]+)$/);
  if (!match) return null;
  return {
    namespace: match[1] || '',
    type: match[2],
    name: match[3],
  };
}

function extractColorValueFromXml(content, name) {
  if (typeof content !== 'string' || !name) return null;
  const escaped = escapeRegExp(name);
  const colorRegex = new RegExp(`<color\\s+name=["']${escaped}["'][^>]*>([^<]+)</color>`, 'i');
  const colorMatch = content.match(colorRegex);
  if (colorMatch && colorMatch[1]) {
    return colorMatch[1].trim();
  }
  const itemRegex1 = new RegExp(`<item\\s+name=["']${escaped}["'][^>]*type=["']color["'][^>]*>([^<]+)</item>`, 'i');
  const itemRegex2 = new RegExp(`<item[^>]*type=["']color["'][^>]*name=["']${escaped}["'][^>]*>([^<]+)</item>`, 'i');
  const itemMatch = content.match(itemRegex1) || content.match(itemRegex2);
  if (itemMatch && itemMatch[1]) {
    return itemMatch[1].trim();
  }
  return null;
}

function resolveAndroidColor(name) {
  if (!name) return null;
  const map = {
    black: '#000000',
    white: '#ffffff',
    transparent: { r: 0, g: 0, b: 0, alpha: 0 },
    holo_blue_light: '#33b5e5',
    holo_green_light: '#99cc00',
    holo_red_light: '#ff4444',
  };
  const normalized = name.toLowerCase();
  return map[normalized] || null;
}

async function resolveColorResource(decodedDirs, name, visited = new Set()) {
  if (!name || visited.has(name)) return null;
  visited.add(name);
  for (const dir of decodedDirs) {
    const resDir = path.join(dir, 'res');
    if (!fileExistsSync(resDir)) continue;
    const subdirs = fs.readdirSync(resDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('values'))
      .map((entry) => path.join(resDir, entry.name));
    for (const valuesDir of subdirs) {
      let files = [];
      try {
        files = fs.readdirSync(valuesDir, { withFileTypes: true });
      } catch {
        files = [];
      }
      for (const file of files) {
        if (!file.isFile() || !file.name.toLowerCase().endsWith('.xml')) continue;
        let content = '';
        try {
          content = fs.readFileSync(path.join(valuesDir, file.name), 'utf8');
        } catch {
          content = '';
        }
        if (!content) continue;
        const value = extractColorValueFromXml(content, name);
        if (!value) continue;
        if (value.startsWith('@color/')) {
          const nested = await resolveColorResource(decodedDirs, value.slice('@color/'.length), visited);
          if (nested) return nested;
          continue;
        }
        if (value.startsWith('@android:color/')) {
          const androidColor = resolveAndroidColor(value.slice('@android:color/'.length));
          if (androidColor) return androidColor;
          continue;
        }
        return value;
      }
    }
  }
  return null;
}

function buildResourceSearchFolders(type, preferredDensity) {
  const baseType = type === 'drawable' ? 'drawable' : 'mipmap';
  const folders = [];
  const densities = [...ICON_DENSITY_ORDER];
  if (preferredDensity && densities.includes(preferredDensity)) {
    densities.splice(densities.indexOf(preferredDensity), 1);
    densities.unshift(preferredDensity);
  }
  densities.forEach((density) => {
    folders.push(`${baseType}-${density}`);
    folders.push(`${baseType}-${density}-v4`);
  });
  folders.push(`${baseType}-anydpi-v26`);
  folders.push(`${baseType}-nodpi`);
  folders.push(baseType);
  folders.push('drawable');
  folders.push('drawable-nodpi');
  folders.push('drawable-anydpi-v26');
  return folders;
}

function findRasterResource(decodedDirs, resource, preferredDensity) {
  if (!resource) return null;
  const { type, name } = resource;
  const folders = buildResourceSearchFolders(type, preferredDensity);
  for (const dir of decodedDirs) {
    const resDir = path.join(dir, 'res');
    if (!fileExistsSync(resDir)) continue;
    for (const folder of folders) {
      const folderPath = path.join(resDir, folder);
      for (const extension of ICON_LAYER_EXTENSIONS) {
        const candidate = path.join(folderPath, `${name}${extension}`);
        if (fileExistsSync(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

function findVectorResource(decodedDirs, resource, preferredDensity) {
  if (!resource) return null;
  const { type, name } = resource;
  const folders = buildResourceSearchFolders(type, preferredDensity);
  for (const dir of decodedDirs) {
    const resDir = path.join(dir, 'res');
    if (!fileExistsSync(resDir)) continue;
    for (const folder of folders) {
      const candidate = path.join(resDir, folder, `${name}.xml`);
      if (fileExistsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

async function rasterizeVectorDrawable(xmlPath, context = {}) {
  if (!xmlPath) return null;
  const { tempDir, tempArtifacts, preferredDensity } = context;
  const baseName = path.basename(xmlPath, path.extname(xmlPath));
  const vectorOutputDir = tempDir ? path.join(tempDir, 'vector_layers') : path.join(path.dirname(xmlPath), 'vector_layers');
  try {
    await fsp.mkdir(vectorOutputDir, { recursive: true });
  } catch (error) {
    console.error('No se pudo preparar el directorio de rasterización de vectores:', error);
    return null;
  }
  if (tempArtifacts instanceof Set) {
    tempArtifacts.add(vectorOutputDir);
  }

  const density = preferredDensity && ICON_DENSITY_ORDER.includes(preferredDensity)
    ? preferredDensity
    : ICON_DENSITY_ORDER[0];

  const args = ['convert', '--output-format', 'png'];
  if (density) {
    args.push('--preferred-density', density);
  }
  args.push('-o', vectorOutputDir, xmlPath);

  try {
    await runAapt2(args);
  } catch (error) {
    console.error(`No se pudo rasterizar el drawable vectorial ${xmlPath}:`, error);
    return null;
  }

  const expectedPath = path.join(vectorOutputDir, `${baseName}.png`);
  if (fileExistsSync(expectedPath)) {
    if (tempArtifacts instanceof Set) {
      tempArtifacts.add(expectedPath);
    }
    return expectedPath;
  }

  try {
    const entries = fs.readdirSync(vectorOutputDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith('.png')) continue;
      if (!entry.name.startsWith(baseName)) continue;
      const candidate = path.join(vectorOutputDir, entry.name);
      if (tempArtifacts instanceof Set) {
        tempArtifacts.add(candidate);
      }
      return candidate;
    }
  } catch (error) {
    console.error('No se pudo explorar las salidas de rasterización:', error);
  }

  return null;
}

async function resolveLayerReference(reference, context = {}) {
  if (!reference) return null;
  const { decodedDirs = [], preferredDensity, tempDir, tempArtifacts } = context;

  if (typeof reference === 'string') {
    const directColor = parseColorValue(reference);
    if (directColor) {
      return { color: directColor };
    }
  }

  const parsed = parseResourceReference(reference);
  if (!parsed) return null;

  if (parsed.type === 'path') {
    const normalized = parsed.path.split('/').join(path.sep);
    for (const dir of decodedDirs) {
      const candidate = path.join(dir, normalized);
      if (fileExistsSync(candidate)) {
        return { file: candidate };
      }
    }
    return null;
  }

  if (parsed.type === 'color') {
    if (parsed.namespace === 'android') {
      const androidColor = resolveAndroidColor(parsed.name);
      const parsedColor = androidColor ? parseColorValue(androidColor) || androidColor : null;
      if (parsedColor) {
        return { color: parsedColor };
      }
      return null;
    }
    const colorValue = await resolveColorResource(decodedDirs, parsed.name);
    const parsedColor = colorValue ? parseColorValue(colorValue) : null;
    if (parsedColor) {
      return { color: parsedColor };
    }
    return null;
  }

  const rasterPath = findRasterResource(decodedDirs, { type: parsed.type, name: parsed.name }, preferredDensity);
  if (rasterPath) {
    return { file: rasterPath };
  }

  const vectorPath = findVectorResource(decodedDirs, { type: parsed.type, name: parsed.name }, preferredDensity);
  if (vectorPath) {
    const rasterized = await rasterizeVectorDrawable(vectorPath, { tempDir, tempArtifacts, preferredDensity });
    if (rasterized) {
      return { file: rasterized };
    }
  }

  return null;
}

async function composeAdaptiveIcon(layers, outputPath) {
  const sharp = await getSharpInstance();
  if (!sharp) throw new Error('Sharp no disponible para componer iconos.');
  const size = 512;
  let baseImage;
  if (layers.background && layers.background.file) {
    baseImage = sharp(layers.background.file).resize(size, size, { fit: 'cover' });
  } else {
    const backgroundColor = (layers.background && layers.background.color) || { r: 0, g: 0, b: 0, alpha: 0 };
    baseImage = sharp({ create: { width: size, height: size, channels: 4, background: backgroundColor } });
  }
  const composites = [];
  if (layers.foreground && layers.foreground.file) {
    const buffer = await sharp(layers.foreground.file).resize(size, size, { fit: 'contain' }).png().toBuffer();
    composites.push({ input: buffer, gravity: 'center' });
  } else if (layers.foreground && layers.foreground.color) {
    const buffer = await sharp({
      create: { width: size, height: size, channels: 4, background: layers.foreground.color }
    }).png().toBuffer();
    composites.push({ input: buffer, gravity: 'center' });
  } else {
    throw new Error('No se encontró la capa frontal del icono.');
  }
  const composedBuffer = await baseImage.composite(composites).png().toBuffer();
  const finalBuffer = await sharp(composedBuffer).trim().png().toBuffer();
  await fsp.writeFile(outputPath, finalBuffer);
  return outputPath;
}

async function extractAdaptiveIcon(pkg, iconInfo, localApks, tempDir) {
  const baseApk = localApks[0];
  const decodedDirs = [];
  const tempArtifacts = new Set();
  const preferredDensity = ICON_DENSITY_ORDER.includes(iconInfo.density)
    ? iconInfo.density
    : ICON_DENSITY_ORDER[0];
  const layerContext = {
    decodedDirs,
    tempDir,
    tempArtifacts,
    preferredDensity,
  };

  const baseOutput = path.join(tempDir, 'base_decodificado');
  const decodedBase = await decodeApkFile(baseApk.localPath, baseOutput);
  if (!decodedBase) return null;
  decodedDirs.push(decodedBase);

  let refs = { background: null, foreground: null, monochrome: null };
  const xmlRelative = iconInfo.path.split('/').join(path.sep);
  const xmlFullPath = path.join(decodedBase, xmlRelative);
  if (fileExistsSync(xmlFullPath)) {
    try {
      const xmlContent = await fsp.readFile(xmlFullPath, 'utf8');
      refs = parseAdaptiveIconXml(xmlContent);
    } catch (error) {
      console.error(`No se pudo leer el XML del icono ${xmlRelative}:`, error);
    }
  }

  if (!refs.background && !refs.foreground && !refs.monochrome) {
    const xmlTreeOutput = await dumpAdaptiveIconTree(iconInfo.path, localApks);
    if (xmlTreeOutput) {
      refs = parseAdaptiveIconXmlTreeOutput(xmlTreeOutput);
    }
  }

  if (!refs.background && !refs.foreground && !refs.monochrome) {
    console.error(`No se pudieron determinar las capas del icono adaptativo para ${pkg}.`);
    return null;
  }

  const normalizedRefs = await normalizeAdaptiveIconReferences(refs, localApks);
  const effectiveRefs = {
    background: normalizedRefs.background || refs.background,
    foreground: normalizedRefs.foreground || refs.foreground,
    monochrome: normalizedRefs.monochrome || refs.monochrome,
  };

  let background = await resolveLayerReference(effectiveRefs.background, layerContext);
  let foreground = await resolveLayerReference(effectiveRefs.foreground, layerContext);
  let monochrome = await resolveLayerReference(effectiveRefs.monochrome, layerContext);

  if ((!background || !foreground) && localApks.length > 1) {
    for (let i = 1; i < localApks.length; i += 1) {
      if (background && foreground) break;
      const split = localApks[i];
      const decodedSplit = await decodeApkFile(split.localPath, path.join(tempDir, `${split.localName}_decodificado`));
      if (!decodedSplit) continue;
      decodedDirs.push(decodedSplit);
      layerContext.decodedDirs = decodedDirs;
      if (!background) background = await resolveLayerReference(effectiveRefs.background, layerContext);
      if (!foreground) foreground = await resolveLayerReference(effectiveRefs.foreground, layerContext);
      if (!monochrome) monochrome = await resolveLayerReference(effectiveRefs.monochrome, layerContext);
    }
  }

  if (!foreground && monochrome) {
    foreground = monochrome;
  }

  if (!foreground) {
    throw new Error('No se pudo determinar la capa frontal del icono.');
  }

  if (!background) {
    background = { color: { r: 0, g: 0, b: 0, alpha: 0 } };
  }

  const outputPath = path.join(tempDir, 'icono_final.png');

  try {
    await composeAdaptiveIcon({ background, foreground }, outputPath);
    return await saveIconToCache(pkg, outputPath);
  } finally {
    for (const artifact of tempArtifacts) {
      try {
        await removePathIfExists(artifact);
      } catch {
        // ignore cleanup failures
      }
    }
  }
}

async function extractIconForPackage(pkg) {
  if (!pkg) return null;
  const tempDir = await fsp.mkdtemp(path.join(base, `${ICON_TEMP_PREFIX}${sanitizePackageForTemp(pkg)}_`));
  const localApks = [];
  try {
    const remotePaths = await getPackageApkPaths(pkg);
    if (!remotePaths.length) return null;
    for (let i = 0; i < remotePaths.length; i += 1) {
      const remotePath = remotePaths[i];
      const localName = i === 0 ? 'base.apk' : `split_${i}.apk`;
      await run(buildAdbCommand(`pull "${remotePath}" "${localName}"`), { cwd: tempDir });
      const localPath = path.join(tempDir, localName);
      if (!fileExistsSync(localPath)) continue;
      localApks.push({ remotePath, localName, localPath });
    }
    if (!localApks.length) return null;
    const baseApk = localApks[0];
    const { stdout: badgingOutput } = await runAapt2(['dump', 'badging', baseApk.localPath], { cwd: tempDir });
    const iconInfo = parseIconInfoFromBadging(badgingOutput);
    if (!iconInfo) return null;
    if (iconInfo.type === 'file') {
      const extracted = await extractFileFromApk(baseApk.localPath, iconInfo.path, tempDir);
      if (!extracted) return null;
      return saveIconToCache(pkg, extracted);
    }
    if (iconInfo.type === 'xml') {
      const normalizedInfo = {
        ...iconInfo,
        path: typeof iconInfo.path === 'string' ? iconInfo.path.trim() : iconInfo.path,
      };
      return extractAdaptiveIcon(pkg, normalizedInfo, localApks, tempDir);
    }
    return null;
  } finally {
    await removePathIfExists(tempDir);
  }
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

function run(command, options = {}) {
  const execOptions = {
    cwd: options.cwd || base,
    windowsHide: true,
    maxBuffer: typeof options.maxBuffer === 'number' ? options.maxBuffer : 20 * 1024 * 1024,
  };
  return new Promise((resolve) => {
    exec(command, execOptions, (error, stdout, stderr) => {
      resolve(error ? (stderr || error.message) : stdout);
    });
  });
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
      windowTracker.register(session.id, session.title, visible => {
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
  child.on('error', error => {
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

  const settings = getGlobalSettings();
  const bitRate = Number(settings.mirrorBitRate) || DEFAULT_GLOBAL_SETTINGS.mirrorBitRate;
  const args = ['--no-video', '--no-control'];
  if (bitRate) args.push(`--video-bit-rate=${bitRate}M`);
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
  const icons = getAppIconCache();
  const apps = packages.map(pkg => {
    const label = labels[pkg];
    const iconUrl = getCachedIconUrl(pkg);
    return {
      package: pkg,
      name: label || pkg,
      hasLabel: Boolean(label),
      icon: iconUrl,
      hasIcon: Boolean(iconUrl)
    };
  });
  const missing = packages.filter(pkg => !labels[pkg]);
  if (missing.length) {
    const pendingPackages = [...missing];
    setTimeout(() => queueAppLabels(pendingPackages), 0);
  }
  const missingIcons = packages.filter(pkg => !icons[pkg]);
  if (missingIcons.length) {
    const pendingIcons = [...missingIcons];
    setTimeout(() => queueAppIcons(pendingIcons), 0);
  }
  return apps;
});

ipcMain.handle('launch-app', async (event, pkg, config) => {
  config = config && typeof config === 'object' ? config : {};
  const prefs = readPrefs();
  const globalSettings = extractGlobalSettings(prefs);
  cachedGlobalSettings = globalSettings;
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

  const args = ['--no-audio'];
  if (globalSettings.preventDeviceSleep !== false) {
    args.push('--stay-awake');
  }
  if (globalSettings.closeOnVdClose !== false) {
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
