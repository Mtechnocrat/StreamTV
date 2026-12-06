/* ES6-compatible frontend for LG webOS (Chromium 53+), Tizen, Android TV, and mobile/desktop browsers */

var state = {
  view: window.location.hash === '#dashboard' ? 'dashboard' : 'tv',
  info: null,
  profiles: [],
  activeProfileId: localStorage.getItem('streamtv_profile_id') || null,
  videos: [],
  watchedFolders: [],
  pinnedFiles: [],
  progress: {},
  folderFilter: 'ALL',
  searchQuery: '',
  currentVideo: null,
  hlsInstance: null,
  useHls: false,
  progressTimer: null,
  browseData: null,
  pendingPinProfileId: null,
};

var els = {
  tabTv: document.getElementById('tab-tv'),
  tabDashboard: document.getElementById('tab-dashboard'),
  viewTv: document.getElementById('view-tv'),
  viewDashboard: document.getElementById('view-dashboard'),
  profilePills: document.getElementById('profile-pills'),
  btnRescan: document.getElementById('btn-rescan'),
  folderChips: document.getElementById('folder-chips'),
  searchInput: document.getElementById('search-input'),
  videoGrid: document.getElementById('video-grid'),
  emptyTvState: document.getElementById('empty-tv-state'),
  btnGoDashboard: document.getElementById('btn-go-dashboard'),
  lanUrls: document.getElementById('lan-urls'),
  tunnelRow: document.getElementById('tunnel-row'),
  btnTunnelToggle: document.getElementById('btn-tunnel-toggle'),
  tunnelUrlBox: document.getElementById('tunnel-url-box'),
  tunnelUrlText: document.getElementById('tunnel-url-text'),
  btnCopyTunnel: document.getElementById('btn-copy-tunnel'),
  statsRow: document.getElementById('stats-row'),
  ffmpegBadge: document.getElementById('ffmpeg-badge'),
  watchedFoldersList: document.getElementById('watched-folders-list'),
  mountedDrivesSection: document.getElementById('mounted-drives-section'),
  mountedDrivesList: document.getElementById('mounted-drives-list'),
  pinnedFilesSection: document.getElementById('pinned-files-section'),
  pinnedFilesList: document.getElementById('pinned-files-list'),
  profilesManageList: document.getElementById('profiles-manage-list'),
  addProfileForm: document.getElementById('add-profile-form'),
  newProfileName: document.getElementById('new-profile-name'),
  newProfilePin: document.getElementById('new-profile-pin'),
  btnOpenBrowser: document.getElementById('btn-open-browser'),
  browserModal: document.getElementById('browser-modal'),
  btnCloseBrowser: document.getElementById('btn-close-browser'),
  browserRoots: document.getElementById('browser-roots'),
  btnBrowseUp: document.getElementById('btn-browse-up'),
  btnWatchCurrent: document.getElementById('btn-watch-current'),
  browserCurrentPath: document.getElementById('browser-current-path'),
  browserList: document.getElementById('browser-list'),
  pinModal: document.getElementById('pin-modal'),
  pinModalTitle: document.getElementById('pin-modal-title'),
  pinForm: document.getElementById('pin-form'),
  pinInput: document.getElementById('pin-input'),
  pinError: document.getElementById('pin-error'),
  btnCancelPin: document.getElementById('btn-cancel-pin'),
  dropZone: document.getElementById('drop-zone'),
  tempFileInput: document.getElementById('temp-file-input'),
  uploadStatus: document.getElementById('upload-status'),
  btnClearTemp: document.getElementById('btn-clear-temp'),
  btnPullPlug: document.getElementById('btn-pull-plug'),
  alertConfigForm: document.getElementById('alert-config-form'),
  alertEnabled: document.getElementById('alert-enabled'),
  alertTo: document.getElementById('alert-to'),
  alertSmtpHost: document.getElementById('alert-smtp-host'),
  alertSmtpPort: document.getElementById('alert-smtp-port'),
  alertSmtpUser: document.getElementById('alert-smtp-user'),
  alertSmtpPass: document.getElementById('alert-smtp-pass'),
  btnTestAlert: document.getElementById('btn-test-alert'),
  alertSaveStatus: document.getElementById('alert-save-status'),
  alertsHistoryList: document.getElementById('alerts-history-list'),
  playerOverlay: document.getElementById('player-overlay'),
  videoStage: document.getElementById('video-stage'),
  videoEl: document.getElementById('video-el'),
  btnStageBack: document.getElementById('btn-stage-back'),
  btnStageFwd: document.getElementById('btn-stage-fwd'),
  seekOsd: document.getElementById('seek-osd'),
  playerTitle: document.getElementById('player-title'),
  playerMeta: document.getElementById('player-meta'),
  playerHint: document.getElementById('player-hint'),
  btnPlayerBack: document.getElementById('btn-player-back'),
  btnToggleHls: document.getElementById('btn-toggle-hls'),
  btnForceTranscode: document.getElementById('btn-force-transcode'),
  btnNextEp: document.getElementById('btn-next-ep'),
  btnFullscreen: document.getElementById('btn-fullscreen'),
  btnSeekBack: document.getElementById('btn-seek-back'),
  btnPlayPause: document.getElementById('btn-play-pause'),
  btnSeekFwd: document.getElementById('btn-seek-fwd'),
  subtitleSelect: document.getElementById('subtitle-select'),
};

function api(url, options) {
  var opts = Object.assign({}, options || {});
  opts.headers = Object.assign({ 'Content-Type': 'application/json' }, (options && options.headers) || {});
  return fetch(url, opts).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      if (!res.ok) {
        throw new Error(data.error || ('Request failed (' + res.status + ')'));
      }
      return data;
    });
  });
}

