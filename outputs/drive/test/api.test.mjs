// Run from the workspace with node --test outputs/drive/test/api.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

// Exercise a real process restart. Windows may hold SQLite file handles until
// Node finalizes prepared statements, so wait for process exit before cleanup.
const serverModule = new URL('../server.mjs', import.meta.url).href
const bootstrap = `
  const { createServer } = await import(process.argv[2])
  const server = createServer(process.argv[1])
  process.on('disconnect', () => server.close())
  server.listen(0, '127.0.0.1', () => process.send(server.address().port))
`

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

async function fixture(t) {
  const tests = await realpath(import.meta.dirname)
  const root = await mkdtemp(join(tests, 'api-'))
  let server, origin, exited
  async function stop() {
    if (!server) return
    if (server.connected) server.disconnect()
    const [code] = await exited
    server = null
    assert.equal(code, 0, 'Server process exited abnormally')
  }
  t.after(async () => {
    await stop()
    const target = await realpath(root)
    assert.equal(dirname(target), tests)
    assert.match(basename(target), /^api-[A-Za-z0-9]{6}$/)
    await rm(target, { recursive: true, maxRetries: 4 })
  })
  async function start() {
    await stop()
    server = spawn(process.execPath, ['--input-type=module', '-e', bootstrap, root, serverModule], {
      windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc']
    })
    exited = once(server, 'exit')
    const [port] = await Promise.race([once(server, 'message'), exited.then(() => [])])
    assert.ok(port, 'Server quit before listening')
    origin = 'http://127.0.0.1:' + port
  }
  const request = (path, options = {}) => fetch(origin + '/api/' + path, {
    signal: AbortSignal.timeout(15000), ...options
  })
  async function ok(path, options) {
    const res = await request(path, options)
    if (!res.ok) assert.fail(path + ' returned ' + res.status + ' ' + await res.text())
    return res
  }
  const state = async () => (await ok('state')).json()
  const headers = () => ({ Origin: origin, 'X-Drive': '1' })
  const json = data => ({
    method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  })
  const post = async (path, data = {}) => (await ok(path, json(data))).text()
  const upload = async (name, data, parent) => {
    const query = new URLSearchParams({ name })
    if (parent) query.set('parent', parent)
    return (await ok('upload?' + query, {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/octet-stream' }, body: data
    })).text()
  }
  async function deny(path, options) {
    const res = await request(path, options)
    const detail = await res.text()
    assert.ok(res.status >= 400 && res.status < 500, path + ': ' + res.status + ' ' + detail.slice(0, 120))
  }
  async function sync(initial = false) {
    if (!initial) await post('scan')
    const deadline = Date.now() + 30000
    do {
      const current = await state()
      assert.ok(!current.scan.error, String(current.scan.error))
      if (!current.scan.running && current.lastScan) return current
      await sleep(100)
    } while (Date.now() < deadline)
    assert.fail('Scan did not finish')
  }
  const find = async name => {
    const matches = (await state()).items.filter(item => item.name === name)
    assert.equal(matches.length, 1, 'Expected a single item named ' + name)
    return matches[0]
  }
  return { root, start, state, ok, json, post, upload, deny, sync, find }
}

