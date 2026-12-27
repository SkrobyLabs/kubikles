import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { viewLabel } from '~/lib/links/kinds';
import { usePluginPages } from './pages';
import { PluginBoundary } from './PluginBoundary';

const loading = (
    <div role="status" aria-live="polite" className="flex h-full items-center justify-center text-gray-400">
        Loading view…
    </div>
);

// Mount on first visit. Retained pages can keep a local provider alive while
// their view is hidden. Removing the contribution drops all of its state.
function PageSlot({ name, visible, children }: { name: string; visible: boolean; children: ReactNode }) {
    const [visited, setVisited] = useState(visible);
    useEffect(() => {
        if (visible) setVisited(true);
    }, [visible]);
    if (!visible && !visited) return null;
    return (
        <div className={visible ? 'contents' : 'hidden'}>
            <PluginBoundary name={name}>
                <Suspense fallback={loading}>{children}</Suspense>
            </PluginBoundary>
        </div>
    );
}

export function PluginPageOutlet({ view, renderCore }: { view: string; renderCore: () => ReactNode }) {
    const { pages, keepMounted, menu } = usePluginPages();
    return (
        <>
            {!pages.has(view) && <Suspense key={view} fallback={loading}>{renderCore()}</Suspense>}
            {Array.from(pages, ([id, Page]) => (id === view || keepMounted.has(id)) && (
                <PageSlot key={id} name={menu[id]?.label ?? viewLabel(id)} visible={id === view}>
                    <Page isVisible={id === view} />
                </PageSlot>
            ))}
        </>
    );
}
