# StreamTV — Zero-Upload Direct Laptop-to-TV Streaming

Stream movies and TV shows directly from your laptop (including mounted Windows NTFS drives) to **LG webOS**, **Samsung Tizen**, **Android TV**, and mobile browsers—with **zero duplicate video storage**, **no upload waiting**, **up to 4 user profiles**, and **automated worst-case email alerts with a remote kill switch**.

---

## Use Case & Architecture

Designed for a household of **1–4 users** who download shows on a laptop and want to play them smoothly on Smart TVs without running a heavy cloud server or duplicating multi-GB files:

- **Zero Persistent Storage Duplication:** Streams directly from existing folders (`~/Downloads`, `~/Videos`, mounted Windows/external drives, or individually pinned files) using HTTP `206 Partial Content` byte-range requests (`1 MB` buffers + `TCP_NODELAY`).
- **Smart TV Compatibility (LG webOS & Samsung Tizen):**
  - Pure **ES6 frontend** (zero optional chaining `?.`, nullish coalescing `??`, or `async/await` in client JS) and **`hls.js@1.0.12`** bundled locally at `/vendor/hls.min.js` (no external CDN required).
  - Automatic **MKV -> HLS Remuxing & HEVC/10-bit Auto-Transcode**: Probed via bundled `ffmpeg-static`. Uses zero-re-encode `-c:v copy` for 8-bit H.264 (~1% CPU), and automatically transcodes **HEVC / H.265 / 10-bit** video to TV-safe 8-bit H.264 (`libx264`) + stereo AAC (`aac -ac 2`).
  - On-the-fly **`.srt` -> WebVTT** subtitle conversion **plus automatic embedded MKV/MP4 subtitle extraction** (`/api/embedded-subtitle/:id/:streamIndex`).
- **Router Isolation Workaround (Optional HTTPS TV Link):** Built-in **Cloudflare Quick Tunnel** (`cloudflared`) integration generates an instant `https://*.trycloudflare.com` URL when a Wi-Fi router blocks device-to-device LAN connections or a TV browser enforces HTTPS.
- **Automatic `/tmp` Cache Eviction:** Bounded to **2 active HLS jobs** and a **5-minute idle TTL** (plus orphan cleanup on startup) so binge-watching `.mkv` episodes never fills RAM-backed `/tmp` (`tmpfs`).
- **Up to 4 Profiles:** Instant 1-tap switching by default (optional PIN per profile) with per-user **Continue Watching** resume progress.
- **Worst-Case Email Alerts & "Pull the Plug" Kill Switch:** Emails the owner via SMTP on critical events (`/tmp >= 80%`, FFmpeg failure, tunnel disconnect, 4+ concurrent streams, missing drive, uncaught errors) with a **1-click tokenized emergency stop URL**.

---

## Quick Start

### 1. Install Dependencies
```bash
npm install
```

*(Optional, for the 1-click HTTPS TV Link fallback if `cloudflared` is not on your `PATH`)*:
```bash
mkdir -p bin
curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o bin/cloudflared
chmod +x bin/cloudflared
```

### 2. Start the Server
```bash
npm start
```

Open:
- **Laptop Dashboard:** `http://localhost:3000/#dashboard`
- **TV Browser:** `http://<your-laptop-lan-ip>:3000` (or click **Start HTTPS TV Link** in the Dashboard if your router isolates Wi-Fi bands/clients).

---

## Streaming from Windows / External Drives (Linux Dual-Boot)

1. Mount the Windows NTFS partition once in your file manager (or without `sudo` via `udisksctl mount -b /dev/nvme0n1p5`).
2. In the **Laptop Dashboard**, click **Browse Drive** under **Windows & External Drives**.
3. Click **+ Watch Folder** on a show folder or **+ Pin Video** on an episode—it appears in **TV Mode** within 4 seconds automatically.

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
