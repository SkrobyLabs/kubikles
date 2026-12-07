import React from 'react';
import Logger from '~/utils/Logger';
import { errorText } from '~/lib/links/follow';

/**
 * Keeps an error in a Kubikles link component inside it: the component disappears and the rest of
 * the app keeps working. Errors in event handlers and promises do not reach a boundary; the link
 * components catch those themselves.
 */
export default class LinkBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    componentDidCatch(error: unknown, info: React.ErrorInfo): void {
        Logger.error('Kubikles link component failed', { error: errorText(error), stack: info.componentStack }, 'ui');
    }

    render(): React.ReactNode {
        return this.state.failed ? null : this.props.children;
    }
}
