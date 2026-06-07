import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  timeout: 60000, // van 30000 naar 60000
  retries: 0,
  reporter: 'json',
  use: {
    headless: true,
    screenshot: 'only-on-failure',
    video: 'off',
  },
})
