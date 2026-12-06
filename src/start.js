import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'server.js');

/**
 * Check whether an executable exists on PATH.
 * @param {string} bin
 * @returns {boolean}
 */
function hasBinary(bin) {
  try {
    execFileSync(bin, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the launcher command + args that wrap `src/server.js` with idle-sleep inhibition
 * (`systemd-inhibit` on Linux, `caffeinate` on macOS) when available and enabled.
 * @param {{
 *   platform?: string,
 *   nodeExec?: string,
 *   serverScript?: string,
 *   keepAwake?: boolean,
 *   hasSystemdInhibit?: boolean,
 *   hasCaffeinate?: boolean,
 * }} [options]
 * @returns {{ command: string, args: string[], mode: string }}
 */
export function buildStartCommand(options = {}) {
  const platform = options.platform ?? process.platform;
  const nodeExec = options.nodeExec ?? process.execPath;
  const serverScript = options.serverScript ?? SERVER_SCRIPT;
  const keepAwake = options.keepAwake ?? (process.env.STREAMTV_KEEP_AWAKE !== '0');

  if (keepAwake && platform === 'linux') {
    const ok = options.hasSystemdInhibit ?? hasBinary('systemd-inhibit');
    if (ok) {
      return {
        command: 'systemd-inhibit',
        args: [
          '--what=idle',
          '--who=StreamTV',
          '--why=Streaming video to TV',
          nodeExec,
          serverScript,
        ],
        mode: 'systemd-inhibit',
      };
    }
  }

  if (keepAwake && platform === 'darwin') {
    const ok = options.hasCaffeinate ?? (() => {
      try {
        execFileSync('which', ['caffeinate'], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })();
    if (ok) {
      return {
        command: 'caffeinate',
        args: ['-is', nodeExec, serverScript],
        mode: 'caffeinate',
      };
    }
  }

  return {
    command: nodeExec,
    args: [serverScript],
    mode: 'direct',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const launch = buildStartCommand();
  if (launch.mode !== 'direct') {
    console.log(`Keep-awake enabled (${launch.mode} — idle sleep prevented while StreamTV runs)`);
  }

  const child = spawn(launch.command, launch.args, { stdio: 'inherit' });

  const forwardSignal = (sig) => {
    try {
      child.kill(sig);
    } catch {
      // Child already exited
    }
  };

  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  child.on('exit', (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 0);
  });
}
