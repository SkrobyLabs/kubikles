import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const componentDir = dirname(fileURLToPath(import.meta.url));

const readComponent = (name) => readFileSync(join(componentDir, name), 'utf8');

describe('node diagnostics request separation', () => {
    it('keeps diagnostic Wails calls out of the Metrics overview owner', () => {
        const metricsTab = readComponent('NodeMetricsTab.tsx');

        expect(metricsTab).toContain("useMetricHistory('node',");
        expect(metricsTab).not.toContain("useMetricHistory('nodeMemory',");
        expect(metricsTab).not.toContain('NodeMemoryDiagnosticView');
        expect(metricsTab).not.toContain('Memory diagnostics');
    });

    it('loads diagnostic history only from the Diagnostics tab owner', () => {
        const diagnosticsTab = readComponent('NodeMemoryDiagnosticsTab.tsx');

        expect(diagnosticsTab).toContain("useMetricHistory('nodeMemory',");
        expect(diagnosticsTab).toContain('duration, zoomRange, isStale');
        const hook = readComponent('../../hooks/useMetricHistory.ts');
        expect(hook).toContain('CancelMetricsRequest(requestID)');
    });

    it('exposes Diagnostics next to Basic and Metrics at the node level', () => {
        const nodeDetails = readComponent('NodeDetails.tsx');

        expect(nodeDetails).toContain("const TAB_BASIC = 'basic'");
        expect(nodeDetails).toContain("const TAB_METRICS = 'metrics'");
        expect(nodeDetails).toContain("const TAB_DIAGNOSTICS = 'diagnostics'");
        expect(nodeDetails).toContain("{ id: TAB_DIAGNOSTICS, label: 'Diagnostics' }");
        expect(nodeDetails).toContain('NodeMemoryDiagnosticsTab');
    });
});
