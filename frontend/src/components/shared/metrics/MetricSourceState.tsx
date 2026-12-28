import React from 'react';
import { ChartBarIcon } from '@heroicons/react/24/outline';
import { useUI } from '~/context';

export function MetricSourceState({ checking, error }: { checking: boolean; error?: string }) {
    const { setActiveView } = useUI();
    if (checking) return <div role="status" className="flex h-full items-center justify-center gap-2 text-gray-400">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-gray-600 border-t-primary" />
        Checking metrics sources…
    </div>;
    return <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <ChartBarIcon className="h-10 w-10 text-gray-500" />
        <h3 className="font-medium text-gray-300">History unavailable</h3>
        <p className="max-w-md text-sm text-gray-400">{error || 'Choose a verified Prometheus or VictoriaMetrics source for this context.'}</p>
        <button type="button" onClick={() => setActiveView('metrics-settings')} className="text-sm text-primary hover:underline">
            Open metrics settings
        </button>
    </div>;
}
