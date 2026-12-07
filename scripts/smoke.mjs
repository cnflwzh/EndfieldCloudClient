import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import electron from 'electron'

// Keep test cookies and settings out of the user's real profile. Chromium releases
// its files only after exiting, so the parent process owns cleanup and exit status.
const directory = await mkdtemp(join(tmpdir(), 'endfield-smoke-'))
try {
  const env = { ...process.env, ENDFIELD_SMOKE_PROFILE: directory }
  delete env.ELECTRON_RUN_AS_NODE
  const executable = process.argv[2]
  const child = spawn(executable ? resolve(executable) : electron,
    executable ? ['--test', '--smoke'] : ['.', '--test', '--smoke'], { env, stdio: 'inherit' })
  const timeout = setTimeout(() => child.kill(), 150000)
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', code => resolve(code ?? 1))
    })
  } finally { clearTimeout(timeout) }
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
}
