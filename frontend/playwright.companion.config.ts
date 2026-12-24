import path from 'path'
import { fileURLToPath } from 'url'
import { defineConfig, devices } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))
const webkitExecutable = process.env.COMPANION_E2E_WEBKIT_EXECUTABLE

// These projects exercise the shipped browser bundle at a phone-sized viewport.
// They are browser simulations, not evidence for physical Safari or Chrome.
export default defineConfig({
  testDir: './e2e/companion',
  outputDir: path.resolve(here, 'node_modules/.cache/companion-test-results'),
  timeout: 30_000,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 360, height: 740 },
    isMobile: true,
    hasTouch: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  projects: [
    { name: 'chromium-360-simulation', use: { ...devices['Pixel 5'], viewport: { width: 360, height: 740 } } },
    { name: 'webkit-360-simulation', use: { ...devices['iPhone 13'], viewport: { width: 360, height: 740 }, ...(webkitExecutable ? { launchOptions: { executablePath: webkitExecutable } } : {}) } },
  ],
  webServer: {
    // Preview must serve the companion entry generated from this checkout, not
    // an ignored dist/ directory left by an earlier desktop build. The normal
    // packaging script replaces assets with .gz files, which Vite preview does
    // not serve, so browser simulation uses Vite's uncompressed build only.
    command: 'node e2e/companion/server.mjs',
    url: 'http://127.0.0.1:4173/companion/',
    reuseExistingServer: false,
  },
})
