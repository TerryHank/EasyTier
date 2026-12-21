import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      'easytier-frontend-lib': fileURLToPath(new URL('../easytier-web/frontend-lib/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: ['src/composables/desktop_autostart.test.ts'],
  },
})
