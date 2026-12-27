import React, { useState, useEffect, useRef } from 'react';
import { MinusIcon, PlusIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { ScalePreview } from './inspection/ScalePreview';
import { readNamed } from './inspection/readNamed';
import { useForm, scaleSchema } from '~/lib/validation';

interface ScaleModalProps {
    resourceType: string;
    resourceName: string;
    namespace: string;
    currentReplicas: number;
    workload: any;
    onScale: (replicas: number) => Promise<void>;
    onClose: () => void;
}

export default function ScaleModal({
    resourceType,
    resourceName,
    namespace,
    currentReplicas,
    workload,
    onScale,
    onClose
}: ScaleModalProps) {
    const { currentContext, connectionError } = useK8s();
    const [original] = useState(() => ({ context: currentContext, workload, currentReplicas }));
    const alive = useRef(false);
    const stale = currentContext !== original.context || !!connectionError ||
        workload.metadata.uid !== original.workload.metadata.uid || currentReplicas !== original.currentReplicas;
    useEffect(() => {
        alive.current = !stale;
        return () => { alive.current = false; };
    }, [stale]);

    const form = useForm({
        schema: scaleSchema,
        initialValues: { replicas: currentReplicas },
        onSubmit: async (values) => {
            if (values.replicas === currentReplicas) {
                onClose();
                return;
            }
            if (stale || !alive.current) return;
            const latest = await readNamed({ kind: resourceType, name: resourceName, namespace, uid: original.workload.metadata.uid });
            if (!alive.current) return;
            if ((latest.spec?.replicas ?? 1) !== currentReplicas ||
                latest.metadata.generation !== original.workload.metadata.generation) {
                throw new Error('The workload changed. Reopen Scale to review the current target.');
            }
            await onScale(values.replicas);
            onClose();
        },
    });

    const increment = () => form.setValue('replicas', Math.min(form.values.replicas + 1, 100));
    const decrement = () => form.setValue('replicas', Math.max(form.values.replicas - 1, 0));

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => !form.isSubmitting && onClose()} role="dialog" aria-modal="true" aria-label={`Scale ${resourceType}`}>
            <div
                className="bg-surface border border-border rounded-lg shadow-xl w-[590px] max-w-full max-h-[90vh] flex flex-col m-4"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="px-6 py-4 border-b border-border">
                    <h2 className="text-lg font-semibold text-gray-200">Scale {resourceType}</h2>
                    <p className="text-sm text-gray-400 mt-1 selectable">
                        {original.context} · {namespace}/{resourceName} · {original.workload.metadata.uid}
                    </p>
                </div>

                {/* Body */}
                <div className="px-6 py-4 overflow-auto min-h-0">
                    <div className="space-y-4">
                        {/* Current replicas info */}
                        <div className="text-sm text-gray-400">
                            Current replicas <span className="text-gray-200 font-medium">{currentReplicas}</span>
                        </div>

                        {/* Replica count control */}
                        <div className="space-y-2">
                            <label htmlFor="new-replicas" className="block text-sm text-gray-400">New replica count</label>
                            <div className="flex items-center gap-3">
                                <button
                                    onClick={decrement}
                                    disabled={form.values.replicas <= 0 || form.isSubmitting}
                                    className="p-2 rounded bg-surface-light border border-border hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    title="Decrease replicas"
                                >
                                    <MinusIcon className="w-4 h-4 text-gray-300" />
                                </button>

                                <input
                                    id="new-replicas" type="number"
                                    value={form.values.replicas}
                                    onChange={(e: any) => form.setValue('replicas', Math.max(0, Math.min(100, parseInt(e.target.value) || 0)))}
                                    onBlur={() => form.setFieldTouched('replicas')}
                                    disabled={form.isSubmitting}
                                    className="flex-1 text-center text-2xl font-bold bg-background-dark border border-border rounded px-4 py-3 text-gray-200 focus:border-primary outline-none disabled:opacity-50"
                                    min="0"
                                    max="100"
                                />

                                <button
                                    onClick={increment}
                                    disabled={form.values.replicas >= 100 || form.isSubmitting}
                                    className="p-2 rounded bg-surface-light border border-border hover:bg-surface-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    title="Increase replicas"
                                >
                                    <PlusIcon className="w-4 h-4 text-gray-300" />
                                </button>
                            </div>
                            <p className="text-xs text-gray-500">Range of 0 to 100 replicas</p>
                        </div>

                        {/* Change indicator */}
                        {form.values.replicas !== currentReplicas && (
                            <div className="text-sm text-center">
                                <span className={`font-medium ${form.values.replicas > currentReplicas ? 'text-green-400' : 'text-amber-400'}`}>
                                    {form.values.replicas > currentReplicas ? '↑' : '↓'} {Math.abs(form.values.replicas - currentReplicas)} replica
                                    {Math.abs(form.values.replicas - currentReplicas) !== 1 ? 's' : ''}
                                </span>
                            </div>
                        )}

                        {stale ? <p className="inspection-message warning" role="alert">The target or connection changed. Reopen Scale on the current object.</p> :
                            <ScalePreview workload={original.workload} kind={resourceType}
                                current={currentReplicas} desired={form.values.replicas} />}

                        {/* Error message */}
                        {form.submitError && (
                            <div className="p-3 bg-red-500/10 border border-red-500/30 rounded text-sm text-red-400">
                                {form.submitError}
                            </div>
                        )}
                    </div>
                </div>

                {/* Footer */}
                <div className="px-6 py-4 border-t border-border flex gap-3 justify-end">
                    <button
                        onClick={onClose}
                        disabled={form.isSubmitting}
                        className="px-4 py-2 text-sm rounded bg-surface-light border border-border hover:bg-surface-hover disabled:opacity-50 transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={form.handleSubmit}
                        disabled={stale || form.isSubmitting || form.values.replicas === currentReplicas}
                        className="px-4 py-2 text-sm rounded bg-primary hover:bg-primary/80 disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium transition-colors"
                    >
                        {form.isSubmitting ? 'Scaling...' : 'Scale'}
                    </button>
                </div>
            </div>
        </div>
    );
}