function copyText(text, btn) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      btn.textContent = 'Copied!';
      setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
    }).catch(function () {});
  }
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  var units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var val = bytes;
  var idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return val.toFixed(idx >= 2 ? 1 : 0) + ' ' + units[idx];
}

function formatDuration(sec) {
  if (!isFinite(sec) || sec <= 0) return '0:00';
  var s = Math.floor(sec);
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var rem = s % 60;
  var remStr = rem < 10 ? '0' + rem : String(rem);
  if (h > 0) {
    var mStr = m < 10 ? '0' + m : String(m);
    return h + ':' + mStr + ':' + remStr;
  }
  return m + ':' + remStr;
}

function getActiveProfile() {
  for (var i = 0; i < state.profiles.length; i++) {
    if (state.profiles[i].id === state.activeProfileId) return state.profiles[i];
  }
  return state.profiles[0] || null;
}

function setView(viewName) {
  state.view = viewName;
  window.location.hash = viewName === 'dashboard' ? 'dashboard' : 'tv';
  els.tabTv.classList.toggle('active', viewName === 'tv');
  els.tabDashboard.classList.toggle('active', viewName === 'dashboard');
  els.viewTv.classList.toggle('active', viewName === 'tv');
  els.viewDashboard.classList.toggle('active', viewName === 'dashboard');
  if (viewName === 'dashboard') {
    refreshInfo();
    refreshAlerts();
  }
}

function refreshAll() {
  return Promise.all([refreshInfo(), refreshProfiles(), refreshAlerts()]).then(function () {
    return refreshLibrary();
  });
}

function refreshAlerts() {
  return api('/api/alerts').then(function (data) {
    renderAlerts(data.config || {}, data.alerts || []);
  }).catch(function () {});
}

function renderAlerts(cfg, alerts) {
  els.alertEnabled.checked = Boolean(cfg.enabled);
  els.alertTo.value = cfg.to || '';
  els.alertSmtpHost.value = cfg.smtpHost || 'smtp.gmail.com';
  els.alertSmtpPort.value = String(cfg.smtpPort || 465);
  els.alertSmtpUser.value = cfg.smtpUser || '';
  els.alertSmtpPass.placeholder = cfg.hasPass ? 'App Password saved (leave blank to keep)' : 'App Password (e.g. Gmail 16-char)';

  els.alertsHistoryList.innerHTML = '';
  if (!alerts.length) {
    els.alertsHistoryList.innerHTML = '<li class="muted">No worst-case alerts triggered.</li>';
    return;
  }
  alerts.forEach(function (a) {
    var li = document.createElement('li');
    li.className = 'item-row';
    var timeStr = new Date(a.timestamp).toLocaleTimeString();
    var statusBadge = a.emailed
      ? '<span class="badge badge-subtle">Emailed</span>'
      : (a.error ? '<span class="badge badge-warn">Mail Error</span>' : '<span class="badge">Logged</span>');
    li.innerHTML =
      '<div><strong>[' + escapeHtml(a.type) + '] ' + escapeHtml(a.title) + '</strong>' +
      '<div class="muted">' + escapeHtml(timeStr + ' — ' + a.detail + (a.error ? ' (' + a.error + ')' : '')) + '</div></div>' +
      statusBadge;
    els.alertsHistoryList.appendChild(li);
  });
}

function refreshInfo() {
  return api('/api/info').then(function (data) {
    state.info = data;
    renderDashboardInfo();
  });
}

function refreshProfiles() {
  return api('/api/profiles').then(function (data) {
    state.profiles = data.profiles || [];
    var found = state.profiles.some(function (p) { return p.id === state.activeProfileId; });
    if (!found) {
      state.activeProfileId = state.profiles[0] ? state.profiles[0].id : null;
      if (state.activeProfileId) {
        localStorage.setItem('streamtv_profile_id', state.activeProfileId);
      }
    }
    renderProfiles();
  });
}

function refreshLibrary() {
  var profileId = state.activeProfileId || '';
  return api('/api/library?profileId=' + encodeURIComponent(profileId)).then(function (data) {
    state.videos = data.videos || [];
    state.watchedFolders = data.watchedFolders || [];
    state.pinnedFiles = data.pinnedFiles || [];
    state.progress = data.progress || {};
    renderLibrary();
    renderDashboardSources();
  });
}

function renderProfiles() {
  els.profilePills.innerHTML = '';
  state.profiles.forEach(function (profile) {
    var btn = document.createElement('button');
    btn.className = 'profile-pill' + (profile.id === state.activeProfileId ? ' active' : '');
    btn.innerHTML = '<span class="avatar-dot" style="background:' + profile.color + '"></span><span>' + escapeHtml(profile.name) + '</span>' + (profile.hasPin ? ' 🔒' : '');
    btn.addEventListener('click', function () { switchProfile(profile); });
    els.profilePills.appendChild(btn);
  });

  els.profilesManageList.innerHTML = '';
  state.profiles.forEach(function (profile) {
    var li = document.createElement('li');
    li.className = 'item-row';
    li.innerHTML = '<span><span class="avatar-dot" style="display:inline-block;margin-right:8px;background:' + profile.color + '"></span><strong>' + escapeHtml(profile.name) + '</strong><span class="muted">' + (profile.hasPin ? ' (PIN enabled)' : ' (Instant access)') + '</span></span>';
    if (state.profiles.length > 1) {
      var delBtn = document.createElement('button');
      delBtn.className = 'btn btn-danger';
      delBtn.textContent = 'Remove';
      delBtn.addEventListener('click', function () {
        api('/api/profiles/' + profile.id, { method: 'DELETE' }).then(function () {
          return refreshProfiles();
        }).then(function () {
          return refreshLibrary();
        });
      });
      li.appendChild(delBtn);
    }
    els.profilesManageList.appendChild(li);
  });

  var maxUsers = state.info && state.info.maxUsers ? state.info.maxUsers : 4;
  els.addProfileForm.classList.toggle('hidden', state.profiles.length >= maxUsers);
}

