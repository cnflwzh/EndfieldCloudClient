import { app, dialog, net, shell, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, open, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homepage, version } from '../../package.json'
import type { ClientConfig } from '../shared'

const releases = homepage + '/releases'
const endpoint = 'https://api.github.com/repos/cnflwzh/EndfieldCloudClient/releases?per_page=100'
const tagPattern = /^v\d{1,8}\.\d{1,8}\.\d{1,8}(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const current = 'v' + version

interface Asset {
  name: string
  size: number
  digest: string
  state: string
  browser_download_url: string
}
interface Release {
  tag_name: string
  prerelease: boolean
  draft: boolean
  body: string | null
  assets: Asset[]
}

// Compare numeric identifiers numerically, including the suffix in rc.10.
function compare(a: string, b: string): number {
  const [coreA, preA] = a.slice(1).split(/-(.*)/)
  const [coreB, preB] = b.slice(1).split(/-(.*)/)
  const left = coreA.split('.'), right = coreB.split('.')
  for (let i = 0; i < 3; i++) {
    const diff = Number(left[i]) - Number(right[i])
    if (diff) return diff
  }
  if (!preA || !preB) return Number(!!preB) - Number(!!preA)
  const x = preA.split('.'), y = preB.split('.')
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue
    const numericX = /^\d+$/.test(x[i]), numericY = /^\d+$/.test(y[i])
    if (numericX !== numericY) return numericX ? -1 : 1
    if (numericX && x[i].length !== y[i].length) return x[i].length - y[i].length
    return x[i] < y[i] ? -1 : 1
  }
  return x.length - y.length
}

async function published(signal: AbortSignal): Promise<Release[]> {
  const response = await net.fetch(endpoint, {
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  })
  if (!response.ok) throw Error('GitHub ' + response.status)
  const rows: unknown = await response.json()
  if (!Array.isArray(rows)) throw Error('GitHub 返回了无效的版本列表')
  return rows.filter((r): r is Release => r?.draft === false && typeof r.prerelease === 'boolean' &&
    typeof r.tag_name === 'string' && r.tag_name.length <= 80 && tagPattern.test(r.tag_name) &&
    Array.isArray(r.assets)).sort((a, b) => compare(b.tag_name, a.tag_name))
}

function stable(release: Release) {
  return !release.prerelease && !release.tag_name.includes('-')
}

function installer(release: Release) {
  if (process.platform !== 'win32' || process.arch !== 'x64') return
  const name = 'EndfieldCloudClient-' + release.tag_name.slice(1) + '-Windows-x64-Setup.exe'
  const url = releases + '/download/' + release.tag_name + '/' + name
  return release.assets.find(asset => asset?.name === name && asset.browser_download_url === url &&
    asset.state === 'uploaded' && Number.isSafeInteger(asset.size) && asset.size > 0 &&
    asset.size <= 512 * 1024 * 1024 && /^sha256:[a-f0-9]{64}$/.test(asset.digest))
}

async function verify(path: string, expected: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if ('sha256:' + hash.digest('hex') !== expected) throw Error('SHA-256 校验失败')
}

// A fresh directory prevents collisions with previously downloaded installers.
// Only publish the executable name once the saved bytes have been verified.
async function download(win: BrowserWindow, asset: Asset, signal: AbortSignal) {
  const dir = await mkdtemp(join(app.getPath('downloads'), 'EndfieldCloudClient-'))
  const path = join(dir, asset.name)
  const partial = path + '.part'
  const transfer = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)])
  try {
    const response = await net.fetch(asset.browser_download_url, { signal: transfer, credentials: 'omit' })
    if (!response.ok || !response.body) throw Error('未收到完整下载响应')
    const reader = response.body.getReader()
    let total = 0
    let progress = -1
    const file = await open(partial, 'wx')
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        total += chunk.value.byteLength
        if (total > asset.size) throw Error('文件大小超出发布记录')
        await file.writeFile(chunk.value)
        const percent = Math.floor(total / asset.size * 100)
        if (progress !== percent && !win.isDestroyed()) win.setProgressBar(percent / 100)
        progress = percent
      }
    } finally {
      await file.close()
      await reader.cancel().catch(() => {})
    }
    if (total !== asset.size) throw Error('文件未下载完整')
    await verify(partial, asset.digest)
    transfer.throwIfAborted()
    // Preserve Windows Internet-zone warnings on a file written by Node.
    await writeFile(partial + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=' + asset.browser_download_url + '\r\n')
    await rename(partial, path)
    return path
  } catch (error) {
    await unlink(partial).catch(() => {})
    await rmdir(dir).catch(() => {})
    throw error
  } finally {
    if (!win.isDestroyed()) win.setProgressBar(-1)
  }
}

