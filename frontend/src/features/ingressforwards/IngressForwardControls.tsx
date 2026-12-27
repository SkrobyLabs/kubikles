import React, { useState, useCallback, useEffect } from 'react';
import { PlayIcon, StopIcon, ArrowPathIcon, ExclamationTriangleIcon, CheckCircleIcon, SignalIcon } from '@heroicons/react/24/outline';
import { useK8s, useUI } from '~/context';
import { usePluginPermission } from '~/plugins/PluginHost';
import { useIngressForward } from '~/hooks/useIngressForward';
import { useIngressForwardProfiles } from '~/hooks/useIngressForwardProfiles';
import IngressForwardProfileDialog from './IngressForwardProfileDialog';

export default function IngressForwardControls() {
    const { currentContext, contexts } = useK8s();
    const canStart = usePluginPermission('ingress-forwarding', 'ingress.forward.start');
    const { setActiveView, navigateWithSearch } = useUI();
    const profileForwarding = useIngressForwardProfiles();
    const [showProfileDialog, setShowProfileDialog] = useState(false);

    // Ingress forwarding state
    const {
        state: forwardState,
        detectedController,
        detectionAttempted,
        previewHostnames,
        loading: forwardLoading,
        detecting,
        error: forwardError,
        isActive,
        isRunning,
        detectController,
        previewHosts,
        start: startForward,
        stop: stopForward,
        refreshHostnames,
        resetDetection
    } = useIngressForward();

    const [showForwardDialog, setShowForwardDialog] = useState(false);

    const isOtherContext = isActive && !!forwardState.context && forwardState.context !== currentContext;
    useEffect(() => {
        if (!canStart) setShowForwardDialog(false);
    }, [canStart]);

    // Detect controller when dialog opens (only if not already attempted)
    // Always search ALL namespaces for ingresses, not just selected ones
    useEffect(() => {
        if (canStart && showForwardDialog && !detectionAttempted && !detecting) {
            detectController();
            previewHosts([]); // Empty array = all namespaces
        }
    }, [canStart, showForwardDialog, detectionAttempted, detecting, detectController, previewHosts]);

    // Reset detection state when dialog closes
    useEffect(() => {
        if (!showForwardDialog) {
            resetDetection();
        }
    }, [showForwardDialog, resetDetection]);

    const handleStartForward = useCallback(async () => {
        if (!canStart || !detectedController) return;
        try {
            await startForward(detectedController, []); // Empty = all namespaces
            setShowForwardDialog(false);
        } catch (err: any) {
            console.error('Failed to start ingress forward:', err);
        }
    }, [canStart, detectedController, startForward]);

    const handleStopForward = useCallback(async () => {
        try {
            await stopForward();
        } catch (err: any) {
            console.error('Failed to stop ingress forward:', err);
        }
    }, [stopForward]);

    const handleRefreshHostnames = useCallback(async () => {
        try {
            await refreshHostnames([]); // Empty = all namespaces
        } catch (err: any) {
            console.error('Failed to refresh hostnames:', err);
        }
    }, [refreshHostnames]);

    return (
        <>
            {/* Ingress Forward Controls */}
            {!profileForwarding.capabilities ? <div className="flex items-center gap-3 px-4 py-2 bg-gray-800/50 border-b border-gray-700">
                <span className="text-xs text-gray-400">{profileForwarding.error || 'Checking ingress forwarding support…'}</span>
                <button onClick={() => setActiveView('ingressforwards')} className="text-xs text-blue-400">Manage ingress forwards</button>
            </div> : profileForwarding.capabilities.supported ? <div className="flex flex-wrap items-center gap-3 px-4 py-2 bg-gray-800/50 border-b border-gray-700">
                <SignalIcon className="h-4 w-4 text-gray-400" />
                <span className="text-sm text-gray-400">Wildcard forwarding</span>
                <button onClick={() => setShowProfileDialog(true)} className="ingress-primary rounded border border-transparent px-2.5 py-1 text-xs font-medium">Add ingress forward</button>
                <button onClick={() => setActiveView('ingressforwards')} className="text-xs text-blue-400">Manage ingress forwards</button>
                <span className="text-xs text-gray-400">{profileForwarding.profiles.filter(profile => profile.status === 'running').length} running across all clusters</span>
                {isActive && <button onClick={handleStopForward} disabled={forwardLoading} className="text-xs text-red-400">Stop legacy forward ({forwardState.context})</button>}
            </div> : <div className="flex items-center gap-2 px-4 py-2 bg-gray-800/50 border-b border-gray-700">
                <SignalIcon className="h-4 w-4 text-gray-400" />
                <span className="text-sm text-gray-400">Local forwarding</span>

                {!isActive ? (
                    <button
                        onClick={() => setShowForwardDialog(true)}
                        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors disabled:opacity-50"
                        disabled={!canStart || forwardLoading}
                    >
                        <PlayIcon className="h-3.5 w-3.5" />
                        Forward All
                    </button>
                ) : isOtherContext ? (
                    <>
                        <div className="flex items-center gap-1.5 text-xs text-amber-400">
                            <ExclamationTriangleIcon className="h-4 w-4" />
                            <span>
                                Forwarding active in cluster: <span className="font-mono">{forwardState.context}</span>
                            </span>
                        </div>
                        <button
                            onClick={handleStopForward}
                            className="flex items-center gap-1 px-2 py-1 text-xs text-red-400 hover:text-red-300 hover:bg-gray-700 rounded transition-colors"
                            disabled={forwardLoading}
                            title={`Stop forwarding in ${forwardState.context}`}
                        >
                            <StopIcon className="h-3.5 w-3.5" />
                            Stop
                        </button>
                    </>
                ) : (
                    <>
                        <div className="flex items-center gap-1.5 text-xs">
                            {isRunning ? (
                                <CheckCircleIcon className="h-4 w-4 text-green-400" />
                            ) : forwardState.status === 'error' ? (
                                <ExclamationTriangleIcon className="h-4 w-4 text-red-400" />
                            ) : (
                                <div className="h-4 w-4 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                            )}
                            <span className={isRunning ? 'text-green-400' : forwardState.status === 'error' ? 'text-red-400' : 'text-blue-400'}>
                                {forwardState.status === 'running' && `Forwarding ${forwardState.hostnames?.length || 0} hosts`}
                                {forwardState.status === 'starting' && 'Starting...'}
                                {forwardState.status === 'error' && (forwardState.error || 'Error')}
                            </span>
                            {isRunning && forwardState.localHttpsPort > 0 && (
                                <span className="text-gray-500">
                                    (HTTPS:{forwardState.localHttpsPort}{forwardState.localHttpPort > 0 ? `, HTTP:${forwardState.localHttpPort}` : ''})
                                </span>
                            )}
                        </div>
                        <button
                            onClick={handleRefreshHostnames}
                            className="flex items-center gap-1 px-2 py-1 text-xs text-gray-300 hover:text-white hover:bg-gray-700 rounded transition-colors"
                            disabled={!canStart || !isRunning || forwardLoading}
                            title="Refresh hostnames"
                        >
                            <ArrowPathIcon className={`h-3.5 w-3.5 ${forwardLoading ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                            onClick={handleStopForward}
                            className="flex items-center gap-1 px-2 py-1 text-xs text-red-400 hover:text-red-300 hover:bg-gray-700 rounded transition-colors"
                            disabled={forwardLoading}
                        >
                            <StopIcon className="h-3.5 w-3.5" />
                            Stop
                        </button>
                    </>
                )}

                {!isOtherContext && isRunning && forwardState.hostsFileUpdated && (
                    <span className="text-xs text-gray-500">(hosts file updated)</span>
                )}
                <button onClick={() => setActiveView('ingressforwards')} className="ml-auto text-xs text-blue-400">Manage ingress forwards</button>
            </div>}
            {!canStart && <p className="border-b border-border px-4 py-1.5 text-xs text-gray-400">
                Starting forwards is off in Settings → Plugins → Ingress Forwarding.
            </p>}
            {showProfileDialog && <IngressForwardProfileDialog initialContext={currentContext} contexts={contexts} profiles={profileForwarding.profiles} onSave={async profile => {
                const saved = await profileForwarding.save(profile);
                navigateWithSearch('ingressforwards', saved.id, true);
                return saved;
            }} onStart={!canStart || isActive || profileForwarding.capabilities?.reason || !profileForwarding.capabilities?.supported
                ? undefined : id => { void profileForwarding.start(id).catch(() => { /* The manager shows the profile's startup state. */ }); }}
            onClose={() => setShowProfileDialog(false)} />}

            {/* Forward Dialog */}
            {canStart && showForwardDialog && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
                    <div className="bg-gray-800 rounded-lg shadow-xl w-full max-w-lg mx-4 overflow-hidden">
                        <div className="px-4 py-3 border-b border-gray-700">
                            <h3 className="text-lg font-medium text-white">Forward All Ingresses</h3>
                        </div>
                        <div className="p-4 space-y-4">
                            {/* Controller Detection */}
                            <div>
                                <label className="block text-sm font-medium text-gray-300 mb-1">Ingress Controller</label>
                                {detecting ? (
                                    <div className="flex items-center gap-2 text-sm text-gray-400">
                                        <div className="h-4 w-4 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                                        Detecting...
                                    </div>
                                ) : detectedController ? (
                                    <div className="text-sm text-white bg-gray-700 px-3 py-2 rounded">
                                        {detectedController.type} - {detectedController.namespace}/{detectedController.name}
                                        <span className="text-gray-400 ml-2">
                                            (HTTP:{detectedController.httpPort}, HTTPS:{detectedController.httpsPort})
                                        </span>
                                    </div>
                                ) : (
                                    <div className="space-y-2">
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-2 text-sm text-red-400">
                                                <ExclamationTriangleIcon className="h-4 w-4" />
                                                No ingress controller detected
                                            </div>
                                            <button
                                                onClick={() => {
                                                    resetDetection();
                                                    setTimeout(() => {
                                                        detectController();
                                                        previewHosts([]);
                                                    }, 0);
                                                }}
                                                className="text-xs text-blue-400 hover:text-blue-300"
                                            >
                                                Retry
                                            </button>
                                        </div>
                                        {forwardError && (
                                            <p className="text-xs text-gray-500">
                                                {forwardError.message || String(forwardError)}
                                            </p>
                                        )}
                                        <p className="text-xs text-gray-500">
                                            Looking for: traefik, ingress-nginx, contour, haproxy
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* Hostnames Preview */}
                            <div>
                                <label className="block text-sm font-medium text-gray-300 mb-1">
                                    Hostnames to add to /etc/hosts ({previewHostnames.length})
                                </label>
                                <div className="bg-gray-900 rounded max-h-48 overflow-y-auto">
                                    {previewHostnames.length > 0 ? (
                                        <ul className="text-xs text-gray-300 p-2 space-y-0.5">
                                            {previewHostnames.map((hostname: any, i: number) => (
                                                <li key={i} className="font-mono">127.0.0.1 {hostname}</li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className="text-sm text-gray-500 p-3">No hostnames found in ingresses</p>
                                    )}
                                </div>
                            </div>

                            {/* Warning */}
                            <div className="flex items-start gap-2 text-xs text-yellow-400 bg-yellow-400/10 px-3 py-2 rounded">
                                <ExclamationTriangleIcon className="h-4 w-4 flex-shrink-0 mt-0.5" />
                                <p>This will modify your system's hosts file. You will be prompted for your password.</p>
                            </div>

                            {forwardError && (
                                <div className="flex items-start gap-2 text-xs text-red-400 bg-red-400/10 px-3 py-2 rounded">
                                    <ExclamationTriangleIcon className="h-4 w-4 flex-shrink-0 mt-0.5" />
                                    <p>{(forwardError as any).message || String(forwardError)}</p>
                                </div>
                            )}
                        </div>
                        <div className="flex justify-end gap-2 px-4 py-3 border-t border-gray-700 bg-gray-800/50">
                            <button
                                onClick={() => setShowForwardDialog(false)}
                                className="px-3 py-1.5 text-sm text-gray-300 hover:text-white hover:bg-gray-700 rounded transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleStartForward}
                                disabled={!detectedController || previewHostnames.length === 0 || forwardLoading}
                                className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed rounded transition-colors"
                            >
                                {forwardLoading ? (
                                    <div className="h-4 w-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                ) : (
                                    <PlayIcon className="h-4 w-4" />
                                )}
                                Start Forwarding
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}
