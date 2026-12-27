import { lazy } from 'react';
import type { PluginUI } from './runtime';

export default {
    PodFiles: lazy(() => import('~/components/shared/PodFileBrowser')),
} satisfies PluginUI;