function switchProfile(profile) {
  if (profile.id === state.activeProfileId) return;
  if (profile.hasPin) {
    state.pendingPinProfileId = profile.id;
    els.pinModalTitle.textContent = 'Enter PIN for ' + profile.name;
    els.pinInput.value = '';
    els.pinError.textContent = '';
    els.pinModal.classList.remove('hidden');
    els.pinInput.focus();
    return;
  }
  state.activeProfileId = profile.id;
  localStorage.setItem('streamtv_profile_id', profile.id);
  renderProfiles();
  refreshLibrary();
}

function renderLibrary() {
  var folderMap = {};
  state.videos.forEach(function (v) { folderMap[v.folderName] = true; });
  var folders = Object.keys(folderMap).sort();

  els.folderChips.innerHTML = '';
  els.folderChips.appendChild(createFilterChip('ALL', 'All (' + state.videos.length + ')'));

  folders.forEach(function (folder) {
    var count = state.videos.filter(function (v) { return v.folderName === folder; }).length;
    els.folderChips.appendChild(createFilterChip(folder, folder + ' (' + count + ')'));
  });

  var query = state.searchQuery.trim().toLowerCase();
  var filtered = state.videos.filter(function (v) {
    var matchesFolder = state.folderFilter === 'ALL' || v.folderName === state.folderFilter;
    var matchesQuery = !query || v.title.toLowerCase().indexOf(query) !== -1 || v.folderName.toLowerCase().indexOf(query) !== -1;
    return matchesFolder && matchesQuery;
  });

  els.emptyTvState.classList.toggle('hidden', state.videos.length > 0);
  els.videoGrid.innerHTML = '';

  filtered.forEach(function (video) {
    var prog = state.progress[video.id];
    var pct = prog && prog.duration > 0 ? Math.min(100, Math.round((prog.position / prog.duration) * 100)) : 0;
    var hasSubs = video.subtitles && video.subtitles.length > 0;

    var card = document.createElement('button');
    card.className = 'video-card';
    card.setAttribute('data-video-id', video.id);
    card.innerHTML =
      '<div class="card-top-meta">' +
        '<span>' + escapeHtml(video.folderName) + '</span>' +
        '<span class="badge ' + (video.directPlay ? 'badge-subtle' : 'badge-warn') + '">' + video.ext.replace('.', '').toUpperCase() + '</span>' +
      '</div>' +
      '<div class="card-title">' + escapeHtml(video.title) + '</div>' +
      '<div class="card-footer">' +
        '<div class="card-submeta">' +
          '<span>' + formatBytes(video.size) + '</span>' +
          '<span>' + (prog && prog.position > 5 ? 'Resume ' + formatDuration(prog.position) : (hasSubs ? 'CC available' : 'Direct Play')) + '</span>' +
        '</div>' +
        (pct > 0 ? '<div class="progress-track"><div class="progress-fill" style="width:' + pct + '%"></div></div>' : '') +
      '</div>';

    card.addEventListener('click', function () {
      var canFfmpeg = Boolean(state.info && state.info.ffmpegAvailable);
      var autoHls = !video.directPlay && canFfmpeg;
      openPlayer(video, autoHls);
    });
    els.videoGrid.appendChild(card);
  });
}

function createFilterChip(value, label) {
  var btn = document.createElement('button');
  btn.className = 'chip' + (state.folderFilter === value ? ' active' : '');
  btn.textContent = label;
  btn.addEventListener('click', function () {
    state.folderFilter = value;
    renderLibrary();
  });
  return btn;
}

function renderDashboardInfo() {
  if (!state.info) return;
  var lanUrls = state.info.lanUrls || [];
  var port = state.info.port;
  var ffmpegAvailable = state.info.ffmpegAvailable;
  var activeStreams = state.info.activeStreams || [];
  var maxUsers = state.info.maxUsers;
  var profileCount = state.info.profileCount;
  var tempCount = state.info.tempCount;

  els.ffmpegBadge.textContent = ffmpegAvailable ? 'FFmpeg Ready (HLS Remux Available)' : 'Direct Play Mode (No FFmpeg)';
  els.ffmpegBadge.className = 'badge ' + (ffmpegAvailable ? 'badge-subtle' : 'badge-warn');

  var urls = lanUrls.length ? lanUrls : ['http://localhost:' + port];
  els.lanUrls.innerHTML = '';
  urls.forEach(function (url) {
    var box = document.createElement('div');
    box.className = 'lan-url-box';
    box.innerHTML = '<span class="lan-url-text">' + escapeHtml(url) + '</span>';
    var copyBtn = document.createElement('button');
    copyBtn.className = 'btn btn-ghost';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', function () { copyText(url, copyBtn); });
    box.appendChild(copyBtn);
    els.lanUrls.appendChild(box);
  });

  els.statsRow.innerHTML =
    '<span>Active Streams: <strong>' + activeStreams.length + '</strong></span>' +
    '<span>Profiles: <strong>' + profileCount + ' / ' + maxUsers + '</strong></span>' +
    '<span>Indexed Videos: <strong>' + state.videos.length + '</strong></span>' +
    '<span>Temp Files: <strong>' + tempCount + '</strong></span>';

  els.tunnelRow.classList.toggle('hidden', !state.info.tunnelAvailable);
  if (state.info.tunnelUrl) {
    els.btnTunnelToggle.textContent = 'Stop HTTPS Link';
    els.btnTunnelToggle.className = 'btn btn-danger';
    els.tunnelUrlBox.classList.remove('hidden');
    els.tunnelUrlText.textContent = state.info.tunnelUrl;
  } else {
    els.btnTunnelToggle.textContent = 'Start HTTPS TV Link';
    els.btnTunnelToggle.className = 'btn btn-primary';
    els.tunnelUrlBox.classList.add('hidden');
  }

  var drives = state.info.mountedDrives || [];
  els.mountedDrivesSection.classList.toggle('hidden', drives.length === 0);
  els.mountedDrivesList.innerHTML = '';
  drives.forEach(function (drive) {
    var li = document.createElement('li');
    li.className = 'item-row';
    li.innerHTML = '<span><strong>' + escapeHtml(drive.name) + '</strong> <code class="muted">' + escapeHtml(drive.path) + '</code></span>';
    var browseBtn = document.createElement('button');
    browseBtn.className = 'btn btn-ghost';
    browseBtn.textContent = 'Browse Drive';
    browseBtn.addEventListener('click', function () { openFileBrowser(drive.path); });
    li.appendChild(browseBtn);
    els.mountedDrivesList.appendChild(li);
  });
}

