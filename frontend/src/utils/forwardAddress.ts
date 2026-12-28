export type BoundForward = { localAddress?: string; localPort: number; https?: boolean };

export function localEndpoint(config: BoundForward) {
    const host = config.localAddress === '::1' ? '[::1]' : config.localAddress === '127.0.0.1' ? '127.0.0.1' : 'localhost';
    return host + ':' + (config.localPort || '…');
}

export function forwardURL(config: BoundForward) {
    return (config.https ? 'https://' : 'http://') + localEndpoint(config);
}

export function hasListener(status?: string | null) {
    return ['running', 'starting', 'reconnecting', 'stopping'].includes(status || '');
}
