import { defineConfig } from '@playwright/test';

// Use a separate loopback origin so a development server can never satisfy
// the readiness check for a test of the packaged assets, or vice versa.
const built = process.env.KUBIKLES_E2E_BUILT === '1';
const port = built ? 5288 : 5218;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
    testDir: './e2e/plugins',
    outputDir: built ? './node_modules/.cache/plugin-built-results' : './node_modules/.cache/plugin-test-results',
    use: { baseURL, viewport: { width: 1440, height: 900 } },
    webServer: {
        command: built
            ? `go run ./e2e/plugins/serve_dist.go ${port}`
            : `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
        url: baseURL,
        reuseExistingServer: false,
    },
});