function renderDashboardSources() {
  els.watchedFoldersList.innerHTML = '';
  if (state.watchedFolders.length === 0) {
    els.watchedFoldersList.innerHTML = '<li class="muted">No watched folders yet. Click "+ Browse Laptop" to add one.</li>';
  }
  state.watchedFolders.forEach(function (folder) {
    var li = document.createElement('li');
    li.className = 'item-row';
    li.innerHTML = '<code>' + escapeHtml(folder) + '</code>';
    var rmBtn = document.createElement('button');
    rmBtn.className = 'btn btn-danger';
    rmBtn.textContent = 'Remove';
    rmBtn.addEventListener('click', function () {
      api('/api/library/folders', {
        method: 'POST',
        body: JSON.stringify({ action: 'remove', path: folder }),
      }).then(refreshLibrary);
    });
    li.appendChild(rmBtn);
    els.watchedFoldersList.appendChild(li);
  });

  els.pinnedFilesSection.classList.toggle('hidden', state.pinnedFiles.length === 0);
  els.pinnedFilesList.innerHTML = '';
  state.pinnedFiles.forEach(function (filePath) {
    var li = document.createElement('li');
    li.className = 'item-row';
    li.innerHTML = '<code>' + escapeHtml(filePath) + '</code>';
    var btnGroup = document.createElement('div');
    btnGroup.style.display = 'flex';
    btnGroup.style.gap = '0.4rem';

    var matchingVideo = null;
    for (var i = 0; i < state.videos.length; i++) {
      if (filePath.slice(-state.videos[i].fileName.length) === state.videos[i].fileName) {
        matchingVideo = state.videos[i];
        break;
      }
    }
    if (matchingVideo) {
      var playBtn = document.createElement('button');
      playBtn.className = 'btn btn-primary';
      playBtn.textContent = 'Play';
      playBtn.addEventListener('click', function () {
        var canFfmpeg = Boolean(state.info && state.info.ffmpegAvailable);
        openPlayer(matchingVideo, !matchingVideo.directPlay && canFfmpeg);
      });
      btnGroup.appendChild(playBtn);
    }

    var rmBtn = document.createElement('button');
    rmBtn.className = 'btn btn-danger';
    rmBtn.textContent = 'Unpin';
    rmBtn.addEventListener('click', function () {
      api('/api/library/pin', {
        method: 'POST',
        body: JSON.stringify({ action: 'unpin', path: filePath }),
      }).then(refreshLibrary);
    });
    btnGroup.appendChild(rmBtn);
    li.appendChild(btnGroup);
    els.pinnedFilesList.appendChild(li);
  });
}

function openFileBrowser(targetPath) {
  api('/api/library/browse', {
    method: 'POST',
    body: JSON.stringify({ path: targetPath || undefined }),
  }).then(function (data) {
    state.browseData = data;
    els.browserCurrentPath.textContent = data.currentPath;
    els.btnBrowseUp.disabled = !data.parentPath;

    els.browserRoots.innerHTML = '';
    var homeChip = document.createElement('button');
    homeChip.className = 'chip';
    homeChip.textContent = 'Home';
    homeChip.addEventListener('click', function () { openFileBrowser(); });
    els.browserRoots.appendChild(homeChip);

    var drives = (state.info && state.info.mountedDrives) || [];
    drives.forEach(function (drive) {
      var dChip = document.createElement('button');
      dChip.className = 'chip' + (data.currentPath.indexOf(drive.path) === 0 ? ' active' : '');
      dChip.textContent = 'Drive: ' + drive.name;
      dChip.addEventListener('click', function () { openFileBrowser(drive.path); });
      els.browserRoots.appendChild(dChip);
    });

    els.browserList.innerHTML = '';

    data.directories.forEach(function (dir) {
      var row = document.createElement('div');
      row.className = 'browser-entry';
      var openBtn = document.createElement('button');
      openBtn.className = 'entry-open';
      openBtn.textContent = '📁 ' + dir.name;
      openBtn.addEventListener('click', function () { openFileBrowser(dir.path); });

      var watchBtn = document.createElement('button');
      watchBtn.className = 'btn btn-ghost';
      watchBtn.textContent = '+ Watch Folder';
      watchBtn.addEventListener('click', function () {
        api('/api/library/folders', {
          method: 'POST',
          body: JSON.stringify({ action: 'add', path: dir.path }),
        }).then(function () {
          els.browserModal.classList.add('hidden');
          return refreshLibrary();
        });
      });
      row.appendChild(openBtn);
      row.appendChild(watchBtn);
      els.browserList.appendChild(row);
    });

    data.videos.forEach(function (vid) {
      var row = document.createElement('div');
      row.className = 'browser-entry';
      var label = document.createElement('span');
      label.textContent = '🎬 ' + vid.name + ' (' + formatBytes(vid.size) + ')';
      var pinBtn = document.createElement('button');
      pinBtn.className = 'btn btn-primary';
      pinBtn.textContent = '+ Pin Video';
      pinBtn.addEventListener('click', function () {
        api('/api/library/pin', {
          method: 'POST',
          body: JSON.stringify({ action: 'pin', path: vid.path }),
        }).then(function () {
          els.browserModal.classList.add('hidden');
          return refreshLibrary();
        });
      });
      row.appendChild(label);
      row.appendChild(pinBtn);
      els.browserList.appendChild(row);
    });

    if (data.directories.length === 0 && data.videos.length === 0) {
      els.browserList.innerHTML = '<div class="muted">No subfolders or video files in this directory.</div>';
    }

    els.browserModal.classList.remove('hidden');
  });
}

