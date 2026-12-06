import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const STREAM_HIGH_WATER_MARK = 1024 * 1024; // 1 MB chunks for high-throughput LAN streaming

/**
 * Convert SubRip (.srt) subtitle text into WebVTT (.vtt) format on the fly.
 * @param {string} srtText
 * @returns {string}
 */
export function srtToVtt(srtText) {
  const normalized = srtText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const lines = normalized.split('\n');
  const out = ['WEBVTT', ''];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Skip numeric cue indices that precede timestamp lines
    if (/^\d+$/.test(trimmed) && lines[i + 1] && lines[i + 1].includes('-->')) {
      continue;
    }

    // Convert SRT timestamp commas (00:01:02,345) to VTT dots (00:01:02.345)
    if (line.includes('-->')) {
      out.push(line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2'));
    } else {
      out.push(line);
    }
  }

  return out.join('\n');
}

/**
 * Parse an HTTP Range header (`bytes=start-end`) against a total file size.
 * Returns null if no Range header is present, or `{ error: true }` if unsatisfiable.
 * @param {string|undefined} rangeHeader
 * @param {number} fileSize
 * @returns {{ start: number, end: number } | { error: true } | null}
 */
export function parseByteRange(rangeHeader, fileSize) {
  if (!rangeHeader) return null;
  if (fileSize <= 0) return { error: true };

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { error: true };

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return { error: true };

  let start;
  let end;

  if (rawStart === '') {
    // Suffix range: bytes=-500 means last 500 bytes
    const suffixLength = Number(rawEnd);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return { error: true };
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? fileSize - 1 : Math.min(Number(rawEnd), fileSize - 1);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= fileSize) {
    return { error: true };
  }

  return { start, end };
}

/**
 * Stream a video file with HTTP 206 Partial Content support and large read buffers.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ realPath: string, mimeType: string, size: number }} video
 * @param {{ onStart?: () => void, onEnd?: () => void }} [hooks]
 */
