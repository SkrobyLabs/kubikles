import React, { createContext, useContext, useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { snapshotDetails } from '~/utils/debugEntry';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { SetDebugEnabled, SetDebugEnabledUntil } from 'wailsjs/go/app/App';

const DEBUG_STORAGE_KEY = 'kubikles-debug-enabled';
const MAX_LOGS = 1000;

// Log sources
export const DEBUG_SOURCE = {
    FRONTEND: 'fe',
    BACKEND: 'be',
} as const;

export type DebugSource = typeof DEBUG_SOURCE[keyof typeof DEBUG_SOURCE];

// Log categories
export const DEBUG_CATEGORIES = {
    K8S: 'k8s',
    WATCHER: 'watcher',
    HELM: 'helm',
    PORTFORWARD: 'portforward',
    TERMINAL: 'terminal',
    AI: 'ai',
    CONFIG: 'config',
    UI: 'ui',
    WAILS: 'wails',
    PERFORMANCE: 'performance',
} as const;

export type DebugCategory = typeof DEBUG_CATEGORIES[keyof typeof DEBUG_CATEGORIES];

interface CategoryColor {
    console: string;
    ui: string;
}

export const CATEGORY_COLORS: Record<DebugCategory, CategoryColor> = {
    [DEBUG_CATEGORIES.K8S]: { console: '#60A5FA', ui: 'text-blue-400' },
    [DEBUG_CATEGORIES.WATCHER]: { console: '#4CC38A', ui: 'text-emerald-400' },
    [DEBUG_CATEGORIES.HELM]: { console: '#818CF8', ui: 'text-indigo-400' },
    [DEBUG_CATEGORIES.PORTFORWARD]: { console: '#F472B6', ui: 'text-pink-300' },
    [DEBUG_CATEGORIES.TERMINAL]: { console: '#A78BFA', ui: 'text-purple-400' },
    [DEBUG_CATEGORIES.AI]: { console: '#F59E0B', ui: 'text-amber-400' },
    [DEBUG_CATEGORIES.CONFIG]: { console: '#14B8A6', ui: 'text-teal-400' },
    [DEBUG_CATEGORIES.UI]: { console: '#EC4899', ui: 'text-pink-400' },
    [DEBUG_CATEGORIES.WAILS]: { console: '#6366F1', ui: 'text-indigo-500' },
    [DEBUG_CATEGORIES.PERFORMANCE]: { console: '#F97316', ui: 'text-orange-400' },
};

export interface DebugLogEntry {
    id: number;
    session: number;
    sessionStart: string;
    timestamp: string;
    source: DebugSource;
    category: DebugCategory;
    message: string;
    details: unknown | null;
}

interface DebugContextValue {
    isDebugMode: boolean;
    captureUntil: number | null;
    startTimedCapture: (minutes: number) => void;
    captureError: boolean;
    toggleDebugMode: () => void;
    enableDebugMode: () => void;
    disableDebugMode: () => void;
    logs: DebugLogEntry[];
    clearLogs: () => void;
}

const DebugContext = createContext<DebugContextValue | undefined>(undefined);

export const useDebug = (): DebugContextValue => {
    const context = useContext(DebugContext);
    if (!context) {
        throw new Error('useDebug must be used within a DebugProvider');
    }
    return context;
};


export const DebugProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // Null is off. Zero keeps the existing persistent manual capture mode.
    const [captureUntil, setCaptureUntil] = useState<number | null>(() => {
        try {
            const stored = localStorage.getItem(DEBUG_STORAGE_KEY);
            if (stored === 'true') return 0;
            const deadline = Number(stored);
            if (Number.isSafeInteger(deadline) && deadline > Date.now() && deadline <= Date.now() + 3600000) return deadline;
        } catch { /* Session only. */ }
        return null;
    });
    const isDebugMode = captureUntil !== null;
    const [captureError, setCaptureError] = useState(false);
    const deadline = useRef(captureUntil);
    deadline.current = captureUntil;
    const syncing = useRef(Promise.resolve());

    useEffect(() => {
        if (!captureUntil) return;
        const expire = () => {
            if (Date.now() >= captureUntil) setCaptureUntil(current => current === captureUntil ? null : current);
        };
        const handle = setTimeout(expire, Math.max(0, captureUntil - Date.now()));
        document.addEventListener('visibilitychange', expire);
        return () => {
            clearTimeout(handle);
            document.removeEventListener('visibilitychange', expire);
        };
    }, [captureUntil]);

    const [logs, setLogs] = useState<DebugLogEntry[]>([]);
    const isDebugModeRef = useRef(isDebugMode);

    const capture = useRef({ session: isDebugMode ? 1 : 0, sessionStart: new Date().toISOString() });
    const sequence = useRef(0);
    const startCapture = useCallback(() => {
        capture.current = { session: capture.current.session + 1, sessionStart: new Date().toISOString() };
    }, []);

    // Keep ref in sync
    useEffect(() => {
        if (isDebugMode && !isDebugModeRef.current) startCapture();
        isDebugModeRef.current = isDebugMode;
    }, [isDebugMode, startCapture]);

    // Serialize updates so a slow start request cannot race a stop.
    useEffect(() => {
        try {
            localStorage.setItem(DEBUG_STORAGE_KEY, captureUntil ? String(captureUntil) : isDebugMode.toString());
        } catch { /* Session only. */ }
        let disposed = false;
        syncing.current = syncing.current.then(async () => {
            if (disposed) return;
            try {
                if (captureUntil) await SetDebugEnabledUntil(captureUntil);
                else await SetDebugEnabled(isDebugMode);
                if (!disposed) setCaptureError(false);
            } catch {
                if (!disposed) setCaptureError(true);
            }
        });
        return () => { disposed = true; };
    }, [isDebugMode, captureUntil]);

    const addLogEntry = useCallback((source: DebugSource, category: DebugCategory, message: string, details: unknown | null = null): void => {
        if (deadline.current && deadline.current <= Date.now()) return;
        const timestamp = new Date().toISOString();
        const logEntry: DebugLogEntry = {
            id: ++sequence.current,
            ...capture.current,
            timestamp,
            source,
            category,
            message,
            details: snapshotDetails(details),
        };

        // Console output with styling
        const color = CATEGORY_COLORS[category]?.console || '#9CA3AF';
        const sourceLabel = source === DEBUG_SOURCE.BACKEND ? 'BE' : 'FE';

        if (details !== null && details !== undefined) {
            console.groupCollapsed(
                `%c[${sourceLabel}]%c[${category.toUpperCase()}]%c ${message}`,
                'color: #6B7280; font-weight: bold',
                `color: ${color}; font-weight: bold`,
                'color: inherit'
            );
            console.log(details);
            console.groupEnd();
        } else {
            console.log(
                `%c[${sourceLabel}]%c[${category.toUpperCase()}]%c ${message}`,
                'color: #6B7280; font-weight: bold',
                `color: ${color}; font-weight: bold`,
                'color: inherit'
            );
        }

        setLogs(prev => {
            const newLogs = [logEntry, ...prev];
            return newLogs.length > MAX_LOGS ? newLogs.slice(0, MAX_LOGS) : newLogs;
        });
    }, []);

    // Listen for backend debug events (Wails "debug:log")
    useEffect(() => {
        const handler = (category: string, message: string, details?: unknown): void => {
            if (!isDebugModeRef.current) return;
            addLogEntry(DEBUG_SOURCE.BACKEND, category as DebugCategory, message, details ?? null);
        };
        const cancel = EventsOn('debug:log', handler);
        return () => { cancel(); };
    }, [addLogEntry]);

    // Listen for frontend debug events (CustomEvent "frontend-debug-log")
    useEffect(() => {
        const handler = (e: Event): void => {
            if (!isDebugModeRef.current) return;
            const { category, message, details } = (e as CustomEvent).detail;
            addLogEntry(DEBUG_SOURCE.FRONTEND, category as DebugCategory, message, details ?? null);
        };
        window.addEventListener('frontend-debug-log', handler);
        return () => { window.removeEventListener('frontend-debug-log', handler); };
    }, [addLogEntry]);

    const toggleDebugMode = useCallback(() => setCaptureUntil(prev => prev === null ? 0 : null), []);
    const enableDebugMode = useCallback(() => setCaptureUntil(prev => prev ?? 0), []);
    const disableDebugMode = useCallback(() => setCaptureUntil(null), []);
    const startTimedCapture = useCallback((minutes: number) => {
        if ([15, 30, 60].includes(minutes)) setCaptureUntil(Date.now() + minutes * 60000);
    }, []);

    const clearLogs = useCallback((): void => {
        setLogs([]);
        if (isDebugModeRef.current) startCapture();
    }, [startCapture]);

    const value: DebugContextValue = useMemo(() => ({
        isDebugMode, captureUntil, startTimedCapture, captureError,
        toggleDebugMode,
        enableDebugMode,
        disableDebugMode,
        logs,
        clearLogs,
    }), [isDebugMode, captureUntil, startTimedCapture, captureError, toggleDebugMode, enableDebugMode, disableDebugMode, logs, clearLogs]);

    return (
        <DebugContext.Provider value={value}>
            {children}
        </DebugContext.Provider>
    );
};