function findNextEpisode(video) {
  var siblings = state.videos
    .filter(function (v) { return v.folderName === video.folderName; })
    .sort(function (a, b) {
      return a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
    });
  var idx = -1;
  for (var i = 0; i < siblings.length; i++) {
    if (siblings[i].id === video.id) { idx = i; break; }
  }
  return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
}

function destroyHls() {
  if (state.hlsInstance) {
    state.hlsInstance.destroy();
    state.hlsInstance = null;
  }
}

function appendSubtitleTrack(src, label, lang, idx, isDefault) {
  var track = document.createElement('track');
  track.kind = 'subtitles';
  track.label = label;
  track.srclang = lang || 'en';
  track.src = src;
  if (isDefault) track.default = true;
  els.videoEl.appendChild(track);

  var opt = document.createElement('option');
  opt.value = String(idx);
  opt.textContent = 'Subtitles: ' + label;
  els.subtitleSelect.appendChild(opt);
}

function openPlayer(video, forceHls, forceTranscode) {
  state.currentVideo = video;
  state.useHls = Boolean(forceHls || forceTranscode);
  state.forceTranscode = Boolean(forceTranscode);
  destroyHls();

  var canFfmpeg = Boolean(state.info && state.info.ffmpegAvailable);
  els.playerOverlay.classList.remove('hidden');
  els.playerTitle.textContent = video.title;
  els.playerMeta.textContent = video.folderName + ' • ' + formatBytes(video.size) + ' • ' +
    (state.forceTranscode ? 'H.264 Transcode' : (state.useHls ? 'HLS Remux' : 'Direct HTTP Range'));
  els.playerHint.textContent = !video.directPlay && !canFfmpeg
    ? 'Note: MKV/AVI direct play depends on your TV browser codecs. Install FFmpeg for universal HLS remuxing.'
    : 'Shortcuts: Space/Enter Play-Pause • Left/Right ±10s • F Fullscreen • Esc Back';

  els.btnToggleHls.classList.toggle('hidden', !canFfmpeg);
  els.btnToggleHls.textContent = state.useHls ? 'Switch to Direct Play' : 'Use HLS Remux';
  els.btnForceTranscode.classList.toggle('hidden', !canFfmpeg);
  els.btnForceTranscode.textContent = state.forceTranscode ? 'Transcoding H.264 (On)' : 'Force H.264 Transcode';

  var nextEp = findNextEpisode(video);
  els.btnNextEp.classList.toggle('hidden', !nextEp);

  var oldTracks = els.videoEl.querySelectorAll('track');
  for (var t = 0; t < oldTracks.length; t++) {
    oldTracks[t].parentNode.removeChild(oldTracks[t]);
  }
  els.subtitleSelect.innerHTML = '<option value="-1">Subtitles: Off</option>';

  var extSubs = video.subtitles || [];
  var trackCount = 0;
  extSubs.forEach(function (sub, idx) {
    appendSubtitleTrack('/api/subtitle/' + video.id + '/' + sub.index, sub.label, sub.lang, trackCount, idx === 0);
    trackCount++;
  });

  if (extSubs.length > 0) {
    els.subtitleSelect.value = '0';
  }

  // Probe embedded subtitles + codec (auto-switch HEVC / 10-bit to H.264 transcode if needed)
  if (canFfmpeg) {
    api('/api/video/' + video.id + '/details').then(function (details) {
      if (!state.currentVideo || state.currentVideo.id !== video.id) return;

      if (details.needsTranscode && !state.useHls && !state.forceTranscode) {
        openPlayer(video, true, true);
        return;
      }

      var codecLabel = details.videoCodec && details.videoCodec !== 'unknown'
        ? details.videoCodec.toUpperCase() + (details.is10Bit ? ' 10-bit' : '')
        : '';
      if (codecLabel) {
        var modeLabel = (state.forceTranscode || details.needsTranscode)
          ? 'Auto H.264 Transcode'
          : (state.useHls ? 'HLS Remux' : 'Direct Play');
        els.playerMeta.textContent = video.folderName + ' • ' + formatBytes(video.size) + ' • ' + codecLabel + ' • ' + modeLabel;
      }

      var embSubs = details.embeddedSubtitles || [];
      embSubs.forEach(function (esub, eidx) {
        var isFirstOverall = trackCount === 0 && eidx === 0;
        appendSubtitleTrack(
          '/api/embedded-subtitle/' + video.id + '/' + esub.streamIndex,
          esub.label,
          esub.lang,
          trackCount,
          isFirstOverall
        );
        if (isFirstOverall) {
          els.subtitleSelect.value = String(trackCount);
        }
        trackCount++;
      });
    }).catch(function () {});
  }

  var profile = getActiveProfile();
  var profileName = profile ? profile.name : 'TV';
  var streamUrl = '/api/stream/' + video.id + '?profile=' + encodeURIComponent(profileName);
  var hlsUrl = '/api/hls/' + video.id + '/index.m3u8' + (state.forceTranscode ? '?transcode=1' : '');
  var saved = state.progress[video.id];
  var resumeAt = saved && saved.position > 5 && (!saved.duration || saved.position < saved.duration - 15)
    ? saved.position
    : 0;

  if (state.useHls && window.Hls && window.Hls.isSupported()) {
    els.playerHint.textContent = state.forceTranscode
      ? 'Transcoding video to TV-safe 8-bit H.264...'
      : 'Preparing HLS stream (zero video re-encoding)...';
    var hls = new window.Hls({
      maxBufferLength: 45,
      maxMaxBufferLength: 90,
      startPosition: resumeAt > 0 ? resumeAt : 0,
      enableWorker: false,
    });
    hls.loadSource(hlsUrl);
    hls.attachMedia(els.videoEl);
    hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
      els.playerHint.textContent = 'Shortcuts: Space/Enter Play-Pause • Left/Right ±10s • F Fullscreen • Esc Back';
      els.videoEl.play().catch(function () {});
    });
    hls.on(window.Hls.Events.ERROR, function (_ev, data) {
      if (data && data.fatal) {
        els.playerHint.textContent = 'HLS stream error (' + data.details + '). Trying Direct Play fallback...';
        destroyHls();
        els.videoEl.src = streamUrl;
        els.videoEl.play().catch(function () {});
      }
    });
    state.hlsInstance = hls;
  } else if (state.useHls && els.videoEl.canPlayType('application/vnd.apple.mpegurl')) {
    els.videoEl.src = hlsUrl;
    els.videoEl.onloadedmetadata = function () {
      if (resumeAt > 0) els.videoEl.currentTime = resumeAt;
      els.videoEl.play().catch(function () {});
    };
  } else {
    els.videoEl.src = streamUrl;
    els.videoEl.onloadedmetadata = function () {
      if (resumeAt > 0) els.videoEl.currentTime = resumeAt;
      els.videoEl.play().catch(function () {});
    };
  }

  clearInterval(state.progressTimer);
  state.progressTimer = setInterval(saveCurrentProgress, 5000);
  els.btnPlayPause.focus();
}

