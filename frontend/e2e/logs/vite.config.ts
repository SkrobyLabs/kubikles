import path from 'node:path';
import { mergeConfig } from 'vite';
import app from '../../vite.config.js';

// Render both real viewers, their Wails adapters and the app stylesheet without
// initializing the rest of the desktop app or attempting to reach a cluster.
export default mergeConfig(app, {
    optimizeDeps: { entries: ['e2e/logs/index.html'] },
    resolve: { alias: [{ find: /^~\/context$/, replacement: path.resolve(__dirname, 'context.ts') }] },
});
