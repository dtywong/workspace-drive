import http from 'node:http';
import { spawn } from 'node:child_process';
import { createWriteStream, createReadStream, statfsSync, statSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mime from 'mime-types';
import { Store } from './store.mjs';
import { serveFile, serveZip, serveThumb, cleanThumbs } from './media.mjs';
import { usage, saveUsage } from './usage.mjs';

const app = import.meta.dirname;
const fail = (status, message) => { throw Object.assign(new Error(message), {status}); };
function send(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 16384) fail(413, '請求內容過大。');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  fail(400, '無效的請求內容。');
}
async function upload(req, store, params) {
  const len = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(len) || len < 0) fail(411, '缺少檔案大小。');
  const { bsize, bavail } = statfsSync(store.root);
  if (len + 16 * 1024 ** 2 > bsize * bavail) fail(507, '磁碟空間不足，無法儲存這個檔案。');
  const tmp = join(store.data,'tmp',randomUUID());
  try {
    await pipeline(req, createWriteStream(tmp, {flags:'wx', mode:0o600}));
    return store.upload(params.get('parent') || null, params.get('name'), tmp);
  } finally {
    await unlink(tmp).catch(err => { if (err.code !== 'ENOENT') console.error(err); });
  }
}

async function asset(res, path) {
  let file;
  if (path === '/') file = join(app,'public','index.html');
  else if (path === '/vendor/marked.js') file = join(app,'node_modules/marked/lib/marked.esm.js');
  else if (path === '/vendor/purify.js') file = join(app,'node_modules/dompurify/dist/purify.es.mjs');
  else if (/^\/[a-zA-Z0-9_-]+\.(css|js|svg|webp)$/.test(path)) file = join(app,'public',path.slice(1));
  else if (/^\/fonts\/(noto-sans-tc|inter)\/(index\.css|files\/[a-z0-9-]+\.woff2)$/.test(path)) {
    file = join(app,'node_modules','@fontsource-variable',path.slice(7));
  }
  else if (/^\/pdf\/(build|cmaps|standard_fonts|wasm|iccs)\/[a-zA-Z0-9_.-]+\.(mjs|bcmap|pfb|ttf|wasm|icc)$/.test(path)) {
    file = join(app,'node_modules','pdfjs-dist',path.slice(5));
  } else fail(404,'找不到頁面。');
  const info = statSync(file,{throwIfNoEntry:false});
  if (!info?.isFile()) fail(404,'找不到檔案。');
  res.writeHead(200, {
    'Content-Type': mime.contentType(file) || 'application/octet-stream', 'Content-Length': info.size,
    'Cache-Control': /^\/(pdf|fonts)\//.test(path) ? 'private,max-age=86400' : 'no-cache'
  });
  await pipeline(createReadStream(file), res);
}

