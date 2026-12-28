import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from 'react';

import { recordPodAlerts, type AlertGroup, type PodAlert } from '../lib/podAlerts';

type NotificationType = 'info' | 'success' | 'warning' | 'error';

/** A button on a toast. A click runs onClick and closes the toast. */
export interface NotificationAction {
    label: string;
    onClick: () => void;
}

export interface Notification {
    id: number;
    type: NotificationType;
    title?: string;
    message: string;
    createdAt: number;
    /** One button, or a few in order. */
    action?: NotificationAction | NotificationAction[];
    /** False hides the "copy to clipboard" button (a toast about the clipboard keeps it intact). */
    copyable?: boolean;
}

export interface AddNotificationParams {
    type?: NotificationType;
    title?: string;
    message: string;
    /** Milliseconds until the toast closes; 0 keeps it open. */
    duration?: number;
    /** One button, or a few in order. */
    action?: NotificationAction | NotificationAction[];
    copyable?: boolean;
}

interface NotificationContextValue {
    notifications: Notification[];
    alerts: AlertGroup[];
    recordAlerts: (readings: PodAlert[]) => void;
    readAlerts: (key?: string) => void;
    dismissAlerts: (key: string) => void;
    addNotification: (params: AddNotificationParams) => number;
    /** Replaces the content of an open toast and restarts its timer. Does nothing when it is closed. */
    updateNotification: (id: number, params: AddNotificationParams) => void;
    removeNotification: (id: number) => void;
}

const NotificationContext = createContext<NotificationContextValue | undefined>(undefined);

let notificationId = 0;

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [notifications, setNotifications] = useState<Notification[]>([]);
    const [alerts, setAlerts] = useState<AlertGroup[]>([]);
    const recordAlerts = useCallback((items: PodAlert[]) => setAlerts(prev => recordPodAlerts(prev, items)), []);
    const readAlerts = useCallback((key?: string) => setAlerts(prev => prev.map(g =>
        g.unread && (!key || g.key === key) ? { ...g, unread: false } : g)), []);
    const dismissAlerts = useCallback((key: string) => setAlerts(prev => prev.filter(g => g.key !== key)), []);
    const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
    // Ids of the toasts that are open; state updates are asynchronous, so a ref tracks them.
    const open = useRef(new Set<number>());

    const removeNotification = useCallback((id: number): void => {
        open.current.delete(id);
        const timer = timers.current.get(id);
        if (timer) clearTimeout(timer);
        timers.current.delete(id);
        setNotifications(prev => prev.filter(n => n.id !== id));
    }, []);

    // Closes the toast after duration milliseconds (0 = never).
    const schedule = useCallback((id: number, duration: number): void => {
        const old = timers.current.get(id);
        if (old) clearTimeout(old);
        timers.current.delete(id);
        if (duration > 0) timers.current.set(id, setTimeout(() => removeNotification(id), duration));
    }, [removeNotification]);

    const addNotification = useCallback(({ type = 'info', title, message, duration = 8000, action, copyable }: AddNotificationParams): number => {
        const id = ++notificationId;
        open.current.add(id);
        setNotifications(prev => [...prev, { id, type, title, message, createdAt: Date.now(), action, copyable }]);
        schedule(id, duration);
        return id;
    }, [schedule]);

    const updateNotification = useCallback((id: number, { type = 'info', title, message, duration = 8000, action, copyable }: AddNotificationParams): void => {
        if (!open.current.has(id)) return;
        setNotifications(prev => prev.map(n => (n.id === id ? { ...n, type, title, message, action, copyable } : n)));
        schedule(id, duration);
    }, [schedule]);

    const contextValue: NotificationContextValue = useMemo(() => ({
        notifications, alerts, recordAlerts, readAlerts, dismissAlerts,
        addNotification,
        updateNotification,
        removeNotification,
    }), [notifications, alerts, recordAlerts, readAlerts, dismissAlerts, addNotification, updateNotification, removeNotification]);

    return (
        <NotificationContext.Provider value={contextValue}>
            {children}
        </NotificationContext.Provider>
    );
};

export const useNotification = (): NotificationContextValue => {
    const context = useContext(NotificationContext);
    if (!context) {
        throw new Error('useNotification must be used within a NotificationProvider');
    }
    return context;
};
