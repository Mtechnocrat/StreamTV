import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AlertManager, getDiskUsage } from './alerts.js';
import {
  MAX_USERS,
  DEFAULT_PORT,
  cleanupStaleTempDirs,
  cleanupTempDirs,
  createTempDirs,
  getDefaultWatchedFolders,
  getLanUrls,
  getMountedDrives,
  resolveFfmpegPath,
} from './config.js';
import { MediaLibrary, VIDEO_MIME_TYPES, isPathInside } from './library.js';
import { ProfileStore } from './profiles.js';
import { HlsManager, srtToVtt, streamVideoFile } from './streamer.js';
import { TunnelManager } from './tunnel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const HLS_JS_PATH = path.join(PROJECT_ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Send JSON response with proper headers.
 */
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Read and parse a small JSON request body (capped at 1 MB).
 */
async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Sanitize an uploaded filename to prevent directory traversal.
 */
function sanitizeFilename(rawName) {
  const base = path.basename(String(rawName || 'video.mp4')).replace(/[^\w.\- ()[\]]+/g, '_');
  return base || `temp-${Date.now()}.mp4`;
}

/**
 * Create the StreamTV HTTP server and backing runtime state.
 * @param {{
 *   port?: number,
 *   watchedFolders?: string[],
 *   browseRoot?: string,
 *   tempBaseDir?: string,
 *   ffmpegAvailable?: boolean,
 *   initialProfiles?: Array<{id?: string, name: string, color?: string, pin?: string|null}>,
 * }} [options]
 */
