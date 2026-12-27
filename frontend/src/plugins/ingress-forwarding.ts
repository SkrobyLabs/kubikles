import { lazy } from 'react';
import type { PluginUI } from './runtime';

export default {
    pages: {
        ingressforwards: lazy(() => import('~/features/ingressforwards/IngressForwardList')),
    },
    offlinePages: true,
    IngressForwardControls: lazy(() => import('~/features/ingressforwards/IngressForwardControls')),
} satisfies PluginUI;
