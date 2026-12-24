import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/** Node-only SSR bundle; no Electron renderer/main or research engine entry. */
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@main': resolve('src/main') } },
  build: {
    ssr: resolve('src/team-server/cli.ts'),
    target: 'node22',
    outDir: 'out-team',
    emptyOutDir: true,
    rollupOptions: { output: { format: 'cjs', entryFileNames: 'cli.cjs' } }
  }
})
