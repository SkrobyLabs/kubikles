import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5221';

export default defineConfig({
    testDir: './e2e/logs',
    outputDir: './node_modules/.cache/log-test-results',
    use: { baseURL, viewport: { width: 1280, height: 660 } },
    webServer: {
        command: 'npm run dev -- --host 127.0.0.1 --port 5221 --strictPort --config e2e/logs/vite.config.ts',
        url: baseURL + '/e2e/logs/',
        reuseExistingServer: false,
    },
});
