import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VIDEO_MIME_TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
};

const DIRECT_PLAY_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.ogv']);
const SUBTITLE_EXTS = new Set(['.vtt', '.srt']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', '__pycache__', '$RECYCLE.BIN', 'System Volume Information']);
const MAX_SCAN_DEPTH = 4;

/**
 * Check whether `targetPath` is equal to or inside `parentPath`.
 * @param {string} parentPath
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isPathInside(parentPath, targetPath) {
  const rel = path.relative(parentPath, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Create a deterministic short ID for a canonical file path.
 * @param {string} realFilePath
 * @returns {string}
 */
export function hashFileId(realFilePath) {
  return crypto.createHash('sha256').update(realFilePath).digest('hex').slice(0, 14);
}

/**
 * Convert raw filename into a clean display title.
 * @param {string} fileName
 * @returns {string}
 */
function formatTitle(fileName) {
  const stem = path.basename(fileName, path.extname(fileName));
  return stem.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim() || fileName;
}

/**
 * Zero-copy media library indexing local folders, mounted drives, pinned files, and temp uploads.
 */
export class MediaLibrary {
  /**
   * @param {{ watchedFolders?: string[], tempUploadsDir?: string, browseRoot?: string, allowedBrowseRoots?: string[] }} [options]
   */
  constructor(options = {}) {
    this.browseRoot = path.resolve(options.browseRoot || os.homedir());
    const extraRoots = options.allowedBrowseRoots || [];
    this.allowedBrowseRoots = [this.browseRoot, ...extraRoots.map((r) => path.resolve(r))];
    this.tempUploadsDir = options.tempUploadsDir ? path.resolve(options.tempUploadsDir) : null;
    /** @type {Set<string>} */
    this.watchedFolders = new Set();
    /** @type {Set<string>} */
    this.pinnedFiles = new Set();
    /** @type {Map<string, object>} */
    this.videoIndex = new Map();

    for (const folder of options.watchedFolders || []) {
      this.addWatchedFolder(folder);
    }
  }

  /**
   * Update allowed browse roots dynamically (e.g., newly mounted Windows/USB drives).
   * @param {string[]} roots
   */
  setExtraBrowseRoots(roots) {
    this.allowedBrowseRoots = [this.browseRoot, ...roots.map((r) => path.resolve(r))];
  }

  /**
   * @param {string} folderPath
   * @returns {string}
   */
  addWatchedFolder(folderPath) {
    const resolved = fs.realpathSync(path.resolve(folderPath));
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw new Error('Selected path is not a directory');
    }
    this.watchedFolders.add(resolved);
    return resolved;
  }

  /**
   * @param {string} folderPath
   */
  removeWatchedFolder(folderPath) {
    const resolved = path.resolve(folderPath);
    this.watchedFolders.delete(resolved);
    try {
      this.watchedFolders.delete(fs.realpathSync(resolved));
    } catch {
      // Folder may already be deleted on disk
    }
  }

  /**
   * @param {string} filePath
   * @returns {string}
   */
  pinFile(filePath) {
    const resolved = fs.realpathSync(path.resolve(filePath));
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw new Error('Selected path is not a file');
    }
    const ext = path.extname(resolved).toLowerCase();
    if (!VIDEO_MIME_TYPES[ext]) {
      throw new Error(`Unsupported video extension: ${ext || '(none)'}`);
    }
    this.pinnedFiles.add(resolved);
    return resolved;
  }

  /**
   * @param {string} filePath
   */
  unpinFile(filePath) {
    const resolved = path.resolve(filePath);
    this.pinnedFiles.delete(resolved);
    try {
      this.pinnedFiles.delete(fs.realpathSync(resolved));
    } catch {
      // File may already be deleted
    }
  }

  /**
   * Rescan all watched folders, pinned files, and temp uploads without copying files.
   */
  scan() {
    /** @type {Map<string, object>} */
    const nextIndex = new Map();

    const registerFile = (filePath, sourceType, rootFolder) => {
      let realPath;
      let stat;
      try {
        realPath = fs.realpathSync(filePath);
        stat = fs.statSync(realPath);
      } catch {
        return;
      }
      if (!stat.isFile()) return;

      const ext = path.extname(realPath).toLowerCase();
      const mimeType = VIDEO_MIME_TYPES[ext];
      if (!mimeType) return;

      const id = hashFileId(realPath);
      if (nextIndex.has(id)) return;

      const dir = path.dirname(realPath);
      const fileName = path.basename(realPath);
      const folderName = rootFolder
        ? path.relative(path.dirname(rootFolder), dir) || path.basename(dir)
        : path.basename(dir);

      const subtitles = this._findMatchingSubtitles(dir, fileName);

      nextIndex.set(id, {
        id,
        title: formatTitle(fileName),
        fileName,
        ext,
        mimeType,
        directPlay: DIRECT_PLAY_EXTS.has(ext),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        sourceType,
        folderName,
        subtitles,
        realPath,
      });
    };

    const scanDir = (dirPath, sourceType, rootFolder, depth = 0) => {
      if (depth > MAX_SCAN_DEPTH) return;
      let entries;
      try {
        entries = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue;
          scanDir(fullPath, sourceType, rootFolder, depth + 1);
        } else if (entry.isFile() || entry.isSymbolicLink()) {
          registerFile(fullPath, sourceType, rootFolder);
        }
      }
    };

    for (const folder of this.watchedFolders) {
      scanDir(folder, 'folder', folder, 0);
    }
    for (const filePath of this.pinnedFiles) {
      registerFile(filePath, 'pinned', null);
    }
    if (this.tempUploadsDir && fs.existsSync(this.tempUploadsDir)) {
      scanDir(this.tempUploadsDir, 'temp', this.tempUploadsDir, 0);
    }

    this.videoIndex = nextIndex;
    return this.listVideos();
  }

  /**
   * Discover .vtt and .srt subtitle files matching a video's filename stem.
   * @param {string} dir
   * @param {string} videoFileName
   */
  _findMatchingSubtitles(dir, videoFileName) {
    const videoStem = path.basename(videoFileName, path.extname(videoFileName)).toLowerCase();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }

    const matches = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!SUBTITLE_EXTS.has(ext)) continue;

      const subStem = path.basename(entry.name, ext).toLowerCase();
      if (subStem === videoStem || subStem.startsWith(`${videoStem}.`)) {
        const langSuffix = subStem.slice(videoStem.length).replace(/^\./, '');
        matches.push({
          index: matches.length,
          label: langSuffix ? langSuffix.toUpperCase() : 'Default',
          lang: langSuffix.slice(0, 2) || 'en',
          ext,
          realPath: path.join(dir, entry.name),
        });
      }
    }
    return matches;
  }

  /**
   * Return client-safe list of indexed videos sorted newest first.
   */
  listVideos() {
    return Array.from(this.videoIndex.values())
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map(({ realPath, subtitles, ...publicFields }) => ({
        ...publicFields,
        subtitles: subtitles.map(({ realPath: _p, ...sub }) => sub),
      }));
  }

  /**
   * Look up a verified video entry by its ID.
   * @param {string} id
   */
  getVideoById(id) {
    return this.videoIndex.get(id) || null;
  }

  /**
   * Safely browse directories within allowed roots (Home + mounted Windows/external drives).
   * @param {string} [targetDir]
   */
  browseDirectory(targetDir) {
    const requested = targetDir ? path.resolve(targetDir) : this.browseRoot;
    const resolvedTarget = fs.realpathSync(requested);

    const matchingRoot = this.allowedBrowseRoots
      .map((root) => {
        try {
          return fs.realpathSync(root);
        } catch {
          return null;
        }
      })
      .find((root) => root && isPathInside(root, resolvedTarget));

    if (!matchingRoot) {
      throw new Error('Access outside allowed home and mounted drive folders is not allowed');
    }

    const entries = fs.readdirSync(resolvedTarget, { withFileTypes: true });
    const directories = [];
    const videos = [];

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('$')) continue;
      const fullPath = path.join(resolvedTarget, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        directories.push({ name: entry.name, path: fullPath });
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (VIDEO_MIME_TYPES[ext]) {
          let size = 0;
          try {
            size = fs.statSync(fullPath).size;
          } catch {
            // ignore stat failures
          }
          videos.push({
            name: entry.name,
            path: fullPath,
            ext,
            size,
            directPlay: DIRECT_PLAY_EXTS.has(ext),
          });
        }
      }
    }

    directories.sort((a, b) => a.name.localeCompare(b.name));
    videos.sort((a, b) => a.name.localeCompare(b.name));

    const parentDir = resolvedTarget === matchingRoot ? null : path.dirname(resolvedTarget);
    return {
      currentPath: resolvedTarget,
      parentPath: parentDir && isPathInside(matchingRoot, parentDir) ? parentDir : null,
      rootPath: matchingRoot,
      directories,
      videos,
    };
  }
}
