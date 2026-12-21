import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setImmediate as yieldTurn } from 'node:timers/promises';

const windows = process.platform === 'win32';
const categories = {
  photos: '照片圖片', files: '我的檔案', uploads: '上傳檔案',
  drafts: '文件草稿', generated: '生成媒體', audio: '音訊',
};
const formats = {
  image: 'jpg jpeg jfif png apng gif webp avif heic heif bmp tif tiff svg ico',
  video: 'mp4 m4v mov webm ogv mkv avi mpg mpeg 3gp mts m2ts wmv flv',
  audio: 'mp3 m4a wav flac ogg opus aiff aac wma oga',
  pdf: 'pdf',
  text: 'txt md markdown mdx csv tsv log json yaml yml xml srt vtt ini toml rst js jsx ts tsx css py html htm java c cpp h go rs sh ps1',
};
const kinds = new Map(Object.entries(formats).flatMap(([kind, extensions]) =>
  extensions.split(' ').map(ext => [ext, kind])));
const kindOf = name => kinds.get(path.extname(name).slice(1).toLowerCase()) ?? 'other';
const folded = name => name.normalize('NFC').toLowerCase();
const fileKey = source => windows ? source.toLowerCase() : source;
const modified = stat => Math.trunc(Number(stat.mtimeMs));
const error = (status, message) => Object.assign(new Error(message), { status });