/**
 * Attach one startup metadata check and return the local settings command handler.
 * No renderer-supplied URL, filename or digest is accepted. Only an explicit
 * download command can ask for installation. Errors return a user-facing status.
 */
export function createUpdates(win: BrowserWindow, getConfig: () => ClientConfig,
  streaming: () => boolean, notify: (text: string) => void) {
  const skipFile = join(app.getPath('userData'), 'skipped-release.txt')
  const closed = new AbortController()
  let busy = false
  async function run(command: string, automatic: boolean): Promise<string> {
    if (busy) return '更新操作正在进行中'
    if (closed.signal.aborted) return ''
    busy = true
    try {
      if (command === 'releases') {
        await shell.openExternal(releases)
        return '已打开 GitHub 发布页'
      }
      if (!['check', 'skip', 'download', 'rollback'].includes(command)) return '未知更新操作'
      const list = await published(closed.signal)
      if (closed.signal.aborted) return ''
      if (command === 'rollback') {
        const previous = list.find(r => stable(r) && compare(r.tag_name, current) < 0)
        if (!previous) return '没有找到更早的稳定版'
        await shell.openExternal(releases + '/tag/' + previous.tag_name)
        return '已打开 ' + previous.tag_name + ' 发布页，回退前请备份配置'
      }
      const latest = list.find(r => getConfig().updateChannel === 'preview' || stable(r))
      if (!latest) return '所选渠道暂无可用版本'
      const tag = latest.tag_name
      if (compare(tag, current) <= 0) return current + ' 已是所选渠道最新版本'
      const summary = '发现' + (stable(latest) ? '稳定版 ' : '预览版 ') + tag
      if (automatic) {
        const skipped = await readFile(skipFile, 'utf8').catch(() => '')
        if (getConfig().autoUpdate && skipped !== tag && !closed.signal.aborted) notify(summary + '，请在设置中查看')
        return summary
      }
      if (command === 'skip') {
        await writeFile(skipFile, tag)
        return '已跳过 ' + tag + '，手动检查仍可查看'
      }
      const asset = installer(latest)
      const notes = typeof latest.body === 'string' ? latest.body.slice(0, 850) : ''
      const prompt = await dialog.showMessageBox(win, {
        type: 'info', message: summary + '（当前 ' + current + '）',
        detail: (asset ? '下载到系统下载目录，约 ' + Math.ceil(asset.size / 1048576) + ' MiB。' :
          '没有适用于本机且附带 SHA-256 的安装包，请在发布页查看。') + '\n\n' + notes,
        buttons: ['取消', '查看发布页', '跳过此版本', ...(asset ? ['下载并校验'] : [])],
        defaultId: 0, cancelId: 0
      })
      if (closed.signal.aborted) return ''
      if (prompt.response === 1) await shell.openExternal(releases + '/tag/' + tag)
      if (prompt.response === 2) {
        await writeFile(skipFile, tag)
        return '已跳过 ' + tag
      }
      if (prompt.response !== 3 || !asset) return summary
      const path = await download(win, asset, closed.signal)
      if (closed.signal.aborted) return ''
      if (streaming()) return tag + ' 已校验并保存至下载目录，请在结束游戏后打开安装包'
      const choice = await dialog.showMessageBox(win, {
        type: 'warning', message: '退出客户端并打开 ' + tag + ' 安装程序？',
        detail: '文件与 GitHub 发布摘要一致。未验证发布者数字签名，请仅在信任此来源时继续。\n\n' +
          path + '\n\nSHA-256  ' + asset.digest.slice(7),
        buttons: ['稍后安装', '打开所在目录', '退出并安装'], defaultId: 0, cancelId: 0
      })
      if (closed.signal.aborted) return ''
      if (choice.response === 1) shell.showItemInFolder(path)
      if (choice.response === 2) {
        await verify(path, asset.digest)
        if (closed.signal.aborted || streaming()) return '已暂停安装，请在游戏结束后打开安装包'
        if (await shell.openPath(path)) return '无法打开安装程序，请检查下载目录'
        app.quit()
      }
      return tag + ' 已保存至系统下载目录'
    } catch (error) {
      if (!closed.signal.aborted) console.warn('更新操作失败', error instanceof Error ? error.name : '')
      return '更新操作失败，请检查网络、下载目录和文件校验状态，或打开 GitHub 发布页'
    } finally { busy = false }
  }
  const timer = setTimeout(() => {
    if (getConfig().autoUpdate) void run('check', true)
  }, 10_000)
  win.once('closed', () => { clearTimeout(timer); closed.abort() })
  return (command: string) => run(command, false)
}
