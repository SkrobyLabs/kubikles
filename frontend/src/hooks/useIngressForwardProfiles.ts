import { useCallback, useEffect, useRef, useState } from 'react';
import {
    GetIngressForwardCapabilities, ListIngressForwardProfiles, SaveIngressForwardProfile,
    StartIngressForwardProfile, StopIngressForwardProfile, RemoveIngressForwardProfile,
    CleanupIngressForwardDNS,
} from 'wailsjs/go/app/App';
import { EventsOn } from 'wailsjs/runtime/runtime';

export interface IngressProfileController {
    namespace: string;
    name: string;
    type: string;
    httpPort: number;
    httpsPort: number;
}

export interface IngressForwardProfile {
    id: string;
    label: string;
    context: string;
    controller: IngressProfileController;
    domains: string[];
    status: string;
    active: boolean;
    error?: string;
    cleanupPending: boolean;
}

export interface IngressForwardCapabilities {
    supported: boolean;
    reason: string;
}

type Operation = 'save' | 'start' | 'stop' | 'remove' | 'cleanup';
interface PendingOperation { cancelRequested: boolean }

export function useIngressForwardProfiles() {
    const [profiles, setProfiles] = useState<IngressForwardProfile[]>([]);
    const [capabilities, setCapabilities] = useState<IngressForwardCapabilities | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [actionError, setActionError] = useState('');
    const [pendingOperations, setPendingOperations] = useState<Map<string, Set<Operation>>>(new Map());
    const pendingRef = useRef(new Map<string, Map<Operation, PendingOperation>>());
    const requestRef = useRef(0);
    const mounted = useRef(true);

    const refresh = useCallback(async () => {
        const request = ++requestRef.current;
        const results = await Promise.allSettled([
            ListIngressForwardProfiles(), GetIngressForwardCapabilities(),
        ]);
        if (!mounted.current || request !== requestRef.current) return;
        const [list, support] = results;
        if (list.status === 'fulfilled') setProfiles(list.value || []);
        if (support.status === 'fulfilled') setCapabilities(support.value);
        const failure = results.find(result => result.status === 'rejected');
        setLoadError(failure?.status === 'rejected' ? String(failure.reason) : '');
        setLoading(false);
    }, []);

    useEffect(() => {
        mounted.current = true;
        const unsubscribe = EventsOn('ingress-forward-profiles-changed', () => { void refresh(); });
        void refresh();
        return () => {
            mounted.current = false;
            ++requestRef.current;
            unsubscribe?.();
        };
    }, [refresh]);

    const publishPending = useCallback(() => {
        if (mounted.current) setPendingOperations(new Map(
            [...pendingRef.current].map(([id, operations]) => {
                const kinds = new Set(operations.keys());
                // Keep cancellation visible if Stop completes before Start's
                // outstanding response has settled.
                if (operations.get('start')?.cancelRequested) kinds.add('stop');
                return [id, kinds] as const;
            }),
        ));
    }, []);

    const run = useCallback(async <T,>(id: string, kind: Operation, action: () => Promise<T>): Promise<T> => {
        const operations = pendingRef.current.get(id) || new Map<Operation, PendingOperation>();
        // A startup may wait for tunnels or an authorization dialog. Stop must
        // reach the backend immediately, while duplicate stops and other edits
        // remain serialized for this profile.
        const cancellingStart = kind === 'stop' && operations.size === 1
            && operations.has('start') && !operations.get('start')!.cancelRequested;
        if (operations.size > 0 && !cancellingStart) throw new Error('An operation is already in progress for this forward.');
        if (cancellingStart) operations.get('start')!.cancelRequested = true;
        const operation: PendingOperation = { cancelRequested: false };
        operations.set(kind, operation);
        pendingRef.current.set(id, operations);
        publishPending();
        setActionError('');
        try {
            const result = await action();
            await refresh();
            return result;
        } catch (err) {
            if (cancellingStart) {
                // A failed Stop may need another cleanup attempt.
                const starting = operations.get('start');
                if (starting) starting.cancelRequested = false;
            }
            // Failed actions can leave cleanup required; always reconcile their state.
            await refresh();
            // An expected startup cancellation must not overwrite a successful
            // Stop (or hide a more useful cleanup failure from that Stop).
            // Save and Remove keep their own dialogs open with the error.
            if (mounted.current && !operation.cancelRequested && kind !== 'save' && kind !== 'remove') {
                setActionError(err instanceof Error ? err.message : String(err));
            }
            throw err;
        } finally {
            const current = pendingRef.current.get(id);
            if (current?.get(kind) === operation) current.delete(kind);
            if (current?.size === 0) pendingRef.current.delete(id);
            publishPending();
        }
    }, [publishPending, refresh]);

    return {
        profiles, capabilities, loading, error: actionError || loadError, refresh,
        pending: new Set(pendingOperations.keys()),
        pendingStarts: new Set([...pendingOperations].filter(([, operations]) => operations.has('start')).map(([id]) => id)),
        pendingStops: new Set([...pendingOperations].filter(([, operations]) => operations.has('stop')).map(([id]) => id)),
        save: (profile: IngressForwardProfile): Promise<IngressForwardProfile> =>
            run(profile.id || 'new-profile', 'save', () => SaveIngressForwardProfile(profile)),
        start: (id: string): Promise<void> => run(id, 'start', () => StartIngressForwardProfile(id)),
        stop: (id: string): Promise<void> => run(id, 'stop', () => StopIngressForwardProfile(id)),
        remove: (id: string): Promise<void> => run(id, 'remove', () => RemoveIngressForwardProfile(id)),
        cleanupDNS: (): Promise<void> => run('cleanup-dns', 'cleanup', () => CleanupIngressForwardDNS()),
    };
}
