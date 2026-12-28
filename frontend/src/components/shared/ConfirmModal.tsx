import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useUI } from '~/context';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';

export default function ConfirmModal() {
    const { modal, closeModal } = useUI();
    const [loading, setLoading] = useState(false);

    if (!modal) return null;

    const { title, content, onConfirm, confirmText = 'Confirm', confirmStyle = 'danger' } = modal;

    const handleConfirm = async () => {
        if (onConfirm) {
            setLoading(true);
            try {
                await onConfirm();
            } finally {
                setLoading(false);
            }
        }
    };

    const handleCancel = () => {
        if (loading) return;
        closeModal();
    };

    const confirmButtonClass = confirmStyle === 'danger'
        ? 'bg-red-600 hover:bg-red-700 text-white'
        : 'bg-blue-600 hover:bg-blue-700 text-white';

    return createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center" role="dialog" aria-label={title} aria-modal="true" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); handleCancel(); } }}>
            <div className="absolute inset-0 bg-black/50" onClick={handleCancel} />
            <div className="relative bg-surface text-text border border-border rounded-lg shadow-xl max-w-md w-full mx-4">
                <div className="p-4">
                    <div className="flex items-start gap-3">
                        <div className="flex-shrink-0">
                            <ExclamationTriangleIcon className="h-6 w-6 inspection-warning" />
                        </div>
                        <div className="flex-1">
                            <h3 className="text-base font-semibold text-text mb-2">{title}</h3>
                            <div className="text-sm text-text break-words">{content}</div>
                        </div>
                    </div>
                </div>
                <div className="flex justify-end gap-2 px-4 py-3 border-t border-border">
                    <button
                        onClick={handleCancel}
                        autoFocus
                        disabled={loading}
                        className="workspace-control"
                    >
                        Cancel
                    </button>
                    {onConfirm && (
                        <button
                            onClick={handleConfirm}
                            disabled={loading}
                            className={`px-4 py-2 text-sm rounded transition-colors disabled:opacity-50 ${confirmButtonClass} flex items-center gap-2`}
                        >
                            {loading && <div className="animate-spin rounded-full h-3.5 w-3.5 border-b-2 border-white"></div>}
                            {confirmText}
                        </button>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
}
