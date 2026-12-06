# StreamTV — Zero-Upload Direct Laptop-to-TV Streaming

Stream movies and TV shows directly from your laptop (including mounted Windows NTFS drives) to **LG webOS**, **Samsung Tizen**, **Android TV**, and mobile browsers—with **zero duplicate video storage**, **no upload waiting**, **up to 4 user profiles**, and **automated worst-case email alerts with a remote kill switch**.

---

## Use Case & Architecture

Designed for a household of **1–4 users** who download shows on a laptop and want to play them smoothly on Smart TVs without running a heavy cloud server or duplicating multi-GB files:

- **Zero Persistent Storage Duplication:** Streams directly from existing folders (`~/Downloads`, `~/Videos`, `~/Movies`, mounted drives `D:`/`E:`, `/Volumes`, or individually pinned files) using HTTP `206 Partial Content` byte-range requests (`1 MB` buffers + `TCP_NODELAY`).
- **Smart TV Compatibility (LG webOS & Samsung Tizen):**
  - Pure **ES6 frontend** (zero optional chaining `?.`, nullish coalescing `??`, or `async/await` in client JS) and **`hls.js@1.0.12`** bundled locally at `/vendor/hls.min.js` (no external CDN required).
  - Automatic **MKV -> HLS Remuxing & HEVC/10-bit Auto-Transcode**: Probed via bundled `ffmpeg-static`. Uses zero-re-encode `-c:v copy` for 8-bit H.264 (~1% CPU), and automatically transcodes **HEVC / H.265 / 10-bit** video to TV-safe 8-bit H.264 (`libx264`) + stereo AAC (`aac -ac 2`).
  - On-the-fly **`.srt` -> WebVTT** subtitle conversion **plus automatic embedded MKV/MP4 subtitle extraction** (`/api/embedded-subtitle/:id/:streamIndex`).
- **Router Isolation Workaround (Optional HTTPS TV Link):** Built-in **Cloudflare Quick Tunnel** (`cloudflared`) integration generates an instant `https://*.trycloudflare.com` URL when a Wi-Fi router blocks device-to-device LAN connections or a TV browser enforces HTTPS.
- **Disk-Backed Cache & Automatic Eviction:** Uses `/var/tmp` on Linux (avoiding RAM-backed `/tmp` `tmpfs` caps for 5–10 GB `.mkv` files) and `os.tmpdir()` on Windows/macOS (override anytime with `STREAMTV_TMPDIR`). Bounded to **2 active HLS jobs** and a **5-minute idle TTL** (plus orphan cleanup on startup).
- **Up to 4 Profiles:** Instant 1-tap switching by default (optional PIN per profile) with per-user **Continue Watching** resume progress.
- **Worst-Case Email Alerts & "Pull the Plug" Kill Switch:** Emails the owner via SMTP on critical events (`/tmp >= 80%`, FFmpeg failure, tunnel disconnect, 4+ concurrent streams, missing drive, uncaught errors) with a **1-click tokenized emergency stop URL**.

---

## Quick Start (Linux, Windows & macOS)

Requires **Node.js 18+** (tested on Node 22). `ffmpeg-static` and `hls.js` are installed automatically by `npm install`.

### Common Steps
```bash
git clone https://github.com/Mtechnocrat/StreamTV.git
cd StreamTV
npm install
npm start
```

Open:
- **Laptop Dashboard:** `http://localhost:3000/#dashboard`
- **TV Browser:** `http://<your-laptop-lan-ip>:3000` (or click **Start HTTPS TV Link** in the Dashboard if your router isolates Wi-Fi bands/clients).

---

### Running on Linux (Ubuntu / Debian)
1. *(Optional, for the 1-click HTTPS TV Link fallback)*:
   ```bash
   mkdir -p bin
   curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o bin/cloudflared
   chmod +x bin/cloudflared
   ```
2. **Dual-boot Windows NTFS drives:** Mount the drive once in Files (or without `sudo` via `udisksctl mount -b /dev/nvme0n1p5`), then click **Browse Drive** under **Windows & External Drives** in the Dashboard.
3. **Large 5–10 GB `.mkv` files:** StreamTV automatically writes ephemeral HLS caches to `/var/tmp` (SSD-backed) instead of RAM-backed `/tmp`. You can also set `STREAMTV_TMPDIR=/path/to/cache` if you want a custom drive.
4. **Keep-Awake While Streaming:** `npm start` automatically wraps the server with `systemd-inhibit --what=idle` on Linux (and `caffeinate -is` on macOS) so your laptop does not go to idle sleep mid-movie (opt out with `STREAMTV_KEEP_AWAKE=0` or `npm run start:raw`).