function saveCurrentProgress() {
  if (!state.currentVideo || !state.activeProfileId) return;
  var pos = els.videoEl.currentTime || 0;
  var dur = els.videoEl.duration || 0;
  if (pos <= 0) return;

  state.progress[state.currentVideo.id] = { position: pos, duration: dur, updatedAt: Date.now() };
  api('/api/progress', {
    method: 'POST',
    body: JSON.stringify({
      profileId: state.activeProfileId,
      videoId: state.currentVideo.id,
      position: pos,
      duration: dur,
    }),
  }).catch(function () {});
}

function closePlayer() {
  saveCurrentProgress();
  clearInterval(state.progressTimer);
  destroyHls();
  els.videoEl.pause();
  els.videoEl.removeAttribute('src');
  els.videoEl.load();
  els.playerOverlay.classList.add('hidden');
  state.currentVideo = null;
  renderLibrary();
}

function uploadTempFile(file) {
  if (!file) return;
  els.uploadStatus.textContent = 'Pushing "' + file.name + '" (0%)...';
  var xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/library/temp-upload?filename=' + encodeURIComponent(file.name));
  xhr.upload.onprogress = function (ev) {
    if (ev.lengthComputable) {
      var pct = Math.round((ev.loaded / ev.total) * 100);
      els.uploadStatus.textContent = 'Pushing "' + file.name + '" (' + pct + '%)...';
    }
  };
  xhr.onload = function () {
    try {
      var data = JSON.parse(xhr.responseText || '{}');
      if (xhr.status < 200 || xhr.status >= 300) {
        throw new Error(data.error || 'Upload failed');
      }
      els.uploadStatus.textContent = 'Ready in TV Mode: ' + file.name + ' (ephemeral temp cache)';
      refreshAll();
    } catch (err) {
      els.uploadStatus.textContent = 'Error: ' + err.message;
    }
  };
  xhr.onerror = function () {
    els.uploadStatus.textContent = 'Error: network failure during push.';
  };
  xhr.send(file);
}

var seekOsdTimer = null;

function seekBy(deltaSeconds) {
  if (!els.videoEl) return;
  var current = Number(els.videoEl.currentTime) || 0;
  var duration = Number(els.videoEl.duration);
  var next = Math.max(0, current + deltaSeconds);
  if (isFinite(duration) && duration > 0) {
    next = Math.min(duration, next);
  }
  els.videoEl.currentTime = next;

  if (els.seekOsd) {
    var sign = deltaSeconds < 0 ? '-' : '+';
    els.seekOsd.textContent = sign + Math.abs(deltaSeconds) + 's  •  ' + formatDuration(next);
    els.seekOsd.classList.remove('hidden');
    clearTimeout(seekOsdTimer);
    seekOsdTimer = setTimeout(function () {
      els.seekOsd.classList.add('hidden');
    }, 850);
  }
}

