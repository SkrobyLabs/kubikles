import { useState } from 'react';
import { savedNamespaces } from '~/utils/contextTabs';

type Props = {
    contexts: string[];
    choose: (name: string) => Promise<{ ok: boolean }>;
};

export default function StartupContext({ contexts, choose }: Props) {
    const [query, setQuery] = useState('');
    const [pending, setPending] = useState('');
    const [failed, setFailed] = useState('');
    const matches = contexts.filter(name => name.toLowerCase().includes(query.trim().toLowerCase()));
    return <main className="startup-context">
        <section className="inspection-card" aria-label="Select startup context">
            <h1>Choose a context</h1>
            <p>Open a cluster to load its resources. You can change startup behavior under Settings → App.</p>
            <input className="workspace-filter" type="search" placeholder="Filter contexts" aria-label="Filter contexts" autoFocus
                value={query} onChange={event => setQuery(event.target.value)}/>
            {failed && <p role="alert" className="inspection-warning">Unable to open {failed}. Try again or choose another context.</p>}
            <div className="overflow-auto">
                {matches.map(name => <button type="button" key={name} disabled={!!pending} onClick={async () => {
                    setFailed('');
                    setPending(name);
                    try {
                        const result = await choose(name);
                        if (!result.ok) setFailed(name);
                    } catch { setFailed(name); } finally { setPending(''); }
                }}>
                    <strong>{name}</strong>
                    <span>{pending === name ? 'Connecting…' : savedNamespaces(name).map(ns => ns === '*' ? 'All namespaces' : ns).join(', ')}</span>
                </button>)}
                {!matches.length && <p>No contexts match this filter.</p>}
            </div>
        </section>
    </main>;
}