function loadSavedState(stateFile) {
  if (!stateFile || !fs.existsSync(stateFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return null;
  }
}

function saveState(stateFile, library, profiles, alertManager) {
  if (!stateFile) return;
  try {
    const payload = {
      watchedFolders: Array.from(library.watchedFolders),
      pinnedFiles: Array.from(library.pinnedFiles),
      profiles: profiles.profiles,
      alerts: alertManager ? alertManager.getRawConfig() : undefined,
    };
    fs.writeFileSync(stateFile, JSON.stringify(payload, null, 2));
  } catch {
    // Best-effort metadata persistence
  }
}

function tokensMatch(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createStreamServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  if (!options.tempBaseDir) {
    cleanupStaleTempDirs();
    cleanupStaleTempDirs(os.tmpdir());
  }
  const tempDirs = createTempDirs(options.tempBaseDir);
  const ffmpegBinary = options.ffmpegAvailable === false
    ? null
    : (options.ffmpegPath ?? resolveFfmpegPath());
  const ffmpegAvailable = Boolean(ffmpegBinary);
  const stateFile = options.browseRoot
    ? null
    : (options.stateFile ?? path.join(PROJECT_ROOT, '.streamtv-state.json'));
  const saved = loadSavedState(stateFile);
  const defaultFolders = options.watchedFolders ?? getDefaultWatchedFolders();
  const mountedDrives = options.browseRoot ? [] : getMountedDrives();

  const library = new MediaLibrary({
    watchedFolders: [],
    tempUploadsDir: tempDirs.uploads,
    browseRoot: options.browseRoot,
    allowedBrowseRoots: options.allowedBrowseRoots ?? mountedDrives.map((d) => d.path),
  });

  const missingSources = [];
  const foldersToWatch = saved?.watchedFolders?.length ? saved.watchedFolders : defaultFolders;
  for (const folder of foldersToWatch) {
    try {
      library.addWatchedFolder(folder);
    } catch {
      missingSources.push(folder);
    }
  }
  for (const file of saved?.pinnedFiles || []) {
    try {
      library.pinFile(file);
    } catch {
      missingSources.push(file);
    }
  }
  library.scan();

  const profiles = new ProfileStore(options.initialProfiles ?? saved?.profiles);
  const stopToken = crypto.randomBytes(24).toString('hex');

  /** @type {Map<string, { videoTitle: string, profileName: string, remoteAddress: string, startedAt: number }>} */
  const activeStreams = new Map();
  let streamSeq = 0;

  // Declare tunnelManager ref before alertManager closure
  let tunnelManager;
  const alertManager = new AlertManager({
    config: options.alertConfig ?? saved?.alerts,
    cooldownMs: options.alertCooldownMs,
    transport: options.mailTransport,
    onConfigChange: () => saveState(stateFile, library, profiles, alertManager),
    getStopUrl: () => {
      const addressInfo = server.address();
      const activePort = typeof addressInfo === 'object' && addressInfo ? addressInfo.port : port;
      const base = tunnelManager?.url || getLanUrls(activePort)[0] || `http://localhost:${activePort}`;
      return `${base}/api/emergency-stop?token=${stopToken}`;
    },
  });

  const hlsManager = new HlsManager(tempDirs.hls, ffmpegBinary, {
    onError: (videoId, filePath, msg) => {
      alertManager.trigger(
        'FFMPEG_FAILED',
        `MKV remux failed for ${path.basename(filePath)}`,
        `Video ID: ${videoId}\nFile: ${filePath}\nError: ${msg}`
      );
    },
  });

  tunnelManager = new TunnelManager(options.tunnelEnabled === false ? null : undefined, {
    onDisconnect: (reason) => {
      alertManager.trigger(
        'TUNNEL_DISCONNECTED',
        'HTTPS TV Tunnel disconnected unexpectedly',
        `${reason}\nOpen the Laptop Dashboard to restart the HTTPS link or pull the plug.`
      );
    },
  });

  if (missingSources.length > 0) {
    alertManager.trigger(
      'DRIVE_MISSING',
      'Saved Windows drive or media folder is unavailable',
      `Could not mount or read:\n${missingSources.join('\n')}\nClick the Windows drive once in Ubuntu Files or use Browse Drive.`
    );
  }

  const healthMonitorTimer = setInterval(() => {
    alertManager.checkTmpSpace(tempDirs.hls, 80);
    if (activeStreams.size >= MAX_USERS) {
      alertManager.trigger(
        'HIGH_CONCURRENT_STREAMS',
        `${activeStreams.size} concurrent streams active`,
        `StreamTV has ${activeStreams.size} active streams running simultaneously (max recommended: ${MAX_USERS}).`
      );
    }
  }, options.healthMonitorMs ?? 30000);
  healthMonitorTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method || 'GET';

    const remoteIp = req.socket?.remoteAddress || '';
    if (options.logRequests !== false && !remoteIp.includes('127.0.0.1') && !remoteIp.includes('::1')) {
      if (pathname === '/' || pathname.startsWith('/api/stream') || pathname.startsWith('/api/hls')) {
        console.log(`[TV/Client] ${method} ${pathname} from ${remoteIp}`);
      }
    }

    try {
      // 1. Server status & LAN discovery
      if (method === 'GET' && pathname === '/api/info') {
        const addressInfo = server.address();
        const activePort = typeof addressInfo === 'object' && addressInfo ? addressInfo.port : port;
        const tempCount = library.listVideos().filter((v) => v.sourceType === 'temp').length;
        const currentDrives = options.browseRoot ? [] : getMountedDrives();
        library.setExtraBrowseRoots(currentDrives.map((d) => d.path));
        return sendJson(res, 200, {
          port: activePort,
          lanUrls: getLanUrls(activePort),
          ffmpegAvailable,
          maxUsers: MAX_USERS,
          profileCount: profiles.list().length,
          activeStreams: Array.from(activeStreams.values()),
          tempCount,
          tmpUsage: getDiskUsage(tempDirs.hls),
          mountedDrives: currentDrives,
          tunnelAvailable: tunnelManager.available,
          tunnelUrl: tunnelManager.url,
          alertCount: alertManager.history.length,
        });
      }

      // Alerts & Emergency "Pull the Plug" Kill Switch
      if (method === 'GET' && pathname === '/api/alerts') {
        return sendJson(res, 200, {
          config: alertManager.getPublicConfig(),
          alerts: alertManager.history,
        });
      }

      if (method === 'POST' && pathname === '/api/alerts/config') {
        const body = await readJsonBody(req);
        const updated = alertManager.updateConfig(body);
        return sendJson(res, 200, { config: updated });
      }

      if (method === 'POST' && pathname === '/api/alerts/test') {
        const entry = await alertManager.trigger(
          'TEST_ALERT',
          'Test alert from StreamTV',
          'Email alerts and the remote Pull-the-Plug link are configured and working.',
          { force: true }
        );
        return sendJson(res, 200, { entry, alerts: alertManager.history });
      }

      if ((method === 'GET' || method === 'POST') && pathname === '/api/emergency-stop') {
        const queryToken = url.searchParams.get('token');
        const body = method === 'POST' ? await readJsonBody(req) : {};
        const isLocal = remoteIp.includes('127.0.0.1') || remoteIp.includes('::1');
        const tokenValid = tokensMatch(queryToken || body.token, stopToken);

        if (!tokenValid && !(method === 'POST' && isLocal)) {
          return sendJson(res, 403, { error: 'Valid emergency stop token or localhost origin required' });
        }

        if (method === 'GET') {
          const html = '<!DOCTYPE html><html><body style="background:#0b0e14;color:#fff;font-family:sans-serif;padding:2rem;"><h2>StreamTV Stopped</h2><p>All streams, tunnels, and temp caches have been shut down.</p></body></html>';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } else {
          sendJson(res, 200, { ok: true, message: 'StreamTV shutting down immediately' });
        }

        setImmediate(async () => {
          await shutdown();
          if (options.exitOnEmergencyStop) {
            process.exit(0);
          }
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/tunnel/start') {
        const addressInfo = server.address();
        const activePort = typeof addressInfo === 'object' && addressInfo ? addressInfo.port : port;
        const tunnelUrl = await tunnelManager.start(activePort);
        return sendJson(res, 200, { tunnelUrl });
      }

      if (method === 'POST' && pathname === '/api/tunnel/stop') {
        tunnelManager.stop();
        return sendJson(res, 200, { tunnelUrl: null });
      }

      // 2. Profiles (up to 4 users, zero-login by default with optional PIN)
      if (method === 'GET' && pathname === '/api/profiles') {
        return sendJson(res, 200, {
          maxUsers: MAX_USERS,
          profiles: profiles.list(),
        });
      }

      if (method === 'POST' && pathname === '/api/profiles') {
        const body = await readJsonBody(req);
        const created = profiles.createProfile(body);
        saveState(stateFile, library, profiles, alertManager);
        return sendJson(res, 201, { profile: created, profiles: profiles.list() });
      }

      const profileMatch = /^\/api\/profiles\/([^/]+)$/.exec(pathname);
      if (profileMatch) {
        const id = profileMatch[1];
        if (method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = profiles.updateProfile(id, body);
          saveState(stateFile, library, profiles, alertManager);
          return sendJson(res, 200, { profile: updated, profiles: profiles.list() });
        }
        if (method === 'DELETE') {
          profiles.deleteProfile(id);
          saveState(stateFile, library, profiles, alertManager);
          return sendJson(res, 200, { profiles: profiles.list() });
        }
      }

      const verifyMatch = /^\/api\/profiles\/([^/]+)\/verify$/.exec(pathname);
      if (method === 'POST' && verifyMatch) {
        const body = await readJsonBody(req);
        const ok = profiles.verifyPin(verifyMatch[1], body.pin);
        return sendJson(res, ok ? 200 : 403, { ok });
      }

      // 3. Library & Zero-Copy Folder/File Management
      if (method === 'GET' && pathname === '/api/library') {
        const profileId = url.searchParams.get('profileId') || profiles.list()[0]?.id;
        const videos = library.scan();
        return sendJson(res, 200, {
          videos,
          watchedFolders: Array.from(library.watchedFolders),
          pinnedFiles: Array.from(library.pinnedFiles),
          progress: profileId ? profiles.getProgressMap(profileId) : {},
        });
      }

      if (method === 'POST' && pathname === '/api/library/rescan') {
        const videos = library.scan();
        return sendJson(res, 200, { videos });
      }

      if (method === 'POST' && pathname === '/api/library/folders') {
        const body = await readJsonBody(req);
        if (body.action === 'remove') {
          library.removeWatchedFolder(body.path);
        } else {
          library.addWatchedFolder(body.path);
        }
        saveState(stateFile, library, profiles, alertManager);
        const videos = library.scan();
        return sendJson(res, 200, {
          watchedFolders: Array.from(library.watchedFolders),
          videos,
        });
      }

      if (method === 'POST' && pathname === '/api/library/pin') {
        const body = await readJsonBody(req);
        if (body.action === 'unpin') {
          library.unpinFile(body.path);
        } else {
          library.pinFile(body.path);
        }
        saveState(stateFile, library, profiles, alertManager);
        const videos = library.scan();
        return sendJson(res, 200, {
          pinnedFiles: Array.from(library.pinnedFiles),
          videos,
        });
      }

      if (method === 'POST' && pathname === '/api/library/browse') {
        const body = await readJsonBody(req);
        const listing = library.browseDirectory(body.path);
        return sendJson(res, 200, listing);
      }

      // Optional ephemeral drop-in stream file (writes directly to OS tmpdir, auto-wiped)
      if (method === 'POST' && pathname === '/api/library/temp-upload') {
        const rawName = url.searchParams.get('filename') || req.headers['x-file-name'];
        const safeName = sanitizeFilename(rawName);
        const ext = path.extname(safeName).toLowerCase();
        if (!VIDEO_MIME_TYPES[ext]) {
          return sendJson(res, 400, { error: `Unsupported video file type: ${ext || '(none)'}` });
        }

        const destPath = path.join(tempDirs.uploads, safeName);
        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(destPath);
          req.pipe(out);
          out.on('finish', resolve);
          out.on('error', reject);
          req.on('error', reject);
        });

        const videos = library.scan();
        return sendJson(res, 201, { ok: true, fileName: safeName, videos });
      }

      if (method === 'DELETE' && pathname === '/api/library/temp') {
        fs.rmSync(tempDirs.uploads, { recursive: true, force: true });
        fs.mkdirSync(tempDirs.uploads, { recursive: true });
        const videos = library.scan();
        return sendJson(res, 200, { ok: true, videos });
      }

      // 4. Resume Progress
      if (method === 'POST' && pathname === '/api/progress') {
        const body = await readJsonBody(req);
        profiles.setProgress(body.profileId, body.videoId, body.position, body.duration);
        return sendJson(res, 200, { ok: true });
      }

      // 5. Direct Byte-Range Video Streaming (Zero-copy, HTTP 206)
      const streamMatch = /^\/api\/stream\/([a-f0-9]+)$/.exec(pathname);
      if ((method === 'GET' || method === 'HEAD') && streamMatch) {
        const video = library.getVideoById(streamMatch[1]);
        if (!video) {
          return sendJson(res, 404, { error: 'Video not found' });
        }
        const streamKey = `s-${++streamSeq}`;
        const profileName = url.searchParams.get('profile') || 'TV Viewer';
        return streamVideoFile(req, res, video, {
          onStart: () => {
            activeStreams.set(streamKey, {
              videoTitle: video.title,
              profileName,
              remoteAddress: req.socket?.remoteAddress || 'local',
              startedAt: Date.now(),
            });
          },
          onEnd: () => {
            activeStreams.delete(streamKey);
          },
        });
      }

      // 6. On-the-fly Subtitles (.vtt or .srt -> .vtt)
      const subMatch = /^\/api\/subtitle\/([a-f0-9]+)\/(\d+)$/.exec(pathname);
      if (method === 'GET' && subMatch) {
        const video = library.getVideoById(subMatch[1]);
        const sub = video?.subtitles?.[Number(subMatch[2])];
        if (!sub) {
          return sendJson(res, 404, { error: 'Subtitle not found' });
        }
        const raw = fs.readFileSync(sub.realPath, 'utf8');
        const vtt = sub.ext === '.srt' ? srtToVtt(raw) : raw;
        res.writeHead(200, {
          'Content-Type': 'text/vtt; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(vtt);
        return;
      }

      // 6b. Video codec probe + embedded subtitle discovery & extraction
      const detailsMatch = /^\/api\/video\/([a-f0-9]+)\/details$/.exec(pathname);
      if (method === 'GET' && detailsMatch) {
        const video = library.getVideoById(detailsMatch[1]);
        if (!video) {
          return sendJson(res, 404, { error: 'Video not found' });
        }
        const probe = await hlsManager.probe(video.id, video.realPath);
        return sendJson(res, 200, probe);
      }

      const embSubMatch = /^\/api\/embedded-subtitle\/([a-f0-9]+)\/(\d+)$/.exec(pathname);
      if (method === 'GET' && embSubMatch) {
        const video = library.getVideoById(embSubMatch[1]);
        if (!video) {
          return sendJson(res, 404, { error: 'Video not found' });
        }
        const vtt = await hlsManager.extractSubtitle(video.id, video.realPath, Number(embSubMatch[2]));
        res.writeHead(200, {
          'Content-Type': 'text/vtt; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(vtt);
        return;
      }

      // 7. Optional FFmpeg HLS Remuxing / Auto HEVC->H.264 Transcoding
      const hlsMatch = /^\/api\/hls\/([a-f0-9]+)\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && hlsMatch) {
        const [, videoId, file] = hlsMatch;
        const video = library.getVideoById(videoId);
        if (!video) {
          return sendJson(res, 404, { error: 'Video not found' });
        }
        if (!/^(index\.m3u8|seg_\d+\.ts)$/.test(file)) {
          return sendJson(res, 400, { error: 'Invalid HLS segment request' });
        }

        const isPlaylist = file === 'index.m3u8';
        const forceTranscode = url.searchParams.get('transcode') === '1';
        const jobDir = await hlsManager.ensureJob(videoId, video.realPath, {
          forceTranscode,
          allowModeSwitch: isPlaylist && url.searchParams.has('transcode'),
        });
        hlsManager.touch(videoId);
        const target = path.join(jobDir, file);
        if (!fs.existsSync(target)) {
          return sendJson(res, 404, { error: 'HLS segment not ready yet' });
        }

        const contentType = file.endsWith('.m3u8')
          ? 'application/vnd.apple.mpegurl'
          : 'video/mp2t';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': fs.statSync(target).size,
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(target).pipe(res);
        return;
      }

      // 8. Local hls.js bundle (offline LAN safe)
      if (method === 'GET' && pathname === '/vendor/hls.min.js') {
        if (!fs.existsSync(HLS_JS_PATH)) {
          res.writeHead(404);
          res.end('// hls.js not installed');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        fs.createReadStream(HLS_JS_PATH).pipe(res);
        return;
      }

      // 9. Static Frontend Assets
      if (method === 'GET' || method === 'HEAD') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const candidate = path.resolve(PUBLIC_DIR, relPath);
        if (!isPathInside(PUBLIC_DIR, candidate) || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
          // SPA fallback to index.html for unknown UI routes
          const indexFile = path.join(PUBLIC_DIR, 'index.html');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          fs.createReadStream(indexFile).pipe(res);
          return;
        }
        const ext = path.extname(candidate).toLowerCase();
        res.writeHead(200, {
          'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
          'Content-Length': fs.statSync(candidate).size,
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(candidate).pipe(res);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err.message?.includes('not found') ? 404 : 400;
      if (!res.headersSent) {
        sendJson(res, status, { error: err.message || 'Server error' });
      }
    }
  });

  /**
   * Shut down server, kill active HLS processes, and wipe ephemeral temp directories.
   */
  async function shutdown() {
    clearInterval(healthMonitorTimer);
    tunnelManager.stop();
    hlsManager.stopAll();
    cleanupTempDirs(tempDirs.root);
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    library,
    profiles,
    hlsManager,
    tunnelManager,
    alertManager,
    stopToken,
    tempDirs,
    shutdown,
  };
}

// Run directly when executed as main entry point
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = DEFAULT_PORT;
  const instance = createStreamServer({ port, exitOnEmergencyStop: true });

  instance.server.listen(port, '0.0.0.0', () => {
    const lanUrls = getLanUrls(port);
    console.log('\nStreamTV is running (Zero-Upload Direct Streaming)\n');
    console.log(`  Laptop Dashboard: http://localhost:${port}/#dashboard`);
    for (const u of lanUrls) {
      console.log(`  TV Browser URL:   ${u}`);
    }
    console.log(`\n  Watched folders:  ${Array.from(instance.library.watchedFolders).join(', ') || '(none yet — add from Dashboard)'}`);
    console.log(`  FFmpeg HLS remux: ${instance.hlsManager.ffmpegAvailable ? 'Available' : 'Not installed (Direct Play MP4/WebM active)'}\n`);
  });

  const handleSignal = async () => {
    await instance.shutdown();
    process.exit(0);
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  process.on('uncaughtException', async (err) => {
    await instance.alertManager.trigger('UNCAUGHT_SERVER_ERROR', 'Uncaught server exception', err?.stack || String(err), { force: true });
    await instance.shutdown();
    process.exit(1);
  });

  process.on('unhandledRejection', async (reason) => {
    await instance.alertManager.trigger('UNCAUGHT_SERVER_ERROR', 'Unhandled promise rejection', String(reason), { force: true });
  });
}