function handleGridArrowNavigation(e) {
  if (!els.playerOverlay.classList.contains('hidden')) {
    var activeTag = document.activeElement ? document.activeElement.tagName : '';
    var code = e.keyCode || e.which;
    if (e.key === 'Escape' || e.key === 'Backspace' || code === 461) {
      e.preventDefault();
      closePlayer();
    } else if (e.key === ' ' && activeTag !== 'BUTTON' && activeTag !== 'SELECT') {
      e.preventDefault();
      togglePlayPause();
    } else if (e.key === 'k' || e.key === 'K' || e.key === 'MediaPlayPause' || code === 415 || code === 179) {
      e.preventDefault();
      togglePlayPause();
    } else if (
      (e.key === 'ArrowLeft' && activeTag !== 'SELECT' && activeTag !== 'INPUT') ||
      e.key === 'j' || e.key === 'J' || e.key === 'MediaRewind' || code === 412
    ) {
      e.preventDefault();
      seekBy(-10);
    } else if (
      (e.key === 'ArrowRight' && activeTag !== 'SELECT' && activeTag !== 'INPUT') ||
      e.key === 'l' || e.key === 'L' || e.key === 'MediaFastForward' || code === 417
    ) {
      e.preventDefault();
      seekBy(10);
    } else if (e.key && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      toggleFullscreen();
    }
    return;
  }

  if (state.view !== 'tv') return;
  var active = document.activeElement;
  if (!active || !active.classList.contains('video-card')) return;

  var cards = Array.prototype.slice.call(els.videoGrid.querySelectorAll('.video-card'));
  var idx = cards.indexOf(active);
  if (idx === -1) return;

  if (e.key === 'ArrowRight' && idx + 1 < cards.length) {
    e.preventDefault();
    cards[idx + 1].focus();
  } else if (e.key === 'ArrowLeft' && idx - 1 >= 0) {
    e.preventDefault();
    cards[idx - 1].focus();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    var firstRect = cards[0].getBoundingClientRect();
    var cols = 1;
    for (var i = 1; i < cards.length; i++) {
      if (Math.abs(cards[i].getBoundingClientRect().top - firstRect.top) < 10) {
        cols++;
      } else {
        break;
      }
    }
    var target = e.key === 'ArrowDown' ? idx + cols : idx - cols;
    if (target >= 0 && target < cards.length) {
      cards[target].focus();
    }
  }
}

