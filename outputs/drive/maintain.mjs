import { resolve } from 'node:path';
import { readdirSync } from 'node:fs';
import { Store } from './store.mjs';
import { cleanThumbs } from './media.mjs';
import { usage, importWeekly } from './usage.mjs';

const store = new Store(resolve(import.meta.dirname,'../..'));
const warnings = [];
try {
  if (process.argv.includes('--usage-json')) {
    try {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      const bucket = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
      importWeekly(store,bucket);
    } catch {
      warnings.push('無法驗證 Codex 每週用量，已保留舊值與時間。');
    }
  }
  const result = {usageUpdatedAt:usage(store).updatedAt};
  if (!process.argv.includes('--usage-only')) {
    const check = store.db.prepare('PRAGMA quick_check').get();
    if (check.quick_check !== 'ok' || store.db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('SQLite 完整性檢查未通過。');
    }
    const stats = await store.scan();
    const {disk,items,lastScan} = store.snapshot();
    const cleaned = await cleanThumbs(store.root,items);
    // Retained uploads are intentional. Only flag blobs missing from both
    // tables, never re-import or remove them automatically.
    const files = readdirSync(resolve(store.data,'files'),{withFileTypes:true});
    const tracked = new Set(store.db.prepare(`
      SELECT source FROM entries WHERE uploaded=1
      UNION SELECT source FROM tombstones WHERE uploaded=1
    `).all().map(row=>row.source));
    const untracked = files.filter(f=>f.isFile()&&!tracked.has('.drive-data/files/'+f.name)).length;
    const driveBytes = items.reduce((sum,file) => sum + (file.kind === 'folder' ? 0 : file.size),0);
    Object.assign(result,{lastScan,disk,driveBytes,stats,cleaned,untracked});
    if (untracked) warnings.push('有 '+untracked+' 個未登記的上傳檔，未變更原始內容。');
    if (disk.free < Math.max(10e9,disk.total * 0.05)) warnings.push('可用空間偏低，剩餘 '+(disk.free/1e9).toFixed(2)+' GB。');
    if (stats.newlyMissing) warnings.push('有 '+stats.newlyMissing+' 個檔案無法找到，已保留索引記錄。');
    store.setSetting('maintenance',result);
  }
  console.log(JSON.stringify({...result,warnings}));
  if (warnings.length) process.exitCode = 2;
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally { store.close(); }
