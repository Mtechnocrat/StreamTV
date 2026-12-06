import fs from 'node:fs';
import nodemailer from 'nodemailer';

const DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_HISTORY = 50;

/**
 * Compute used percentage for the filesystem hosting `dirPath`.
 * @param {string} dirPath
 * @returns {{ usedPct: number, freeBytes: number, totalBytes: number } | null}
 */
export function getDiskUsage(dirPath) {
  try {
    const stats = fs.statfsSync(dirPath);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (!totalBytes) return null;
    const usedPct = Math.round(((totalBytes - freeBytes) / totalBytes) * 100);
    return { usedPct, freeBytes, totalBytes };
  } catch {
    return null;
  }
}

/**
 * Worst-case alert manager: records incidents, debounces spam, emails the owner,
 * and embeds a 1-click "Pull the Plug" emergency shutdown link in every email.
 */
export class AlertManager {
  /**
   * @param {{
   *   config?: object,
   *   cooldownMs?: number,
   *   transport?: { sendMail: (mail: object) => Promise<any> },
   *   getStopUrl?: () => string | null,
   *   onConfigChange?: () => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.customTransport = options.transport || null;
    this.getStopUrl = options.getStopUrl || (() => null);
    this.onConfigChange = options.onConfigChange || (() => {});
    /** @type {Map<string, number>} */
    this.lastSentAt = new Map();
    /** @type {Array<{ id: number, type: string, title: string, detail: string, emailed: boolean, error?: string, timestamp: number }>} */
    this.history = [];
    this.seq = 0;

    this.config = {
      enabled: false,
      to: '',
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      smtpSecure: true,
      smtpUser: '',
      smtpPass: '',
    };

    if (options.config) {
      this.updateConfig(options.config, true);
    }
  }

  /**
   * Update email configuration without leaking or wiping stored password when omitted.
   * @param {object} next
   * @param {boolean} [silent]
   */
  updateConfig(next = {}, silent = false) {
    if (next.enabled !== undefined) this.config.enabled = Boolean(next.enabled);
    if (next.to !== undefined) this.config.to = String(next.to).trim();
    if (next.smtpHost !== undefined) this.config.smtpHost = String(next.smtpHost).trim() || 'smtp.gmail.com';
    if (next.smtpPort !== undefined) {
      const p = Number(next.smtpPort);
      this.config.smtpPort = Number.isFinite(p) && p > 0 ? p : 465;
      if (next.smtpSecure === undefined) {
        this.config.smtpSecure = this.config.smtpPort === 465;
      }
    }
    if (next.smtpSecure !== undefined) this.config.smtpSecure = Boolean(next.smtpSecure);
    if (next.smtpUser !== undefined) this.config.smtpUser = String(next.smtpUser).trim();
    if (next.smtpPass !== undefined && String(next.smtpPass).length > 0) {
      this.config.smtpPass = String(next.smtpPass);
    }
    if (!silent) {
      this.onConfigChange();
    }
    return this.getPublicConfig();
  }

  /**
   * Return config safe to send to frontend (never exposes raw SMTP password).
   */
  getPublicConfig() {
    return {
      enabled: this.config.enabled,
      to: this.config.to,
      smtpHost: this.config.smtpHost,
      smtpPort: this.config.smtpPort,
      smtpSecure: this.config.smtpSecure,
      smtpUser: this.config.smtpUser,
      hasPass: Boolean(this.config.smtpPass),
    };
  }

  /**
   * Persistable full config for local .streamtv-state.json.
   */
  getRawConfig() {
    return { ...this.config };
  }

  /**
   * Record and optionally email a worst-case alert.
   * @param {string} type
   * @param {string} title
   * @param {string} detail
   * @param {{ force?: boolean }} [opts]
   */
  async trigger(type, title, detail, opts = {}) {
    const now = Date.now();
    const last = this.lastSentAt.get(type) || 0;
    if (!opts.force && now - last < this.cooldownMs) {
      return { skipped: true, reason: 'cooldown' };
    }
    this.lastSentAt.set(type, now);

    const entry = {
      id: ++this.seq,
      type,
      title,
      detail,
      emailed: false,
      timestamp: now,
    };

    console.error(`[ALERT:${type}] ${title} — ${detail}`);

    const canSend = this.customTransport || (
      this.config.enabled &&
      this.config.to &&
      this.config.smtpUser &&
      this.config.smtpPass
    );

    if (canSend) {
      const stopUrl = this.getStopUrl();
      const textLines = [
        `StreamTV Alert: ${title}`,
        `Type: ${type}`,
        `Time: ${new Date(now).toISOString()}`,
        '',
        `Details:`,
        detail,
      ];
      if (stopUrl) {
        textLines.push('', 'PULL THE PLUG (Stop StreamTV immediately):', stopUrl);
      }

      try {
        const transport = this.customTransport || nodemailer.createTransport({
          host: this.config.smtpHost,
          port: this.config.smtpPort,
          secure: this.config.smtpSecure,
          auth: {
            user: this.config.smtpUser,
            pass: this.config.smtpPass,
          },
        });

        await transport.sendMail({
          from: this.config.smtpUser || 'streamtv@localhost',
          to: this.config.to || 'owner@localhost',
          subject: `[StreamTV Alert] ${title}`,
          text: textLines.join('\n'),
        });
        entry.emailed = true;
      } catch (err) {
        entry.error = err.message || 'Failed to send alert email';
        console.error(`[ALERT:MAIL_ERROR] ${entry.error}`);
      }
    }

    this.history.unshift(entry);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }

    return entry;
  }

  /**
   * Check `/tmp` (or hlsRootDir) usage and alert if above thresholdPct.
   * @param {string} dirPath
   * @param {number} [thresholdPct]
   */
  async checkTmpSpace(dirPath, thresholdPct = 80) {
    const usage = getDiskUsage(dirPath);
    if (!usage) return null;
    if (usage.usedPct >= thresholdPct) {
      const freeMb = Math.round(usage.freeBytes / (1024 * 1024));
      await this.trigger(
        'TMP_SPACE_HIGH',
        `/tmp cache disk is ${usage.usedPct}% full`,
        `Temporary storage at ${dirPath} is ${usage.usedPct}% full (${freeMb} MB free). Old HLS caches will be evicted, or pull the plug if needed.`
      );
    }
    return usage;
  }
}
