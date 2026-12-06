import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

export const MAX_USERS = 4;
export const DEFAULT_PORT = Number(process.env.PORT) || 3000;

const require = createRequire(import.meta.url);

/**
 * Resolve a usable ffmpeg binary path (system PATH first, then ffmpeg-static).
 * @returns {string|null}
 */
export function resolveFfmpegPath() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch {
    // Fallback to bundled ffmpeg-static if installed
  }

  try {
    const staticPath = require('ffmpeg-static');
    if (staticPath && fs.existsSync(staticPath)) {
      execFileSync(staticPath, ['-version'], { stdio: 'ignore' });
      return staticPath;
    }
  } catch {
    // No ffmpeg binary available
  }

  return null;
}

/**
 * Return local IPv4 LAN URLs where the TV and nearby devices can reach this server.
 * @param {number} port
 * @returns {string[]}
 */
export function getLanUrls(port) {
  const interfaces = os.networkInterfaces();
  const urls = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const addr of entries) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }

  return urls;
}

/**
 * Return existing default media folders on the user's laptop.
 * @param {string} homeDir
 * @returns {string[]}
 */
export function getDefaultWatchedFolders(homeDir = os.homedir()) {
  const candidates = [
    path.join(homeDir, 'Downloads'),
    path.join(homeDir, 'Videos'),
    path.join(homeDir, 'Movies'),
  ];
  return candidates.filter((dir) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * Choose a disk-backed temporary cache directory so 5-10 GB MKV remuxes do not
 * exhaust Linux RAM-backed /tmp (tmpfs).
 * @param {string} [platform]
 * @returns {string}
 */
export function getDefaultCacheBaseDir(platform = process.platform) {
  if (process.env.STREAMTV_TMPDIR) {
    return path.resolve(process.env.STREAMTV_TMPDIR);
  }
  if (platform === 'linux') {
    try {
      fs.accessSync('/var/tmp', fs.constants.W_OK);
      if (fs.statSync('/var/tmp').isDirectory()) {
        return '/var/tmp';
      }
    } catch {
      // Fall back to os.tmpdir()
    }
  }
  return os.tmpdir();
}

/**
 * Discover mounted external / secondary drives across Linux, macOS, and Windows.
 * @param {string} [platform]
 * @returns {Array<{ name: string, path: string }>}
 */
export function getMountedDrives(platform = process.platform) {
  if (platform === 'win32') {
    const drives = [];
    for (let code = 67; code <= 90; code++) {
      const letter = String.fromCharCode(code);
      const drivePath = `${letter}:\\`;
      try {
        if (fs.statSync(drivePath).isDirectory()) {
          drives.push({ name: `Drive ${letter}:`, path: drivePath });
        }
      } catch {
        // Drive letter not mounted
      }
    }
    return drives;
  }

  const user = os.userInfo().username;
  const searchRoots = platform === 'darwin'
    ? ['/Volumes']
    : [
        path.join('/run/media', user),
        path.join('/media', user),
        '/media',
        '/mnt',
      ];

  const seen = new Set();
  const drives = [];

  for (const root of searchRoots) {
    let entries;
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (platform !== 'darwin' && root === '/media' && entry.name === user) continue;
      if (platform === 'darwin' && entry.name === 'Macintosh HD') continue;

      const fullPath = path.join(root, entry.name);
      try {
        const real = fs.realpathSync(fullPath);
        if (seen.has(real)) continue;
        const contents = fs.readdirSync(real);
        if (contents.length === 0) continue;
        seen.add(real);
        drives.push({ name: entry.name, path: real });
      } catch {
        // Ignore unreadable mountpoints
      }
    }
  }

  return drives;
}

/**
 * Create isolated ephemeral temp directories for optional drop files and HLS chunks.
 * @param {string} [baseTempDir]
 * @returns {{ root: string, uploads: string, hls: string }}
 */
export function createTempDirs(baseTempDir = path.join(getDefaultCacheBaseDir(), `streamtv-${process.pid}`)) {
  const uploads = path.join(baseTempDir, 'uploads');
  const hls = path.join(baseTempDir, 'hls');
  fs.mkdirSync(uploads, { recursive: true });
  fs.mkdirSync(hls, { recursive: true });
  return { root: baseTempDir, uploads, hls };
}

/**
 * Remove the ephemeral temp directory tree cleanly.
 * @param {string} tempRoot
 */
export function cleanupTempDirs(tempRoot) {
  if (!tempRoot) return;
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup on shutdown
  }
}

/**
 * Remove orphaned `streamtv-<pid>` directories in tmpdir left behind by killed/crashed runs.
 * @param {string} [baseDir]
 * @returns {number} Number of stale directories cleaned up
 */
export function cleanupStaleTempDirs(baseDir = getDefaultCacheBaseDir()) {
  let cleaned = 0;
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = /^streamtv-(\d+)$/.exec(entry.name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!pid || pid === process.pid) continue;

    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch (err) {
      alive = err && err.code === 'EPERM';
    }

    if (!alive) {
      try {
        fs.rmSync(path.join(baseDir, entry.name), { recursive: true, force: true });
        cleaned++;
      } catch {
        // Ignore permission or busy errors
      }
    }
  }

  return cleaned;
}
