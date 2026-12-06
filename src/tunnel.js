import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_CLOUDFLARED = path.resolve(
  __dirname,
  '..',
  'bin',
  process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
);

/**
 * Resolve cloudflared binary path (bundled bin/cloudflared or system PATH).
 * @returns {string|null}
 */
export function resolveCloudflaredPath() {
  if (fs.existsSync(LOCAL_CLOUDFLARED)) {
    return LOCAL_CLOUDFLARED;
  }
  try {
    execFileSync('cloudflared', ['--version'], { stdio: 'ignore' });
    return 'cloudflared';
  } catch {
    return null;
  }
}

/**
 * Manage an optional Cloudflare Quick Tunnel (instant HTTPS URL with no account needed)
 * as a fallback when a router isolates Wi-Fi devices or a TV browser forces HTTPS.
 */
export class TunnelManager {
  /**
   * @param {string|null} [binaryPath]
   */
  constructor(binaryPath = resolveCloudflaredPath(), options = {}) {
    this.binaryPath = binaryPath;
    this.onDisconnect = options.onDisconnect || (() => {});
    this.proc = null;
    this.url = null;
    this.startingPromise = null;
    this.intentionalStop = false;
  }

  get available() {
    return Boolean(this.binaryPath);
  }

  /**
   * Start a quick tunnel targeting `http://127.0.0.1:<port>` and resolve with the HTTPS URL.
   * @param {number} port
   * @returns {Promise<string>}
   */
  async start(port) {
    if (!this.binaryPath) {
      throw new Error('cloudflared binary not found');
    }
    if (this.url && this.proc) {
      return this.url;
    }
    if (this.startingPromise) {
      return this.startingPromise;
    }

    this.intentionalStop = false;
    this.startingPromise = new Promise((resolve, reject) => {
      const proc = spawn(
        this.binaryPath,
        ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
        { stdio: ['ignore', 'ignore', 'pipe'] }
      );
      this.proc = proc;

      let output = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.stop();
          reject(new Error('Timed out waiting for Cloudflare Quick Tunnel URL'));
        }
      }, 20000);

      proc.stderr.on('data', (chunk) => {
        output += chunk.toString();
        const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(output);
        if (match && !this.url) {
          this.url = match[0];
        }
        if (this.url && /Registered tunnel connection/i.test(output) && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(this.url);
        }
      });

      proc.on('exit', (code) => {
        const wasConnected = settled && Boolean(this.url);
        const wasIntentional = this.intentionalStop;
        this.proc = null;
        this.url = null;
        this.startingPromise = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited early (${code}): ${output.slice(-300)}`));
        } else if (wasConnected && !wasIntentional) {
          this.onDisconnect(`Cloudflare tunnel exited unexpectedly (code ${code})`);
        }
      });
    });

    try {
      return await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  stop() {
    this.intentionalStop = true;
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.url = null;
    this.startingPromise = null;
  }
}