export function streamVideoFile(req, res, video, hooks = {}) {
  let stat;
  try {
    stat = fs.statSync(video.realPath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Video file not found on disk' }));
    return;
  }

  const fileSize = stat.size;
  const parsed = parseByteRange(req.headers.range, fileSize);

  if (parsed && parsed.error) {
    res.writeHead(416, {
      'Content-Range': `bytes */${fileSize}`,
      'Accept-Ranges': 'bytes',
    });
    res.end();
    return;
  }

  // Minimize TCP packet delay for instant seeking on TV browsers
  req.socket?.setNoDelay?.(true);

  if (!parsed) {
    res.writeHead(200, {
      'Content-Type': video.mimeType,
      'Content-Length': fileSize,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(video.realPath, { highWaterMark: STREAM_HIGH_WATER_MARK });
    attachStreamLifecycle(req, res, stream, hooks);
    stream.pipe(res);
    return;
  }

  const { start, end } = parsed;
  const chunkSize = end - start + 1;

  res.writeHead(206, {
    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
    'Accept-Ranges': 'bytes',
    'Content-Length': chunkSize,
    'Content-Type': video.mimeType,
    'Cache-Control': 'no-store',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(video.realPath, {
    start,
    end,
    highWaterMark: STREAM_HIGH_WATER_MARK,
  });
  attachStreamLifecycle(req, res, stream, hooks);
  stream.pipe(res);
}

/**
 * Cleanly close file streams when a client seeks or disconnects.
 */
function attachStreamLifecycle(req, res, stream, hooks) {
  let finished = false;
  hooks.onStart?.();

  const cleanup = () => {
    if (finished) return;
    finished = true;
    stream.destroy();
    hooks.onEnd?.();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
  stream.on('end', cleanup);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
    cleanup();
  });
}

/**
 * Optional ephemeral HLS remuxer (requires ffmpeg installed on the host).
 * Segments are written only to os.tmpdir() and cleaned up on stop/exit.
 */
export class HlsManager {
  /**
   * @param {string} hlsRootDir
   * @param {string|null|boolean} ffmpegBinary
   * @param {{ maxCachedJobs?: number, idleTtlMs?: number, activeWindowMs?: number, sweepIntervalMs?: number }} [options]
   */
  constructor(hlsRootDir, ffmpegBinary, options = {}) {
    this.hlsRootDir = hlsRootDir;
    this.ffmpegPath = typeof ffmpegBinary === 'string' ? ffmpegBinary : (ffmpegBinary ? 'ffmpeg' : null);
    this.ffmpegAvailable = Boolean(this.ffmpegPath);
    this.maxCachedJobs = options.maxCachedJobs ?? 2;
    this.idleTtlMs = options.idleTtlMs ?? 5 * 60 * 1000;
    this.activeWindowMs = options.activeWindowMs ?? 15 * 1000;
    this.onError = options.onError || (() => {});
    /** @type {Map<string, { dir: string, proc: import('node:child_process').ChildProcess | null, readyPromise: Promise<string>, lastAccess: number }>} */
    this.jobs = new Map();

    const sweepMs = options.sweepIntervalMs ?? 60 * 1000;
    this.sweepTimer = setInterval(() => this.sweepIdleJobs(), sweepMs);
    this.sweepTimer.unref?.();
  }

  /**
   * Refresh access timestamp when a client fetches a playlist or segment.
   * @param {string} videoId
   */
  touch(videoId) {
    const entry = this.jobs.get(videoId);
    if (entry) {
      entry.lastAccess = Date.now();
    }
  }

  /**
   * Evict any idle HLS jobs that haven't been accessed within `idleTtlMs`.
   * @param {number} [now]
   * @returns {number}
   */
  sweepIdleJobs(now = Date.now()) {
    let removed = 0;
    for (const [videoId, entry] of Array.from(this.jobs.entries())) {
      if (now - entry.lastAccess > this.idleTtlMs) {
        this.stopJob(videoId);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Free old episode caches when starting a new episode so tmpfs RAM stays bounded.
   * @param {string} incomingVideoId
   * @param {number} [now]
   */
  evictForNewJob(incomingVideoId, now = Date.now()) {
    for (const [videoId, entry] of Array.from(this.jobs.entries())) {
      if (videoId === incomingVideoId) continue;
      if (now - entry.lastAccess > this.activeWindowMs) {
        this.stopJob(videoId);
      }
    }

    while (this.jobs.size >= this.maxCachedJobs) {
      let oldestId = null;
      let oldestAccess = Infinity;
      for (const [videoId, entry] of this.jobs.entries()) {
        if (videoId !== incomingVideoId && entry.lastAccess < oldestAccess) {
          oldestAccess = entry.lastAccess;
          oldestId = videoId;
        }
      }
      if (!oldestId) break;
      this.stopJob(oldestId);
    }
  }

  /**
   * Start or reuse an HLS remux job for a video ID and wait until index.m3u8 exists.
   * @param {string} videoId
   * @param {string} filePath
   * @returns {Promise<string>} Directory containing index.m3u8 and .ts segments
   */
  async ensureJob(videoId, filePath) {
    if (!this.ffmpegPath) {
      throw new Error('FFmpeg is not installed on this laptop');
    }

    const existing = this.jobs.get(videoId);
    if (existing) {
      existing.lastAccess = Date.now();
      return existing.readyPromise;
    }

    this.evictForNewJob(videoId);

    const jobDir = path.join(this.hlsRootDir, videoId);
    fs.mkdirSync(jobDir, { recursive: true });
    const playlistPath = path.join(jobDir, 'index.m3u8');

    const proc = spawn(
      this.ffmpegPath,
      [
        '-y',
        '-i', filePath,
        '-map', '0:v:0',
        '-map', '0:a:0?',
        '-sn',
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-ac', '2',
        '-b:a', '192k',
        '-f', 'hls',
        '-hls_playlist_type', 'event',
        '-hls_time', '4',
        '-hls_list_size', '0',
        '-hls_segment_filename', path.join(jobDir, 'seg_%05d.ts'),
        playlistPath,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    let stderrLog = '';
    proc.stderr.on('data', (chunk) => {
      stderrLog = (stderrLog + chunk.toString()).slice(-1500);
    });

    const readyPromise = new Promise((resolve, reject) => {
      const started = Date.now();
      const poll = setInterval(() => {
        if (fs.existsSync(playlistPath) && fs.statSync(playlistPath).size > 0) {
          clearInterval(poll);
          resolve(jobDir);
        } else if (proc.exitCode !== null) {
          clearInterval(poll);
          reject(new Error(`FFmpeg failed to remux stream: ${stderrLog.trim()}`));
        } else if (Date.now() - started > 15000) {
          clearInterval(poll);
          reject(new Error('Timed out waiting for HLS playlist'));
        }
      }, 200);
    });

    const entry = { dir: jobDir, proc, readyPromise, lastAccess: Date.now() };
    this.jobs.set(videoId, entry);

    proc.on('exit', (code, signal) => {
      entry.proc = null;
      if (code && code !== 0 && !signal) {
        this.onError(videoId, filePath, `FFmpeg exited with code ${code}: ${stderrLog.trim()}`);
      }
    });

    try {
      return await readyPromise;
    } catch (err) {
      this.onError(videoId, filePath, err.message);
      this.stopJob(videoId);
      throw err;
    }
  }

  /**
   * @param {string} videoId
   */
  stopJob(videoId) {
    const entry = this.jobs.get(videoId);
    if (!entry) return;
    try {
      entry.proc?.kill('SIGTERM');
    } catch {
      // ignore
    }
    this.jobs.delete(videoId);
    try {
      fs.rmSync(entry.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  stopAll() {
    clearInterval(this.sweepTimer);
    for (const videoId of Array.from(this.jobs.keys())) {
      this.stopJob(videoId);
    }
  }
}
