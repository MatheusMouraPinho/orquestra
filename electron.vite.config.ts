import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const pkg = (name: string): any => JSON.parse(readFileSync(resolve('node_modules', name, 'package.json'), 'utf8'))

export default defineConfig({
  main: {
    // Versões do Claude Code e do Codex com que o app foi testado (oferecidas para baixar se a instalada der erro)
    define: {
      __TESTED_CLAUDE__: JSON.stringify(pkg('@anthropic-ai/claude-agent-sdk').claudeCodeVersion),
      __TESTED_CODEX__: JSON.stringify(pkg('@openai/codex').version)
    },
    build: {
      externalizeDeps: true
    }
  },
  preload: {
    build: {
      externalizeDeps: true,
      rollupOptions: {
        output: {
          // preload em CommonJS para poder usar sandbox: true
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