function togglePlayPause() {
  if (els.videoEl.paused) {
    els.videoEl.play().catch(function () {});
  } else {
    els.videoEl.pause();
  }
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    if (els.playerOverlay.requestFullscreen) {
      els.playerOverlay.requestFullscreen().catch(function () {});
    } else if (els.playerOverlay.webkitRequestFullscreen) {
      els.playerOverlay.webkitRequestFullscreen();
    }
  } else if (document.exitFullscreen) {
    document.exitFullscreen().catch(function () {});
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Event Listeners
els.tabTv.addEventListener('click', function () { setView('tv'); });
els.tabDashboard.addEventListener('click', function () { setView('dashboard'); });
els.btnGoDashboard.addEventListener('click', function () { setView('dashboard'); });
els.btnRescan.addEventListener('click', refreshAll);

els.searchInput.addEventListener('input', function (e) {
  state.searchQuery = e.target.value;
  renderLibrary();
});

els.addProfileForm.addEventListener('submit', function (e) {
  e.preventDefault();
  api('/api/profiles', {
    method: 'POST',
    body: JSON.stringify({
      name: els.newProfileName.value,
      pin: els.newProfilePin.value || null,
    }),
  }).then(function () {
    els.newProfileName.value = '';
    els.newProfilePin.value = '';
    return refreshProfiles();
  }).then(function () {
    return refreshInfo();
  }).catch(function (err) {
    alert(err.message);
  });
});

els.btnOpenBrowser.addEventListener('click', function () { openFileBrowser(); });
els.btnTunnelToggle.addEventListener('click', function () {
  var isRunning = Boolean(state.info && state.info.tunnelUrl);
  els.btnTunnelToggle.disabled = true;
  els.btnTunnelToggle.textContent = isRunning ? 'Stopping...' : 'Starting HTTPS link...';
  api(isRunning ? '/api/tunnel/stop' : '/api/tunnel/start', { method: 'POST' })
    .then(refreshInfo)
    .catch(function (err) { alert(err.message); })
    .then(function () { els.btnTunnelToggle.disabled = false; });
});
els.btnCopyTunnel.addEventListener('click', function () {
  if (state.info && state.info.tunnelUrl) {
    copyText(state.info.tunnelUrl, els.btnCopyTunnel);
  }
});

els.alertConfigForm.addEventListener('submit', function (e) {
  e.preventDefault();
  els.alertSaveStatus.textContent = 'Saving alert settings...';
  api('/api/alerts/config', {
    method: 'POST',
    body: JSON.stringify({
      enabled: els.alertEnabled.checked,
      to: els.alertTo.value,
      smtpHost: els.alertSmtpHost.value,
      smtpPort: Number(els.alertSmtpPort.value) || 465,
      smtpUser: els.alertSmtpUser.value,
      smtpPass: els.alertSmtpPass.value || undefined,
    }),
  }).then(function () {
    els.alertSmtpPass.value = '';
    els.alertSaveStatus.textContent = 'Alert settings saved.';
    return refreshAlerts();
  }).catch(function (err) {
    els.alertSaveStatus.textContent = 'Error: ' + err.message;
  });
});

els.btnTestAlert.addEventListener('click', function () {
  els.alertSaveStatus.textContent = 'Sending test alert email...';
  api('/api/alerts/test', { method: 'POST' }).then(function (data) {
    var entry = data.entry || {};
    els.alertSaveStatus.textContent = entry.emailed
      ? 'Test email sent! Check your inbox (and spam folder).'
      : (entry.error ? 'Mail failed: ' + entry.error : 'Alert logged (enable email + enter SMTP credentials to send mail).');
    return refreshAlerts();
  }).catch(function (err) {
    els.alertSaveStatus.textContent = 'Error: ' + err.message;
  });
});

els.btnPullPlug.addEventListener('click', function () {
  api('/api/emergency-stop', { method: 'POST' }).then(function () {
    els.alertSaveStatus.textContent = 'Server stopped. All streams, tunnels, and temp caches wiped.';
    els.btnPullPlug.disabled = true;
  }).catch(function (err) {
    alert(err.message);
  });
});

els.btnCloseBrowser.addEventListener('click', function () { els.browserModal.classList.add('hidden'); });
els.btnBrowseUp.addEventListener('click', function () {
  if (state.browseData && state.browseData.parentPath) {
    openFileBrowser(state.browseData.parentPath);
  }
});
els.btnWatchCurrent.addEventListener('click', function () {
  if (!state.browseData || !state.browseData.currentPath) return;
  api('/api/library/folders', {
    method: 'POST',
    body: JSON.stringify({ action: 'add', path: state.browseData.currentPath }),
  }).then(function () {
    els.browserModal.classList.add('hidden');
    return refreshLibrary();
  });
});

els.btnCancelPin.addEventListener('click', function () { els.pinModal.classList.add('hidden'); });
els.pinForm.addEventListener('submit', function (e) {
  e.preventDefault();
  var id = state.pendingPinProfileId;
  if (!id) return;
  api('/api/profiles/' + id + '/verify', {
    method: 'POST',
    body: JSON.stringify({ pin: els.pinInput.value }),
  }).then(function () {
    els.pinModal.classList.add('hidden');
    state.activeProfileId = id;
    localStorage.setItem('streamtv_profile_id', id);
    renderProfiles();
    return refreshLibrary();
  }).catch(function () {
    els.pinError.textContent = 'Incorrect PIN';
  });
});

els.dropZone.addEventListener('click', function () { els.tempFileInput.click(); });
els.tempFileInput.addEventListener('change', function (e) { uploadTempFile(e.target.files[0]); });
els.dropZone.addEventListener('dragover', function (e) {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});
els.dropZone.addEventListener('dragleave', function () { els.dropZone.classList.remove('dragover'); });
els.dropZone.addEventListener('drop', function (e) {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  if (e.dataTransfer.files[0]) uploadTempFile(e.dataTransfer.files[0]);
});
els.btnClearTemp.addEventListener('click', function () {
  api('/api/library/temp', { method: 'DELETE' }).then(function () {
    els.uploadStatus.textContent = 'Temporary files cleared.';
    return refreshAll();
  });
});

els.btnPlayerBack.addEventListener('click', closePlayer);
els.btnPlayPause.addEventListener('click', togglePlayPause);
els.btnSeekBack.addEventListener('click', function () { seekBy(-10); });
els.btnSeekFwd.addEventListener('click', function () { seekBy(10); });
els.btnStageBack.addEventListener('click', function () { seekBy(-10); });
els.btnStageFwd.addEventListener('click', function () { seekBy(10); });

// Double-tap / double-click left or right half of video for ±10s skip
var lastTapTime = 0;
var lastTapSide = null;
els.videoEl.addEventListener('touchend', function (e) {
  if (!e.changedTouches || !e.changedTouches.length) return;
  var rect = els.videoEl.getBoundingClientRect();
  var x = e.changedTouches[0].clientX - rect.left;
  var side = x < rect.width / 2 ? 'left' : 'right';
  var now = Date.now();
  if (side === lastTapSide && now - lastTapTime < 320) {
    e.preventDefault();
    seekBy(side === 'left' ? -10 : 10);
    lastTapTime = 0;
  } else {
    lastTapTime = now;
    lastTapSide = side;
  }
});
els.videoEl.addEventListener('dblclick', function (e) {
  var rect = els.videoEl.getBoundingClientRect();
  var x = e.clientX - rect.left;
  seekBy(x < rect.width / 2 ? -10 : 10);
});
els.btnFullscreen.addEventListener('click', toggleFullscreen);
els.btnToggleHls.addEventListener('click', function () {
  if (state.currentVideo) openPlayer(state.currentVideo, !state.useHls, false);
});
els.btnForceTranscode.addEventListener('click', function () {
  if (state.currentVideo) openPlayer(state.currentVideo, true, !state.forceTranscode);
});
els.btnNextEp.addEventListener('click', function () {
  if (!state.currentVideo) return;
  var next = findNextEpisode(state.currentVideo);
  if (next) {
    var canFfmpeg = Boolean(state.info && state.info.ffmpegAvailable);
    openPlayer(next, !next.directPlay && canFfmpeg, false);
  }
});

els.subtitleSelect.addEventListener('change', function (e) {
  var chosen = Number(e.target.value);
  var tracks = els.videoEl.textTracks;
  for (var i = 0; i < tracks.length; i++) {
    tracks[i].mode = i === chosen ? 'showing' : 'disabled';
  }
});

els.videoEl.addEventListener('play', function () { els.btnPlayPause.textContent = 'Pause'; });
els.videoEl.addEventListener('pause', function () {
  els.btnPlayPause.textContent = 'Play';
  saveCurrentProgress();
});
els.videoEl.addEventListener('ended', function () {
  saveCurrentProgress();
  var next = state.currentVideo ? findNextEpisode(state.currentVideo) : null;
  if (next) openPlayer(next, state.useHls);
});

document.addEventListener('keydown', handleGridArrowNavigation);

// Initial Boot & Auto-Sync Library every 4s in TV Mode
setView(state.view);
refreshAll();
setInterval(function () {
  if (state.view === 'tv' && !state.currentVideo && els.browserModal.classList.contains('hidden')) {
    refreshLibrary().catch(function () {});
  }
}, 4000);
