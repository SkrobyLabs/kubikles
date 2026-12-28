// Provider availability is the saved setup status, separate from a live model test.
export default function ProviderStatusDot({ available }: { available: boolean }) {
    return <span aria-hidden="true" data-ready={available}
        className={`inline-block w-2 h-2 shrink-0 rounded-full ${available ? 'bg-green-500' : 'bg-yellow-500'}`} />;
}
