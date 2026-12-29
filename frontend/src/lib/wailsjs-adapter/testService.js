import { vi } from 'vitest';
import * as service from '../../../bindings/kubikles/internal/app/app';

// Load real generated exports without starting IPC in the test runner.
vi.mock('@wailsio/runtime', () => ({ Call: {}, CancellablePromise: Promise }));

export const signatures = Object.fromEntries(Object.entries(service).map(([name, fn]) => [name, fn.length]));
