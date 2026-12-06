import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createStreamServer } from '../src/server.js';
import { cleanupStaleTempDirs, getDefaultCacheBaseDir, resolveFfmpegPath } from '../src/config.js';
import { MediaLibrary } from '../src/library.js';
import { buildStartCommand } from '../src/start.js';
import { HlsManager, parseByteRange, parseFfmpegProbe, srtToVtt } from '../src/streamer.js';

describe('StreamTV unit & integration suite', () => {
  let sandboxDir;
  let mediaDir;
  let extraDir;
  let instance;
  let baseUrl;
  let sampleVideoId;

  before(async () => {
    sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamtv-test-'));
    mediaDir = path.join(sandboxDir, 'Shows', 'Dark');
    extraDir = path.join(sandboxDir, 'Extra');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.mkdirSync(extraDir, { recursive: true });

    // Create deterministic 64 KB binary test video + matching .srt subtitle
    const fakeMp4 = Buffer.alloc(64 * 1024);
    for (let i = 0; i < fakeMp4.length; i++) {
      fakeMp4[i] = i % 251;
    }
    fs.writeFileSync(path.join(mediaDir, 'Dark.S01E01.mp4'), fakeMp4);
    fs.writeFileSync(
      path.join(mediaDir, 'Dark.S01E01.en.srt'),
      '1\r\n00:00:01,500 --> 00:00:04,250\r\nHello TV!\r\n\r\n2\r\n00:00:05,000 --> 00:00:07,000\r\nZero lag.\r\n'
    );
    fs.writeFileSync(path.join(extraDir, 'Movie.mkv'), Buffer.from('fake-mkv-bytes'));

    instance = createStreamServer({
      port: 0,
      watchedFolders: [path.join(sandboxDir, 'Shows')],
      browseRoot: sandboxDir,
      tempBaseDir: path.join(sandboxDir, 'ephemeral'),
      ffmpegAvailable: false,
    });

    await new Promise((resolve) => {
      instance.server.listen(0, '127.0.0.1', resolve);
    });
    const addr = instance.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await instance.shutdown();
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('converts SRT subtitles cleanly to WebVTT', () => {
    const vtt = srtToVtt('\uFEFF1\r\n00:01:02,345 --> 00:01:05,678\r\nLine 1\r\n');
    assert.ok(vtt.startsWith('WEBVTT\n\n'));
    assert.ok(vtt.includes('00:01:02.345 --> 00:01:05.678'));
    assert.ok(!vtt.includes('\n1\n'));
  });

  it('parses valid, suffix, and invalid HTTP byte ranges', () => {
    assert.deepEqual(parseByteRange('bytes=0-99', 1000), { start: 0, end: 99 });
    assert.deepEqual(parseByteRange('bytes=500-', 1000), { start: 500, end: 999 });
    assert.deepEqual(parseByteRange('bytes=-200', 1000), { start: 800, end: 999 });
    assert.deepEqual(parseByteRange('bytes=1500-2000', 1000), { error: true });
    assert.equal(parseByteRange(undefined, 1000), null);
  });

  it('serves UI assets and local hls.js bundle without CDN', async () => {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('StreamTV'));

    const hlsRes = await fetch(`${baseUrl}/vendor/hls.min.js`);
    assert.equal(hlsRes.status, 200);
    assert.ok((await hlsRes.text()).length > 1000);
  });

  it('indexes watched folders with zero copying and serves library', async () => {
    const res = await fetch(`${baseUrl}/api/library`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.videos.length, 1);
    const vid = data.videos[0];
    sampleVideoId = vid.id;
    assert.equal(vid.title, 'Dark S01E01');
    assert.equal(vid.directPlay, true);
    assert.equal(vid.subtitles.length, 1);
    assert.equal(vid.subtitles[0].label, 'EN');
  });

  it('streams video with exact HTTP 206 byte ranges and handles 416', async () => {
    const rangeRes = await fetch(`${baseUrl}/api/stream/${sampleVideoId}`, {
      headers: { Range: 'bytes=100-199' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(rangeRes.headers.get('content-range'), `bytes 100-199/${64 * 1024}`);
    const chunk = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(chunk.length, 100);
    for (let i = 0; i < 100; i++) {
      assert.equal(chunk[i], (100 + i) % 251);
    }

    const badRangeRes = await fetch(`${baseUrl}/api/stream/${sampleVideoId}`, {
      headers: { Range: `bytes=${999999}-${1000000}` },
    });
    assert.equal(badRangeRes.status, 416);
  });

  it('serves converted WebVTT subtitles on the fly', async () => {
    const subRes = await fetch(`${baseUrl}/api/subtitle/${sampleVideoId}/0`);
    assert.equal(subRes.status, 200);
    assert.match(subRes.headers.get('content-type'), /text\/vtt/);
    const vtt = await subRes.text();
    assert.ok(vtt.includes('00:00:01.500 --> 00:00:04.250'));
    assert.ok(vtt.includes('Hello TV!'));
  });

  it('enforces max 4 profiles and optional PIN behavior', async () => {
    for (const name of ['User 2', 'User 3', 'User 4']) {
      const r = await fetch(`${baseUrl}/api/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, pin: name === 'User 4' ? '1234' : null }),
      });
      assert.equal(r.status, 201);
    }

    const fifth = await fetch(`${baseUrl}/api/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'User 5' }),
    });
    assert.equal(fifth.status, 400);

    const list = await (await fetch(`${baseUrl}/api/profiles`)).json();
    assert.equal(list.profiles.length, 4);
    const u4 = list.profiles.find((p) => p.name === 'User 4');
    assert.equal(u4.hasPin, true);

    const badPin = await fetch(`${baseUrl}/api/profiles/${u4.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    assert.equal(badPin.status, 403);

    const okPin = await fetch(`${baseUrl}/api/profiles/${u4.id}/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '1234' }),
    });
    assert.equal(okPin.status, 200);
  });

  it('saves resume progress per profile and protects browse root from traversal', async () => {
    const profiles = (await (await fetch(`${baseUrl}/api/profiles`)).json()).profiles;
    const p1 = profiles[0].id;

    const progRes = await fetch(`${baseUrl}/api/progress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: p1, videoId: sampleVideoId, position: 142.5, duration: 1800 }),
    });
    assert.equal(progRes.status, 200);

    const lib = await (await fetch(`${baseUrl}/api/library?profileId=${p1}`)).json();
    assert.equal(lib.progress[sampleVideoId].position, 142.5);

    const escapeRes = await fetch(`${baseUrl}/api/library/browse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path.resolve(sandboxDir, '..') }),
    });
    assert.equal(escapeRes.status, 400);
  });

  it('supports pinning extra video files and ephemeral temp upload + clear', async () => {
    const pinRes = await fetch(`${baseUrl}/api/library/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pin', path: path.join(extraDir, 'Movie.mkv') }),
    });
    assert.equal(pinRes.status, 200);
    const pinData = await pinRes.json();
    assert.equal(pinData.videos.length, 2);

    const upRes = await fetch(`${baseUrl}/api/library/temp-upload?filename=TempClip.mp4`, {
      method: 'POST',
      body: Buffer.from('temp-mp4-data'),
    });
    assert.equal(upRes.status, 201);
    const upData = await upRes.json();
    assert.equal(upData.videos.length, 3);

    const clearRes = await fetch(`${baseUrl}/api/library/temp`, { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const clearData = await clearRes.json();
    assert.equal(clearData.videos.length, 2);
  });

  it('detects bundled ffmpeg-static binary and allows mounted drive roots in MediaLibrary', () => {
    const ffmpegPath = resolveFfmpegPath();
    assert.ok(ffmpegPath, 'Expected ffmpeg-static or system ffmpeg to resolve');

    const driveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'streamtv-drive-'));
    try {
      fs.writeFileSync(path.join(driveRoot, 'Episode.mkv'), Buffer.from('mkv'));
      const lib = new MediaLibrary({
        browseRoot: sandboxDir,
        allowedBrowseRoots: [driveRoot],
      });
      const listing = lib.browseDirectory(driveRoot);
      assert.equal(listing.videos.length, 1);
      assert.equal(listing.videos[0].name, 'Episode.mkv');
      assert.throws(() => lib.browseDirectory('/etc'));
    } finally {
      fs.rmSync(driveRoot, { recursive: true, force: true });
    }
  });

  it('auto-evicts old HLS episode caches and stale temp dirs in background', () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'streamtv-evict-'));
    try {
      const hlsRoot = path.join(tmpBase, 'hls');
      const staleDir = path.join(tmpBase, 'streamtv-9999999');
      const liveDir = path.join(tmpBase, `streamtv-${process.pid}`);
      fs.mkdirSync(staleDir, { recursive: true });
      fs.mkdirSync(liveDir, { recursive: true });

      const cleaned = cleanupStaleTempDirs(tmpBase);
      assert.equal(cleaned, 1);
      assert.equal(fs.existsSync(staleDir), false);
      assert.equal(fs.existsSync(liveDir), true);

      const mgr = new HlsManager(hlsRoot, 'ffmpeg', {
        maxCachedJobs: 2,
        activeWindowMs: 15000,
        idleTtlMs: 60000,
        sweepIntervalMs: 60000,
      });

      const ep1Dir = path.join(hlsRoot, 'ep1');
      const ep2Dir = path.join(hlsRoot, 'ep2');
      fs.mkdirSync(ep1Dir, { recursive: true });
      fs.mkdirSync(ep2Dir, { recursive: true });

      const now = Date.now();
      mgr.jobs.set('ep1', { dir: ep1Dir, proc: null, readyPromise: Promise.resolve(ep1Dir), lastAccess: now - 30000 });
      mgr.jobs.set('ep2', { dir: ep2Dir, proc: null, readyPromise: Promise.resolve(ep2Dir), lastAccess: now - 2000 });

      // Starting ep3 evicts idle ep1 (>15s) while keeping active ep2
      mgr.evictForNewJob('ep3', now);
      assert.equal(mgr.jobs.has('ep1'), false);
      assert.equal(fs.existsSync(ep1Dir), false);
      assert.equal(mgr.jobs.has('ep2'), true);

      // Idle sweep removes ep2 once idleTtlMs elapses
      const swept = mgr.sweepIdleJobs(now + 120000);
      assert.equal(swept, 1);
      assert.equal(mgr.jobs.size, 0);
      assert.equal(fs.existsSync(ep2Dir), false);

      mgr.stopAll();
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('sends worst-case email alerts with pull-the-plug link and enforces emergency stop token', async () => {
    const sentMails = [];
    const mockTransport = {
      async sendMail(mail) {
        sentMails.push(mail);
      },
    };
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamtv-alert-'));
    const srv = createStreamServer({
      port: 0,
      watchedFolders: [],
      browseRoot: tmpDir,
      tempBaseDir: path.join(tmpDir, 'ephemeral'),
      ffmpegAvailable: false,
      mailTransport: mockTransport,
      alertCooldownMs: 60000,
    });

    await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    const port = srv.server.address().port;
    const url = `http://127.0.0.1:${port}`;

    // Save email config and verify password is never leaked
    const cfgRes = await fetch(`${url}/api/alerts/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        to: 'owner@example.com',
        smtpUser: 'bot@example.com',
        smtpPass: 'secret-app-pass',
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgData = await cfgRes.json();
    assert.equal(cfgData.config.hasPass, true);
    assert.equal(cfgData.config.smtpPass, undefined);

    // Trigger TMP_SPACE_HIGH alert with 0% threshold and check cooldown
    await srv.alertManager.checkTmpSpace(tmpDir, 0);
    await srv.alertManager.checkTmpSpace(tmpDir, 0);
    assert.equal(sentMails.length, 1);
    assert.match(sentMails[0].subject, /StreamTV Alert/);
    assert.ok(sentMails[0].text.includes(`/api/emergency-stop?token=${srv.stopToken}`));

    // Bad emergency stop token is rejected
    const badStop = await fetch(`${url}/api/emergency-stop?token=wrong`);
    assert.equal(badStop.status, 403);

    // Valid token from email pulls the plug and cleans temp dir
    const okStop = await fetch(`${url}/api/emergency-stop?token=${srv.stopToken}`);
    assert.equal(okStop.status, 200);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(fs.existsSync(path.join(tmpDir, 'ephemeral')), false);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('detects HEVC/10-bit transcode need and extracts embedded MKV subtitles to WebVTT', async () => {
    const h264Probe = parseFfmpegProbe(
      'Stream #0:0: Video: h264 (High), yuv420p(tv, bt709), 1920x1080\n' +
      'Stream #0:1(hin): Audio: aac, 48000 Hz, 5.1\n' +
      'Stream #0:2(eng): Subtitle: subrip (srt) (default)\n' +
      'Stream #0:3(jpn): Subtitle: hdmv_pgs_subtitle\n'
    );
    assert.equal(h264Probe.videoCodec, 'h264');
    assert.equal(h264Probe.is10Bit, false);
    assert.equal(h264Probe.needsTranscode, false);
    assert.equal(h264Probe.embeddedSubtitles.length, 1);
    assert.equal(h264Probe.embeddedSubtitles[0].streamIndex, 2);
    assert.equal(h264Probe.embeddedSubtitles[0].label, 'Embedded (ENG)');

    const hevcProbe = parseFfmpegProbe(
      'Stream #0:0: Video: hevc (Main 10), yuv420p10le(tv, bt2020nc), 3840x2160\n'
    );
    assert.equal(hevcProbe.videoCodec, 'hevc');
    assert.equal(hevcProbe.is10Bit, true);
    assert.equal(hevcProbe.needsTranscode, true);

    // Real FFmpeg test: mux a 1s synthetic MKV with embedded SRT and fetch via API
    const ffmpegPath = resolveFfmpegPath();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'streamtv-emb-'));
    try {
      const srtFile = path.join(tmpDir, 'sub.srt');
      const mkvFile = path.join(tmpDir, 'Sample.mkv');
      fs.writeFileSync(srtFile, '1\n00:00:00,000 --> 00:00:00,900\nEmbedded Sub Works!\n');
      execFileSync(ffmpegPath, [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1',
        '-i', srtFile,
        '-c:v', 'libx264', '-t', '1',
        '-c:s', 'srt',
        '-metadata:s:s:0', 'language=eng',
        mkvFile,
      ], { stdio: 'ignore' });

      const srv = createStreamServer({
        port: 0,
        watchedFolders: [tmpDir],
        browseRoot: tmpDir,
        tempBaseDir: path.join(tmpDir, 'ephemeral'),
      });
      await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
      const port = srv.server.address().port;
      const url = `http://127.0.0.1:${port}`;

      const lib = await (await fetch(`${url}/api/library`)).json();
      const vidId = lib.videos[0].id;

      const details = await (await fetch(`${url}/api/video/${vidId}/details`)).json();
      assert.equal(details.videoCodec, 'h264');
      assert.equal(details.needsTranscode, false);
      assert.equal(details.embeddedSubtitles.length, 1);

      const subRes = await fetch(`${url}/api/embedded-subtitle/${vidId}/${details.embeddedSubtitles[0].streamIndex}`);
      assert.equal(subRes.status, 200);
      assert.match(subRes.headers.get('content-type'), /text\/vtt/);
      const vtt = await subRes.text();
      assert.ok(vtt.includes('WEBVTT'));
      assert.ok(vtt.includes('Embedded Sub Works!'));

      await srv.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses disk-backed /var/tmp on Linux and os.tmpdir on Windows/macOS', () => {
    if (process.platform === 'linux' && fs.existsSync('/var/tmp')) {
      assert.equal(getDefaultCacheBaseDir('linux'), '/var/tmp');
    }
    assert.equal(getDefaultCacheBaseDir('win32'), os.tmpdir());
    assert.equal(getDefaultCacheBaseDir('darwin'), os.tmpdir());
  });

  it('builds keep-awake start commands with systemd-inhibit on Linux and caffeinate on macOS', () => {
    const linuxCmd = buildStartCommand({
      platform: 'linux',
      nodeExec: '/usr/bin/node',
      serverScript: '/app/src/server.js',
      keepAwake: true,
      hasSystemdInhibit: true,
    });
    assert.equal(linuxCmd.mode, 'systemd-inhibit');
    assert.equal(linuxCmd.command, 'systemd-inhibit');
    assert.deepEqual(linuxCmd.args, [
      '--what=idle',
      '--who=StreamTV',
      '--why=Streaming video to TV',
      '/usr/bin/node',
      '/app/src/server.js',
    ]);

    const macCmd = buildStartCommand({
      platform: 'darwin',
      nodeExec: '/usr/local/bin/node',
      serverScript: '/app/src/server.js',
      keepAwake: true,
      hasCaffeinate: true,
    });
    assert.equal(macCmd.mode, 'caffeinate');
    assert.equal(macCmd.command, 'caffeinate');
    assert.deepEqual(macCmd.args, ['-is', '/usr/local/bin/node', '/app/src/server.js']);

    const disabledCmd = buildStartCommand({
      platform: 'linux',
      nodeExec: '/usr/bin/node',
      serverScript: '/app/src/server.js',
      keepAwake: false,
      hasSystemdInhibit: true,
    });
    assert.equal(disabledCmd.mode, 'direct');
    assert.equal(disabledCmd.command, '/usr/bin/node');
    assert.deepEqual(disabledCmd.args, ['/app/src/server.js']);
  });
});
