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
 * Discover mounted external / Windows NTFS partitions under standard Linux mount roots.
 * @returns {Array<{ name: string, path: string }>}
 */
export function getMountedDrives() {
  const user = os.userInfo().username;
  const searchRoots = [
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
      // Skip the per-user container folder when scanning /media
      if (root === '/media' && entry.name === user) continue;

      const fullPath = path.join(root, entry.name);
      try {
        const real = fs.realpathSync(fullPath);
        if (seen.has(real)) continue;
        // Skip empty unmounted mountpoints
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
export function createTempDirs(baseTempDir = path.join(os.tmpdir(), `streamtv-${process.pid}`)) {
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
export function cleanupStaleTempDirs(baseDir = os.tmpdir()) {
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