export function createServer(root = resolve(app,'../..')) {
  const store = new Store(root);
  let scan = { running:false, done:0, total:0, error:null };
  let current;
  function startScan() {
    if (scan.running) return;
    scan = { running:true, done:0, total:0, error:null };
    current = store.scan(progress => Object.assign(scan, progress)).then(async stats => {
      scan.stats = stats;
      scan.cleaned = await cleanThumbs(root,store.snapshot().items);
    }).catch(err => {
      console.error(err);
      scan.error = err.status ? err.message : '同步失敗，請檢查磁碟後重試。';
    }).finally(() => { scan.running = false; });
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const host = req.headers.host;
    if (!['127.0.0.1','localhost'].some(name => host === name+':'+req.socket.localPort)) fail(403,'僅允許本機存取。');
    const origin = 'http://'+host;
    if (req.headers.origin && req.headers.origin !== origin) fail(403,'請從本機硬碟頁面操作。');
    const url = new URL(req.url,origin);
    const path = url.pathname;
    if (path.startsWith('/api/') && req.headers['sec-fetch-site'] === 'cross-site') fail(403,'拒絕跨網站請求。');
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (path === '/api/state') {
        const state = store.snapshot();
        if (!state.lastScan && !current) startScan();
        return send(res,{...state, usage:usage(store), scan});
      }
      if (path === '/api/progress') return send(res,scan);
      if (path === '/api/ping') return send(res,{app:'workspace-drive'});
      const match = path.match(/^\/api\/(file|download|thumb)\/([a-z0-9-]+)$/);
      if (!match) return asset(res,path);
      const [, op, id] = match;
      if (op === 'download' && store.entry(id).kind === 'folder') return serveZip(req,res,store,id);
      const file = store.file(id);
      if (op === 'thumb') return serveThumb(req,res,file,root);
      return serveFile(req,res,file,op === 'download');
    }
    if (req.method !== 'POST') fail(405,'不支援的操作。');
    if (req.headers.origin !== origin || req.headers['x-drive'] !== '1') fail(403,'請從本機硬碟頁面操作。');
    if (path === '/api/upload') return send(res, await upload(req,store,url.searchParams),201);
    const data = await body(req);
    switch(path) {
      case '/api/scan': startScan(); return send(res,scan,202);
      case '/api/folder': return send(res,store.mkdir(data.parent ?? null, data.name),201);
      case '/api/rename': return send(res,store.rename(data.id,data.name));
      case '/api/move': return send(res,store.move(data.id,data.parent ?? null));
      case '/api/delete':
        if (data.confirmed !== true) fail(400,'請先確認刪除。');
        store.remove(data.id);
        return send(res,{ok:true});
      case '/api/usage': return send(res,saveUsage(store,data));
      case '/api/stop':
        if (data.confirmed !== true) fail(400,'請先確認停止服務。');
        send(res,{ok:true});
        server.close();
        return;
      default: fail(404,'找不到操作。');
    }
  }

  const server = http.createServer({requestTimeout:0,headersTimeout:15000}, (req,res) => {
    handle(req,res).catch(err => {
      if (res.destroyed || req.aborted) return;
      if (res.headersSent) return res.destroy();
      if (!err.status) console.error(err);
      const full = err.code === 'ENOSPC';
      send(res, {error:err.status ? err.message : full ? '磁碟空間不足。' : '操作失敗，請檢查磁碟與檔案權限。'}, err.status || (full ? 507 : 500));
    });
  });
  server.on('close',async () => { await current; store.close(); });
  return server;
}

async function run() {
  const port = 43127;
  const url = 'http://127.0.0.1:'+port;
  const open = () => {
    if (process.argv.includes('--open') && process.platform === 'win32') {
      const child = spawn(join(process.env.SystemRoot,'explorer.exe'),[url+'/'],{stdio:'ignore',windowsHide:true});
      child.on('error',()=>console.log('請開啟 '+url));
      child.unref();
    }
  };
  let alive=false;
  try {
    const response=await fetch(url+'/api/ping',{signal:AbortSignal.timeout(1500),redirect:'error'});
    alive=(await response.json()).app==='workspace-drive';
  } catch {}
  if (process.argv.includes('--stop')) {
    if (!alive) return console.log('本機服務未啟動。');
    const response=await fetch(url+'/api/stop',{
      method:'POST',headers:{Origin:url,'X-Drive':'1'},body:JSON.stringify({confirmed:true}),redirect:'error'
    });
    if (!response.ok) throw Error('無法停止本機服務。');
    return console.log('已停止接收新的連線。');
  }
  if (alive) {
    console.log('雲端硬碟已開啟  '+url);
    return open();
  }
  const server = createServer();
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? '連接埠已使用，請檢查硬碟是否已開啟。' : err.message);
    process.exitCode = 1;
  });
  server.listen(port,'127.0.0.1', () => {
    console.log('雲端硬碟  '+url+'/\n請保留這個視窗。按 Ctrl+C 可停止服務。');
    open();
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
