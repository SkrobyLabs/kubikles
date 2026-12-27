import { lazy, Suspense, useEffect, useState } from 'react';
import { GetAllCertificateInfo } from 'wailsjs/go/app/App';
import type { app } from 'wailsjs/go/models';
import { useNotification } from '~/context';
import { CertificateBadge, makeCertificateCacheEntry } from './certificateBadge';

const CertificateModal = lazy(() => import('./CertificateModal'));

interface ParsedChain {
    text: string;
    certificates: app.CertificateInfo[];
    error?: string;
}

export default function CertificateAction({ text }: { text: string }) {
    const [chain, setChain] = useState<ParsedChain>();
    const [open, setOpen] = useState(false);
    const { addNotification } = useNotification();

    useEffect(() => {
        setOpen(false);
        let current = true;
        // Avoid parsing each keystroke or accepting a late result for an edited row.
        const timer = setTimeout(async () => {
            try {
                const certificates = await GetAllCertificateInfo(text);
                if (!certificates?.length) throw new Error('No valid certificates found');
                if (current) setChain({ text, certificates });
            } catch (err) {
                if (current) setChain({ text, certificates: [], error: String(err) });
            }
        }, 150);
        return () => { current = false; clearTimeout(timer); };
    }, [text]);

    if (chain?.text !== text) return null;
    const error = chain.error;
    if (error) {
        return (
            <button type="button" className="block mt-1.5 text-xs text-amber-400 hover:underline"
                onClick={() => addNotification({ type: 'error', title: 'Failed to parse certificate', message: error })}>
                Invalid certificate
            </button>
        );
    }
    return (
        <div className="mt-1.5">
            <CertificateBadge cacheEntry={makeCertificateCacheEntry(chain.certificates)} onClick={() => setOpen(true)} />
            {open && (
                <Suspense fallback={null}>
                    <CertificateModal certificates={chain.certificates} pemData={text} onClose={() => setOpen(false)} />
                </Suspense>
            )}
        </div>
    );
}