---

### Running on Windows (10 / 11)
1. Install **Node.js LTS** from [nodejs.org](https://nodejs.org/) (or `winget install OpenJS.NodeJS.LTS`).
2. *(Optional, for the 1-click HTTPS TV Link fallback)* install `cloudflared` in PowerShell:
   ```powershell
   winget install Cloudflare.cloudflared
   ```
   *(Or place `cloudflared.exe` inside `StreamTV\bin\cloudflared.exe`.)*
3. In PowerShell inside the `StreamTV` folder:
   ```powershell
   npm install
   npm start
   ```
4. When **Windows Defender Firewall** pops up on first launch, check **Private networks** and click **Allow access** so your TV on Wi-Fi can reach port `3000`.
5. All drive letters (`Drive C:`, `Drive D:`, `Drive E:`, etc.) appear automatically in **Browse Drive** on the Laptop Dashboard.

---

### Running on macOS (Apple Silicon / Intel)
1. Install **Node.js LTS** via [Homebrew](https://brew.sh/) (`brew install node`) or [nodejs.org](https://nodejs.org/).
2. *(Optional, for the 1-click HTTPS TV Link fallback)*:
   ```bash
   brew install cloudflared
   ```
3. In Terminal inside the `StreamTV` folder:
   ```bash
   npm install
   npm start
   ```
4. macOS automatically watches `~/Downloads` and `~/Movies` if present, and lists any external/USB drives under `/Volumes` in **Browse Drive**.
5. If macOS prompts **"node would like to find and connect to devices on your local network"** or asks to allow incoming network connections in Firewall settings, click **Allow**.

---

## Worst-Case Email Alerts & Remote Kill Switch

In **Laptop Dashboard -> Worst-Case Email Alerts & Emergency Kill Switch**:

1. Enable **Email Alerts** and enter your SMTP details (for Gmail, use `smtp.gmail.com`, port `465`, and a **Google App Password**).
2. Click **Save Alert Config** and **Send Test Email**.
3. Alert credentials and folder preferences are stored locally in `.streamtv-state.json`, which is **gitignored** and never pushed to GitHub.
4. Every alert email contains a signed `/api/emergency-stop?token=...` link to shut down all streams, tunnels, and temporary caches immediately.

---

## API Overview

| Method & Path | Purpose |
| --- | --- |
| `GET /api/info` | LAN URLs, FFmpeg/tunnel status, active streams, mounted drives, `/tmp` usage |
| `GET /api/library` | Indexed videos, watched folders, pinned files, per-profile progress |
| `POST /api/library/folders` | Add or remove a watched folder (`{ action, path }`) |
| `POST /api/library/pin` | Pin or unpin an individual video (`{ action, path }`) |
| `POST /api/library/browse` | Browse folders inside Home and mounted external drives |
| `GET /api/stream/:id` | HTTP `206 Partial Content` direct video stream |
| `GET /api/hls/:id/:file` | FFmpeg HLS remux playlist (`index.m3u8`) and `.ts` segments |
| `GET /api/subtitle/:id/:index` | WebVTT subtitle track (`.srt` converted on the fly) |
| `GET /api/video/:id/details` | Probe video codec, 10-bit status, and embedded subtitle tracks |
| `GET /api/embedded-subtitle/:id/:streamIndex` | Extract embedded MKV/MP4 text subtitle to WebVTT |
| `GET/POST /api/profiles` | Manage up to 4 viewer profiles (optional PIN) |
| `POST /api/tunnel/start` / `stop` | Start or stop the Cloudflare Quick Tunnel |
| `GET/POST /api/alerts` / `config` / `test` | View alert history, configure SMTP, or send a test email |
| `GET/POST /api/emergency-stop` | Pull the plug (requires valid `token` or localhost `POST`) |

---

## Running Tests

```bash
npm test
```

## Security & Secrets Hygiene

- `.streamtv-state.json` (which stores local SMTP credentials and folder paths), `bin/`, and `node_modules/` are excluded via `.gitignore`.
- Never commit `.streamtv-state.json` or any SMTP/App Password into version control.