test('First scan, exclusions, file previews and persistent tombstones', async t => {
  const { root, start, sync, find, ok, post, deny } = await fixture(t)
  const name = '手稿 🌊.md'
  const body = '# 測試\n**保留原始內容**'
  for (const folder of ['node_modules', '.hidden', 'outputs/drive', '資料']) {
    await mkdir(join(root, folder), { recursive: true })
    await writeFile(join(root, folder, folder === '資料' ? name : 'ignore.txt'), body)
  }
  await writeFile(join(root, '.private'), 'hidden')
  await writeFile(join(root, '圖片.png'), png)
  await start()
  const { items, disk } = await sync(true)
  const fs = await statfs(root)
  assert.equal(disk.total, fs.bsize * fs.blocks)
  // Some volumes reserve free blocks for privileged users.
  assert.ok(disk.used >= 0 && disk.free >= 0 && disk.used + disk.free <= disk.total)
  if (fs.bavail === fs.bfree) assert.equal(disk.used + disk.free, disk.total)
  assert.deepEqual(items.filter(i => i.kind !== 'folder').map(i => i.name).sort(), [name, '圖片.png'].sort())
  const doc = await find(name)
  assert.equal(doc.kind, 'text')
  assert.equal(doc.size, Buffer.byteLength(body))
  assert.equal(doc.parent, (await find('文件草稿')).id)
  const photo = await find('圖片.png')
  assert.equal(photo.parent, (await find('照片圖片')).id)
  const preview = await ok('file/' + doc.id)
  assert.match(preview.headers.get('content-type'), /^text\/plain/)
  assert.equal(await preview.text(), body)
  const thumb = await ok('thumb/' + photo.id)
  assert.match(thumb.headers.get('content-type'), /^image\//)
  assert.ok((await thumb.arrayBuffer()).byteLength > 0)
  await post('delete', { id: doc.id, confirmed: true })
  await deny('download/' + doc.id)
  assert.equal(await readFile(join(root, '資料', name), 'utf8'), body)
  await writeFile(join(root, '新檔案.txt'), '同步')
  await start()
  const refreshed = await sync()
  assert.ok(!refreshed.items.some(i => i.name === name || i.id === doc.id))
  assert.equal((await find('新檔案.txt')).kind, 'text')
  assert.equal((await find('圖片.png')).id, photo.id)
})

test('Upload collisions, nested folders, streaming, ZIP and manual usage survive restart', async t => {
  const { start, sync, state, find, ok, post, upload, deny, json } = await fixture(t)
  await start()
  await sync(true)
  await upload('筆記.txt', '一')
  await upload('筆記.txt', '二')
  const original = await find('筆記.txt')
  assert.equal(original.parent, null)
  assert.equal(await (await ok('download/' + original.id)).text(), '一')
  const copy = await find('筆記 (1).txt')
  await deny('rename', json({ id: copy.id, name: original.name }))
  await post('folder', { name: '工作', parent: null })
  const top = await find('工作')
  await post('folder', { name: '收件', parent: top.id })
  const nested = await find('收件')
  await deny('move', json({ id: top.id, parent: nested.id }))
  await post('move', { id: copy.id, parent: nested.id })
  await post('rename', { id: copy.id, name: '記錄.txt' })
  await upload('片段.mp4', Buffer.from('0123456789'), nested.id)
  const usage = { plan: '測試方案', weekly: 35, resetAt: Date.now() + 86400000, extra: 25, remaining: 12345 }
  await post('usage', usage)
  await start()
  const { usage: saved } = await sync()
  for (const key of Object.keys(usage)) assert.equal(saved[key], usage[key], key)
  assert.ok(saved.updatedAt > 0)
  assert.equal((await find('收件')).count, 2)
  assert.equal((await find('記錄.txt')).parent, nested.id)
  const file = await ok('download/' + copy.id)
  assert.match(file.headers.get('content-disposition'), /^attachment/)
  assert.equal(await file.text(), '二')
  const video = await find('片段.mp4')
  const range = await ok('file/' + video.id, { headers: { Range: 'bytes=2-5' } })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 2-5/10')
  assert.equal(await range.text(), '2345')
  const zip = await ok('download/' + top.id)
  assert.equal(zip.headers.get('content-type'), 'application/zip')
  assert.ok(Buffer.from(await zip.arrayBuffer()).includes(Buffer.from('工作/收件/記錄.txt')))
  await post('delete', { id: top.id, confirmed: true })
  await sync()
  assert.deepEqual((await state()).items.filter(i => i.kind !== 'folder').map(i => i.id), [original.id])
})

test('Invalid input and cross-origin requests cannot modify indexed data', async t => {
  const { start, sync, state, find, deny, json, upload } = await fixture(t)
  await start()
  await sync(true)
  await upload('保留.txt', '保留')
  const { id } = await find('保留.txt')
  await deny('delete', json({ id }))
  const forged = json({ id, confirmed: true })
  forged.headers.Origin = 'https://example.invalid'
  await deny('delete', forged)
  const noHeader = json({ id, confirmed: true })
  delete noHeader.headers['X-Drive']
  await deny('delete', noHeader)
  for (const name of ['', '..', '../outside', 'dir\\file']) {
    await deny('rename', json({ id, name }))
  }
  const badUpload = json({})
  badUpload.headers['Content-Type'] = 'application/octet-stream'
  await deny('upload?name=..%2Foutside.txt', badUpload)
  await deny('folder', json({ parent: id, name: '無效' }))
  await deny('usage', json({ plan: '測試', weekly: 101, resetAt: Date.now(), extra: 0, remaining: 0 }))
  await deny('file/..%2F.private')
  assert.equal((await find('保留.txt')).id, id)
  assert.equal((await state()).items.filter(i => i.kind !== 'folder').length, 1)
})

