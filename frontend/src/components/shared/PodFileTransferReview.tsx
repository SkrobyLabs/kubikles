import React, { useEffect, useRef, useState } from 'react';
import type { app } from 'wailsjs/go/models';
import { canChangePath, type ContainerStorage, transferFiles } from '~/lib/podFiles';

export type Transfer = { operation: 'upload'; paths: string[] } | { operation: 'download'; entries: app.PodFileInfo[] };
export type ReviewedUpload = ReturnType<typeof transferFiles>[number];

type Props = {
    request: Transfer;
    scope: app.PodFileScope;
    storage?: ContainerStorage;
    directory: string;
    files: app.PodFileInfo[];
    onCancel: () => void;
    onAccept: (checked: ReviewedUpload[]) => void;
};

export function PodFileTransferReview({ request, scope, directory, storage, files, onCancel, onAccept }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [approved, setApproved] = useState<string[]>([]);
    const uploads = request.operation === 'upload' ? transferFiles(request.paths, files.map(f => f.name)) : [];
    const included = uploads.filter(item => !item.duplicate && !!item.name && canChangePath(storage,directory + item.name) &&
        (!item.conflict || approved.includes(item.name)));
    const upload = request.operation === 'upload';
    useEffect(() => {
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, []);
    return <dialog ref={dialog} aria-label="Review transfer" className="workspace-dialog" onCancel={e => { e.preventDefault(); onCancel(); }}>
        <header><h2>{upload ? 'Review upload' : 'Review download'}</h2>
            <span>{scope.mode === 'helper' ? 'Helper filesystem' : 'Pod exec'}</span>
        </header>
        <div className="draft-target"><strong>{scope.context} / {scope.namespace} / {scope.pod} / {scope.container}</strong>
            <code>{directory}</code>
        </div>
        <div className="overflow-auto p-4 space-y-3">
            {request.operation === 'upload' ? uploads.map((item, i) => {
                const readOnly = !canChangePath(storage, directory + item.name);
                return <div key={i} className="inspection-card break-all">
                    <span>{item.local}</span><p>→ <strong>{directory + item.name}</strong></p>
                    {item.duplicate || readOnly ? <span className="inspection-warning">{readOnly ? 'Read only' : 'Duplicate destination'} · Skipped</span>
                        : item.conflict ? <label className="inspection-line inspection-warning">
                            <input type="checkbox" checked={approved.includes(item.name)} onChange={e => setApproved(e.target.checked
                                ? [...approved,item.name] : approved.filter(name => name !== item.name))}/>
                            Replace existing file or merge folder
                        </label> : 'New destination'}
                </div>;
            }) : <>
                <p>{request.entries.length > 1 || request.entries[0]?.isDir ? 'Save as a tar.gz archive.' : 'Save one file.'} Choose the local destination in the system dialog.</p>
                {request.entries.map(item => <p key={item.name}><code>{directory + item.name}</code></p>)}
            </>}
        </div>
        <footer>
            <span>{upload ? included.length + ' of ' + uploads.length + ' queued' : 'Desktop only'}</span>
            <button onClick={onCancel}>Cancel</button>
            <button disabled={upload && !included.length} className="workspace-primary" onClick={() => onAccept(included)}>
                {upload ? 'Upload ' + included.length : 'Choose destination'}
            </button>
        </footer>
    </dialog>;
}
