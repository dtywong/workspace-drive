import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import mime from 'mime-types'
import sharp from 'sharp'
import yazl from 'yazl'

const run = promisify(execFile)
const failure = (status, message) => Object.assign(new Error(message), { status })
const extension = file => extname(file.sourceName || file.name).slice(1).toLowerCase()
const noPreview = () => failure(415, '無法產生預覽，請下載原始檔案。')

// Keep the disposition valid for Chinese names and for punctuation such as
// quotes and parentheses. Neither the name nor the extension determines a path.
function disposition(name, download) {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
  return (download ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encoded
}

function contentType(file) {
  if (file.kind === 'text') return 'text/plain; charset=utf-8'
  if (file.kind === 'pdf') return 'application/pdf'
  if (file.kind === 'image' && extension(file) === 'jfif') return 'image/jpeg'
  const type = mime.lookup(file.sourceName || file.name)
  if (file.kind === 'image' && /^image\/(?:png|apng|jpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(type)) return type
  if (['video', 'audio'].includes(file.kind) && type && type.startsWith(file.kind + '/')) return type
  return null
}

// Single byte ranges support browser scrubbing, initial sniffing, and resumes.
// Multiple ranges can safely be answered with a full 200 response.
function parseRange(header, size) {
  if (!header || !header.startsWith('bytes=') || header.includes(',')) return null
  const parts = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!parts || !size || !(parts[1] || parts[2])) return false
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
  return start > end ? false : { start, end }
}

export async function serveFile(req, res, file, download = false) {
  const type = contentType(file)
  if (!download && file.kind === 'image' && !type) {
    // Never expose active SVG content under the application's origin.
    const image = await schedule(() => raster(file, 1800))
    res.writeHead(200, { 'Content-Type': 'image/webp', 'Content-Length': image.length, 'Cache-Control': 'private, no-store' })
    res.end(req.method === 'HEAD' ? undefined : image)
    return
  }
  const fd = await open(file.path, 'r')
  try {
    const { size } = await fd.stat()
    const range = parseRange(req.headers.range, size)
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': (!download && type) || 'application/octet-stream',
      'Content-Disposition': disposition(file.name, download || !type),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    }
    if (range === false) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size, 'Content-Length': 0 })
      res.end()
      return
    }
    const { start, end } = range || { start: 0, end: size - 1 }
    headers['Content-Length'] = end - start + 1
    if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
    res.writeHead(range ? 206 : 200, headers)
    if (req.method === 'HEAD' || !size) res.end()
    else await pipeline(fd.createReadStream({ start, end }), res)
  } finally {
    await fd.close()
  }
}

export async function serveZip(req, res, store, folderId) {
  const { items } = store.snapshot()
  const folder = items.find(item => item.id === folderId && item.kind === 'folder')
  if (!folder) throw failure(404, '找不到這個資料夾。')
  const children = new Map()
  for (const item of items) {
    if (!children.has(item.parent)) children.set(item.parent, [])
    children.get(item.parent).push(item)
  }
  const headers = {
    'Content-Type': 'application/zip',
    'Content-Disposition': disposition(folder.name + '.zip', true),
    'Cache-Control': 'private, no-store'
  }
  if (req.method === 'HEAD') {
    res.writeHead(200, headers)
    res.end()
    return
  }
  // Queue only relative, validated path segments. Each lazy reader checks its
  // current source path with the store as late as possible and opens one fd.
  const zip = new yazl.ZipFile()
  let active
  zip.on('error', error => zip.outputStream.destroy(error))
  zip.outputStream.on('close', () => active?.destroy())
  const queue = [[folder, '']]
  const seen = new Set()
  for (const [item, prefix] of queue) {
    if (!item.name || /[\\/:\0]/.test(item.name) || /^\.{1,2}$/.test(item.name) || seen.has(item.id)) {
      throw failure(409, '資料夾結構異常，請重新掃描同步。')
    }
    seen.add(item.id)
    const path = prefix + item.name
    if (Buffer.byteLength(path) >= 65535) throw failure(400, '壓縮檔內的路徑過長。')
    for (const child of children.get(item.id) || []) queue.push([child, path + '/'])
  }
  for (const [item, prefix] of queue) {
    const path = prefix + item.name
    const mtime = new Date(item.mtime)
    if (item.kind === 'folder') zip.addEmptyDirectory(path, { mtime })
    else {
      const compress = !['audio', 'video', 'image'].includes(item.kind)
      zip.addReadStreamLazy(path, { mtime, compress }, cb => {
        try {
          active = createReadStream(store.file(item.id).path)
          active.on('error', error => zip.outputStream.destroy(error))
          cb(null, active)
        } catch (error) { cb(error) }
      })
    }
  }
  res.writeHead(200, headers)
  const completed = pipeline(zip.outputStream, res)
  zip.end()
  await completed
}