function classify(source, kind) {
  if (/(^|\/)(uploads?|上傳檔案)\//i.test(source)) return 'uploads';
  if (kind === 'audio') return 'audio';
  if (kind === 'video' || /(^|\/)(generated([_ -]?(media|images?))?|imagegen|生成媒體)\//i.test(source)) return 'generated';
  if (kind === 'image') return 'photos';
  if (kind === 'pdf' || /\.(txt|md|markdown|mdx|rtf|docx?|pptx?|xlsx?|od[tsp]|pages|key|numbers|csv|tsv)$/i.test(source)) return 'drafts';
  return 'files';
}

function validateName(value) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!name || name.length > 255 || /[<>:"/\\|?*\x00-\x1f]|\.$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
    throw error(400, '名稱無效，請避開保留字元、結尾句點或過長的名稱。');
  }
  return name;
}

const skippedDirs = new Set([
  'node_modules', '__pycache__', 'cache', 'caches', 'code cache', 'gpucache',
  '$recycle.bin', 'system volume information', 'lost+found',
]);
const skippedFiles = new Set([
  'thumbs.db', 'ehthumbs.db', 'desktop.ini', 'icon\r', 'pagefile.sys', 'swapfile.sys', 'hiberfil.sys',
]);

function excluded(relative) {
  const parts = relative.toLowerCase().split('/');
  const name = parts.pop();
  return name.startsWith('.') || name.startsWith('~$') || skippedFiles.has(name) ||
    /\.(tmp|temp|crdownload|part|swp|cache)$/i.test(name) ||
    parts.some(dir => dir.startsWith('.') || skippedDirs.has(dir)) ||
    (parts[0] === 'outputs' && parts[1] === 'drive');
}

// Node's Dirent does not include the Windows Hidden or System attribute.
// Enumerate once in a child process, pruning junctions before descending.
async function windowsFiles(root) {
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $skip = $env:DRIVE_SKIP_DIRS.Split('|')
    $base = [Environment]::CurrentDirectory
    $app = [IO.Path]::Combine($base, 'outputs', 'drive')
    $dirs = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $dirs.Push([IO.DirectoryInfo]::new($base))
    while ($dirs.Count) {
      foreach ($entry in $dirs.Pop().GetFileSystemInfos()) {
        if ($entry.Name.StartsWith('.') -or ($entry.Attributes -band
          ([IO.FileAttributes]::Hidden -bor [IO.FileAttributes]::System -bor [IO.FileAttributes]::ReparsePoint))) { continue }
        if ($entry -is [IO.DirectoryInfo]) {
          if ($entry.Name -notin $skip -and $entry.FullName -ne $app) { $dirs.Push($entry) }
        } else { [Console]::WriteLine($entry.FullName) }
      }
    }`;
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: root, windowsHide: true, env: { ...process.env, DRIVE_SKIP_DIRS: [...skippedDirs].join('|') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0) {
    console.error(stderr);
    throw error(500, '無法列出工作區檔案，請檢查資料夾權限與 Windows PowerShell。');
  }
  return stdout.split(/\r?\n/).filter(Boolean)
    .map(full => path.relative(root, full).replaceAll('\\', '/')).filter(source => !excluded(source));
}

async function workspaceFiles(root) {
  if (windows) return windowsFiles(root);
  const dirs = [''], files = [];
  while (dirs.length) {
    const dir = dirs.pop();
    for (const entry of await fs.promises.readdir(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir + entry.name;
      if (entry.name.startsWith('.') || rel.toLowerCase() === 'outputs/drive') continue;
      if (entry.isDirectory() && !skippedDirs.has(entry.name.toLowerCase())) dirs.push(rel + '/');
      if (entry.isFile() && !excluded(rel)) files.push(rel);
    }
  }
  return files;
}

// Keep the public snapshot free of source paths and internal filesystem IDs.
function item(row) {
  const { id, parent, name, kind, size, mtime, category, metadata } = row;
  return { id, parent, name, kind, size, mtime, category, metadata: JSON.parse(metadata) };
}

function fileInfo(stat) {
  return { size: Number(stat.size), mtime: modified(stat),
    identity: [stat.dev, stat.ino, stat.birthtimeNs].join(':') };
}

function checkDirectory(target) {
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw error(500, '儲存目錄不安全。');
}

export class Store {
  constructor(root) {
    this.root = fs.realpathSync.native(root);
    this.data = path.join(this.root, '.drive-data');
    for (const dir of ['', 'files', 'tmp', 'thumbs']) {
      const target = path.join(this.data, dir);
      if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true, mode: 0o700 });
      checkDirectory(target);
    }
    const filename = path.join(this.data, 'index.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      if (fs.lstatSync(filename + suffix, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw error(500, '索引路徑不安全。');
      }
    }
    this.db = new DatabaseSync(filename, { timeout: 5000 });
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY, parent TEXT REFERENCES entries(id) ON DELETE CASCADE,
        name TEXT NOT NULL, folded TEXT NOT NULL, kind TEXT NOT NULL,
        size INTEGER NOT NULL, mtime INTEGER NOT NULL, category TEXT,
        metadata TEXT NOT NULL DEFAULT '{}', missing INTEGER NOT NULL DEFAULT 0,
        source TEXT, sourceKey TEXT UNIQUE, identity TEXT, uploaded INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX IF NOT EXISTS names ON entries(COALESCE(parent, ''), folded);
      CREATE INDEX IF NOT EXISTS children ON entries(parent);
      CREATE TABLE IF NOT EXISTS tombstones (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, sourceKey TEXT, identity TEXT,
        deletedAt INTEGER NOT NULL, source TEXT, uploaded INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scanLock (id INTEGER PRIMARY KEY, owner TEXT, until INTEGER);
    `);
    this.sql = this.db.createTagStore();
    this.write(() => {
      if (this.getSetting('initialized')) return;
      for (const id of Object.keys(categories)) this.ensureCategory(id);
      this.setSetting('initialized', true);
    });
  }

  close() {
    this.sql.clear();
    this.db.close();
  }

  write(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getSetting(key) {
    const row = this.sql.get`SELECT value FROM settings WHERE key = ${key}`;
    return row ? JSON.parse(row.value) : null;
  }

  setSetting(key, obj) {
    this.sql.run`INSERT INTO settings(key,value) VALUES(${key},${JSON.stringify(obj)})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`;
  }

  snapshot() {
    const { bsize, blocks, bfree, bavail } = fs.statfsSync(this.root);
    const disk = { total: blocks * bsize, used: (blocks - bfree) * bsize, free: bavail * bsize };
    const items = this.sql.all`SELECT * FROM entries WHERE missing = 0 ORDER BY rowid`.map(item);
    const folders = new Map();
    for (const entry of items) {
      if (entry.kind === 'folder') {
        entry.count = 0;
        folders.set(entry.id, entry);
      }
    }
    for (const entry of items) {
      let folder = folders.get(entry.parent);
      if (folder) folder.count++;
      if (entry.kind === 'folder') continue;
      while (folder) {
        folder.size += entry.size;
        folder = folders.get(folder.parent);
      }
    }
    return { items, disk, lastScan: this.getSetting('lastScan') };
  }

  entry(id) {
    const row = typeof id === 'string' && this.sql.get`SELECT * FROM entries WHERE id=${id} AND missing=0`;
    if (!row) throw error(404, '找不到這個項目，請重新整理清單。');
    return row;
  }

  checkParent(id) {
    if (id !== null && this.entry(id).kind !== 'folder') throw error(400, '請選擇資料夾。');
  }

  touch(parent) {
    if (parent !== null) this.sql.run`UPDATE entries SET mtime=${Date.now()} WHERE id=${parent}`;
  }

  available(parent, name, auto = false, own = '') {
    const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
    let candidate = name, number = 0;
    while (this.sql.get`SELECT id FROM entries WHERE COALESCE(parent,'')=${parent ?? ''}
      AND folded=${folded(candidate)} AND id<>${own}`) {
      if (!auto) throw error(409, '此位置已有同名項目，請使用其他名稱。');
      const suffix = ' (' + ++number + ')' + ext;
      candidate = stem.slice(0, Math.max(1, 255 - suffix.length)) + suffix;
    }
    return candidate;
  }

  ensureCategory(id) {
    if (!this.sql.get`SELECT id FROM entries WHERE id=${id}`) {
      this.addFolder(null, this.available(null, categories[id], true), id, id);
    }
    return id;
  }

  addFolder(parent, name, id = randomUUID(), category = null) {
    this.sql.run`INSERT INTO entries(id,parent,name,folded,kind,size,mtime,category)
      VALUES(${id},${parent},${name},${folded(name)},'folder',0,${Date.now()},${category})`;
    this.touch(parent);
    return item(this.entry(id));
  }

  mkdir(parent, name) {
    return this.write(() => {
      this.checkParent(parent);
      return this.addFolder(parent, this.available(parent, validateName(name)));
    });
  }

  rename(id, value) {
    return this.write(() => {
      const { parent } = this.entry(id);
      const name = this.available(parent, validateName(value), false, id);
      this.sql.run`UPDATE entries SET name=${name}, folded=${folded(name)} WHERE id=${id}`;
      this.touch(parent);
      return item(this.entry(id));
    });
  }

  move(id, parent) {
    return this.write(() => {
      const old = this.entry(id);
      this.checkParent(parent);
      let cursor = parent;
      while (cursor !== null) {
        if (cursor === id) throw error(400, '無法將資料夾移入自己或自己的子資料夾。');
        cursor = this.entry(cursor).parent;
      }
      this.available(parent, old.name, false, id);
      this.sql.run`UPDATE entries SET parent=${parent} WHERE id=${id}`;
      this.touch(old.parent);
      this.touch(parent);
      return item(this.entry(id));
    });
  }

  // Deletion only affects the virtual tree. Retain paths of imported sources
  // and opaque uploads in the same transaction as the recursive removal.
  remove(id) {
    this.write(() => {
      const { parent } = this.entry(id);
      this.sql.run`WITH RECURSIVE tree(id) AS (
        SELECT ${id} UNION ALL SELECT e.id FROM entries e JOIN tree t ON e.parent=t.id
      ) INSERT OR REPLACE INTO tombstones(id,name,sourceKey,identity,deletedAt,source,uploaded)
          SELECT id,name,sourceKey,identity,${Date.now()},source,uploaded FROM entries WHERE id IN tree`;
      this.sql.run`DELETE FROM entries WHERE id=${id}`;
      this.touch(parent);
    });
  }

  // Resolve from the stored path only. Reject replaced directories, symlinks,
  // and paths which Windows could reinterpret as a drive or alternate stream.
  inspect(source, uploaded) {
    if (!source || (!uploaded && excluded(source)) ||
        (uploaded && !/^\.drive-data\/files\/[a-f0-9-]{36}$/.test(source))) return null;
    let current = this.root, stat;
    for (const part of source.split('/')) {
      if (!part || part === '.' || part === '..' || (windows && /[\\:]/.test(part))) return null;
      current = path.join(current, part);
      stat = fs.lstatSync(current, { bigint: true, throwIfNoEntry: false });
      if (!stat || stat.isSymbolicLink()) return null;
    }
    if (!stat.isFile()) return null;
    return { path: current, ...fileInfo(stat) };
  }

  file(id) {
    const row = this.entry(id);
    if (row.kind === 'folder') throw error(400, '請選擇檔案。');
    const info = this.inspect(row.source, row.uploaded);
    if (!info) throw error(404, '找不到原始檔案，請重新掃描同步。');
    return { id, path: info.path, name: row.name, kind: row.kind, size: info.size,
      mtime: info.mtime, sourceName: JSON.parse(row.metadata).originalName };
  }

  addFile(id, parent, originalName, source, info, category, uploaded) {
    const name = this.available(parent, originalName, true);
    const metadata = JSON.stringify({ originalName, importedAt: Date.now(), uploaded });
    this.sql.run`INSERT INTO entries(id,parent,name,folded,kind,size,mtime,category,
      metadata,source,sourceKey,identity,uploaded)
      VALUES(${id},${parent},${name},${folded(name)},${kindOf(originalName)},${info.size},
        ${info.mtime},${category},${metadata},${source},${fileKey(source)},${info.identity},${Number(uploaded)})`;
    this.touch(parent);
    return item(this.entry(id));
  }

  upload(parent, value, tmpPath) {
    const name = validateName(value);
    checkDirectory(this.data);
    checkDirectory(path.join(this.data, 'files'));
    checkDirectory(path.join(this.data, 'tmp'));
    if (path.dirname(path.resolve(tmpPath)) !== path.join(this.data, 'tmp')) throw error(400, '上傳暫存檔無效。');
    const stat = fs.lstatSync(tmpPath, { bigint: true });
    if (!stat.isFile()) throw error(400, '上傳暫存檔無效。');
    const id = randomUUID(), source = '.drive-data/files/' + id;
    const destination = path.join(this.root, source);
    let moved = false;
    try {
      return this.write(() => {
        this.checkParent(parent);
        const entry = this.addFile(id, parent, name, source, fileInfo(stat), 'uploads', true);
        fs.renameSync(tmpPath, destination);
        moved = true;
        return entry;
      });
    } catch (cause) {
      // A failed COMMIT must not leave an unindexed upload in permanent storage.
      if (moved) fs.renameSync(destination, tmpPath);
      throw cause;
    }
  }

  async scan(progress = () => {}) {
    // A renewable lease makes CLI and HTTP scans mutually exclusive without
    // blocking users' edits during enumeration or after a crashed process.
    const owner = randomUUID(), expiration = () => Date.now() + 120_000;
    const acquired = this.sql.run`INSERT INTO scanLock(id,owner,until) VALUES(1,${owner},${expiration()})
      ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,until=excluded.until
      WHERE scanLock.until < ${Date.now()}`;
    if (!acquired.changes) throw error(409, '正在同步，請稍後再試。');
    const timer = setInterval(() => {
      try { this.sql.run`UPDATE scanLock SET until=${expiration()} WHERE owner=${owner}`; }
      catch { /* Ownership is checked again inside the commit. */ }
    }, 30_000);
    try {
      progress({ done: 0, total: 0 });
      const files = await workspaceFiles(this.root);
      const uploads = this.sql.all`SELECT source FROM entries WHERE uploaded=1`;
      const total = files.length + uploads.length;
      progress({ done: 0, total });
      const records = new Map();
      for (let i = 0; i < total; i++) {
        const uploaded = i >= files.length;
        const source = uploaded ? uploads[i - files.length].source : files[i];
        const info = this.inspect(source, uploaded);
        if (info) records.set(fileKey(source), { ...info, source, uploaded });
        if ((i + 1) % 100 === 0) {
          progress({ done: i + 1, total });
          await yieldTurn();
        }
      }
      const stats = this.write(() => {
        if (!this.sql.get`SELECT owner FROM scanLock WHERE owner=${owner}`) {
          throw error(409, '同步已逾時，請再試一次。');
        }
        return this.reconcile(records, new Set(uploads.map(e => e.source)));
      });
      progress({ done: total, total });
      return stats;
    } finally {
      clearInterval(timer);
      this.sql.run`DELETE FROM scanLock WHERE owner=${owner}`;
    }
  }

  reconcile(records, checkedUploads) {
    const stats = { added: 0, missing: 0, newlyMissing: 0, changed: 0, restored: 0, scanned: records.size };
    const ignored = new Set(), ignoredIds = new Set();
    for (const row of this.sql.all`SELECT sourceKey,identity FROM tombstones WHERE sourceKey IS NOT NULL`) {
      ignored.add(row.sourceKey);
      ignoredIds.add(row.identity);
    }
    for (const row of this.sql.all`SELECT * FROM entries WHERE source IS NOT NULL`) {
      if (row.uploaded && !checkedUploads.has(row.source)) continue;
      const info = records.get(row.sourceKey);
      records.delete(row.sourceKey);
      if (!info) {
        stats.missing++;
        if (!row.missing) {
          stats.newlyMissing++;
          this.sql.run`UPDATE entries SET missing=1 WHERE id=${row.id}`;
        }
      } else if (row.missing || row.size !== info.size || row.mtime !== info.mtime ||
                 row.identity !== info.identity || row.source !== info.source) {
        if (row.missing) stats.restored++;
        else stats.changed++;
        this.sql.run`UPDATE entries SET missing=0, size=${info.size}, mtime=${info.mtime},
          identity=${info.identity}, source=${info.source} WHERE id=${row.id}`;
      }
    }
    for (const [key, info] of records) {
      if (info.uploaded || ignored.has(key) || ignoredIds.has(info.identity)) continue;
      const name = path.basename(info.source);
      const category = classify(info.source, kindOf(name));
      this.addFile(randomUUID(), this.ensureCategory(category), name, info.source, info, category, false);
      stats.added++;
    }
    this.setSetting('lastScan', Date.now());
    return stats;
  }
}
