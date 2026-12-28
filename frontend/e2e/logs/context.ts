const query = new URLSearchParams(location.search);
const config = { getConfig: () => undefined };
export const useConfig = () => config;
export const cluster = {
    currentContext: query.get('context') || 'first', currentNamespace: 'demo', namespaces: ['demo'],
    connectionMode: query.has('polling') ? 'polling' : 'streaming',
};
export const useK8s = () => cluster;
