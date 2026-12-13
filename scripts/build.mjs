import { build } from 'tsup'
import { readFile } from 'node:fs/promises'

const localTests = process.argv.includes('--local-tests')
const common = { config: false, target: 'es2022', splitting: false, dts: false, sourcemap: false }
await build({
  ...common, entry: { world: 'src/inject/index.ts' }, platform: 'browser',
  format: ['iife'], globalName: 'GameWorld', outDir: '.build', outExtension: () => ({ js: '.js' })
})
const world = await readFile('.build/world.js', 'utf8')
await build({
  ...common, entry: { preload: 'src/preload/index.ts' }, platform: 'node', external: ['electron'],
  format: ['cjs'], outDir: 'dist', outExtension: () => ({ js: '.cjs' }),
  banner: { js: 'function installGame(config, actions) {\n' + world + '\nreturn GameWorld.install(config, actions);\n}' }
})
await build({
  define: { __LOCAL_TESTS__: String(localTests) },
  // Drop unreachable smoke bootstrap code without mangling function names.
  esbuildOptions(options) { options.minifySyntax = !localTests },
  ...common, entry: { main: 'src/main/index.ts' }, platform: 'node', external: ['electron', 'koffi'],
  format: ['cjs'], outDir: 'dist', outExtension: () => ({ js: '.cjs' })
})
