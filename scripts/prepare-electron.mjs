import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, isAbsolute, sep } from 'node:path'
import electron from 'electron'
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses'
import { FuseState } from '@electron/fuses/dist/constants.js'

// Source launches share the release profile. Both binaries must use the same cookie format.
const binary = await realpath(electron)
const cookieFuse = FuseV1Options.EnableCookieEncryption
const wire = await getCurrentFuseWire(binary)
if (wire[cookieFuse] !== FuseState.ENABLE) {
  const require = createRequire(import.meta.url)
  const dist = await realpath(join(dirname(require.resolve('electron/package.json')), 'dist'))
  const location = relative(dist, binary)
  if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) {
    throw Error('外部 Electron 未开启 Cookie 加密。请移除 ELECTRON_OVERRIDE_DIST_PATH，或使用已开启加密的运行时。')
  }
  await flipFuses(binary, {
    version: FuseVersion.V1,
    [cookieFuse]: true,
    resetAdHocDarwinSignature: process.platform === 'darwin'
  })
}