// Select the demuxer explicitly. In particular, never interpret a renamed
// playlist as instructions for opening other files or network URLs.
const formats = new Map(Object.entries({
  mp4: 'mov', mov: 'mov', m4v: 'mov', '3gp': 'mov', mkv: 'matroska', webm: 'matroska',
  avi: 'avi', ogv: 'ogg', ogg: 'ogg', mpg: 'mpeg', mpeg: 'mpeg', mts: 'mpegts',
  m2ts: 'mpegts', wmv: 'asf', flv: 'flv', bmp: 'bmp_pipe', ico: 'ico'
}))

async function frame(file, edge) {
  const format = formats.get(extension(file))
  if (!format) throw noPreview()
  const { default: ffmpeg } = await import('@ffmpeg-installer/ffmpeg')
  const { stdout } = await run(ffmpeg.path, [
    '-nostdin', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file,pipe',
    '-f', format, '-i', file.path, '-map', '0:v:0', '-an', '-sn', '-frames:v', '1',
    '-vf', 'scale=' + edge + ':' + edge + ':force_original_aspect_ratio=decrease',
    '-threads', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'
  ], { windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024, encoding: 'buffer' })
  return stdout
}

async function raster(file, edge) {
  try {
    let source = file.path
    if (file.kind === 'video' || ['bmp', 'ico'].includes(extension(file))) {
      source = await frame(file, edge)
    } else if (extension(file) === 'svg') {
      // Decoding SVG without a base filename avoids relative resource loads.
      if (file.size > 8 * 1024 * 1024) throw noPreview()
      source = await readFile(file.path)
    }
    return await sharp(source, { limitInputPixels: 80_000_000 })
      .rotate().resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toBuffer()
  } catch {
    throw noPreview()
  }
}

const pending = new Map()
const waiting = []
let busy = 0

async function schedule(job) {
  if (waiting.length >= 256) throw failure(503, '預覽工作繁忙，請稍後再試。')
  if (busy >= 2) await new Promise(resolve => waiting.push(resolve))
  else busy++
  try {
    return await job()
  } finally {
    if (waiting.length) waiting.shift()()
    else busy--
  }
}

const isVisual = file => ['image', 'video'].includes(file.kind)
const cacheName = file => {
  const key = JSON.stringify([file.id, file.mtime, file.size, file.kind])
  return 'v1-' + createHash('sha256').update(key).digest('hex') + '.webp'
}

async function cacheDir(root) {
  const base = join(root, '.drive-data')
  const dir = join(base, 'thumbs')
  for (const path of [base, dir]) {
    if (!(await lstat(path)).isDirectory()) throw failure(409, '縮圖快取目錄異常。')
  }
  return dir
}

async function cachedImage(file, path) {
  try {
    const stat = await lstat(path)
    if (!stat.isFile()) throw failure(409, '縮圖快取路徑異常。')
    if (stat.size > 0 && stat.size <= 2 * 1024 * 1024) {
      const bytes = await readFile(path)
      if (bytes.toString('ascii', 8, 12) === 'WEBP') return bytes
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const bytes = await schedule(() => raster(file, 384))
  // Publish atomically so a second process never serves a partial image.
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, bytes, { flag: 'wx' })
    await rename(temp, path)
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(temp).catch(() => {})
    // A thumbnail still works if space is too low to save a cached copy.
    if (!['EEXIST', 'ENOSPC', 'EDQUOT'].includes(error.code)) throw error
  }
  return bytes
}

export async function serveThumb(req, res, file, root) {
  if (!isVisual(file)) throw noPreview()
  const name = cacheName(file)
  const headers = { 'Cache-Control': 'private, no-cache', ETag: '"' + name + '"' }
  if (req.headers['if-none-match'] === headers.ETag) {
    res.writeHead(304, headers)
    res.end()
    return
  }
  const path = join(await cacheDir(root), name)
  if (!pending.has(path)) {
    pending.set(path, cachedImage(file, path).finally(() => pending.delete(path)))
  }
  const image = await pending.get(path)
  res.writeHead(200, { ...headers, 'Content-Type': 'image/webp', 'Content-Length': image.length })
  res.end(req.method === 'HEAD' ? undefined : image)
}

export async function cleanThumbs(root, items) {
  const dir = await cacheDir(root)
  const valid = new Set(items.filter(isVisual).map(cacheName))
  let removed = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || valid.has(entry.name)) continue
    const path = join(dir, entry.name)
    const stale = /^v1-[a-f0-9]{64}\.webp$/.test(entry.name)
    const partial = /^v1-[a-f0-9]{64}\.webp\.[a-f0-9-]{36}\.tmp$/.test(entry.name)
    try {
      if (stale || (partial && Date.now() - (await lstat(path)).mtimeMs > 86400000)) {
        await unlink(path)
        removed++
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return removed
}
