import { lazy } from 'react';
import type { PluginUI } from '../runtime';
import type { helmMenu } from './menu';

const pages = {
    helmreleases: lazy(() => import('~/features/helm/releases/HelmReleaseList')),
    helmrepos: lazy(() => import('~/features/helm/repos/HelmRepoList')),
} satisfies Record<keyof typeof helmMenu, React.ComponentType<{ isVisible: boolean }>>;

export default { pages } satisfies PluginUI;
