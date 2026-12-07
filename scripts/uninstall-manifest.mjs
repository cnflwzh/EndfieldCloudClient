import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, win32 } from 'node:path'
import { getPath7za } from 'app-builder-lib/out/toolsets/7zip.js'

// NSIS embeds these paths and digests. Never trust a deletion list from the install directory.
const [archive, output] = process.argv.slice(2)
const parent = resolve(tmpdir())
const scratch = await mkdtemp(join(parent, 'endfield-payload-'))
const instructions = []
async function visit(directory, prefix = '') {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (!/^[\p{L}\p{N}._ @()+-]+$/u.test(item.name) || item.name === '.' || item.name === '..') {
      throw Error('Unsupported NSIS payload name: ' + item.name)
    }
    const path = join(directory, item.name)
    const relative = win32.join(prefix, item.name)
    if (item.isDirectory()) {
      await visit(path, relative)
      instructions.push('!insertmacro removeEmptyOwnedDir "' + relative + '"')
    } else if (item.isFile()) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      instructions.push('!insertmacro removeOwnedFile "$INSTDIR\\' + relative + '" "' + hash.digest('hex') + '"')
    } else throw Error('Unsupported package entry: ' + relative)
  }
}
try {
  execFileSync(await getPath7za(), ['x', '-y', '-o' + scratch, resolve(archive)], { stdio: 'ignore' })
  await visit(scratch)
  if (!instructions.length) throw Error('Empty application package')
  await writeFile(output, instructions.join('\n') + '\n', 'utf8')
} finally {
  if (dirname(scratch) === parent) await rm(scratch, { recursive: true, force: true })
}
