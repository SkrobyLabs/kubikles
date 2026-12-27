import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5218';

export default defineConfig({
    testDir: './e2e/plugins',
    outputDir: './node_modules/.cache/plugin-test-results',
    use: { baseURL, viewport: { width: 1440, height: 900 } },
    webServer: {
        command: 'npm run dev -- --host 127.0.0.1 --port 5218 --strictPort',
        url: baseURL,
        reuseExistingServer: false,
    },
});
