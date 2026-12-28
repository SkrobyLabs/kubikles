import React, { useEffect, useState } from 'react';
import { CertificateMatches } from '../CertificateMatches';
import { chainInfo } from './chain';
import { createPortal } from 'react-dom';
import {
    XMarkIcon,
    ClipboardDocumentIcon,
    CheckIcon,
    ShieldCheckIcon,
    ExclamationTriangleIcon,
    XCircleIcon,
    ClockIcon,
    ChevronDoubleLeftIcon,
    ChevronDoubleRightIcon,
    ChevronLeftIcon,
    ChevronRightIcon
} from '@heroicons/react/24/outline';

// Copy button with feedback
function CopyButton({ value, className = '' }: { value: any; className?: string }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err: any) {
            console.error('Failed to copy:', err);
        }
    };

    return (
        <button
            onClick={handleCopy}
            className={`p-1 text-gray-500 hover:text-gray-300 transition-colors ${className}`}
            title="Copy to clipboard"
        >
            {copied ? (
                <CheckIcon className="h-4 w-4 text-green-400" />
            ) : (
                <ClipboardDocumentIcon className="h-4 w-4" />
            )}
        </button>
    );
}

// Value row with optional copy button
function ValueRow({ label, value, showCopy = false, mono = false, muted = false }: { label: any; value: any; showCopy?: boolean; mono?: boolean; muted?: boolean }) {
    if (!value) return null;
    return (
        <div className="flex items-start justify-between gap-2 py-1">
            <span className="text-xs text-gray-500 shrink-0">{label}</span>
            <div className="flex items-center gap-1 min-w-0">
                <span className={`text-sm text-right truncate ${mono ? 'font-mono' : ''} ${muted ? 'text-gray-500' : 'text-gray-200'}`}>
                    {value}
                </span>
                {showCopy && <CopyButton value={value} />}
            </div>
        </div>
    );
}

// Badge/chip component
function Badge({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return (
        <span className={`inline-flex items-center px-2 py-0.5 text-xs rounded border ${className}`}>
            {children}
        </span>
    );
}

// SAN item with type badge
function SANItem({ type, value }: { type: string; value: any }) {
    const typeColors: Record<string, string> = {
        DNS: 'bg-blue-900/30 text-blue-400 border-blue-500/30',
        IP: 'bg-purple-900/30 text-purple-400 border-purple-500/30',
        Email: 'bg-amber-900/30 text-amber-400 border-amber-500/30',
    };

    return (
        <div className="flex items-center justify-between gap-2 py-1.5 px-2 bg-background rounded">
            <div className="flex items-center gap-2 min-w-0">
                <Badge className={typeColors[type] || 'bg-gray-800 text-gray-400 border-gray-600'}>
                    {type}
                </Badge>
                <span className="text-sm font-mono text-gray-200 truncate">{value}</span>
            </div>
            <CopyButton value={value} />
        </div>
    );
}

export default function CertificateModal({ certificates, pemData, onClose }: { certificates: any; pemData: any; onClose: any }) {
    const [showRaw, setShowRaw] = useState(false);
    const [expiredOnly, setExpiredOnly] = useState(false);
    const [pemCopied, setPemCopied] = useState(false);
    const [currentIndex, setCurrentIndex] = useState(0);
    const [currentInput, setCurrentInput] = useState('1');

    // Handle both single cert (legacy) and array of certs
    const certArray = Array.isArray(certificates) ? certificates : (certificates ? [certificates] : []);
    const totalCerts = certArray.length;
    const hasMultiple = totalCerts > 1;
    const isExpiredOrCriticalCert = (cert: any) => cert?.isExpired || cert?.daysUntilExpiry <= 7;
    const allNavigationCerts = certArray.map((cert: any, originalIndex: number) => ({ cert, originalIndex }));
    const visibleCerts = expiredOnly ? allNavigationCerts.filter(({ cert }) => isExpiredOrCriticalCert(cert)) : allNavigationCerts;
    const activeTotal = visibleCerts.length;

    useEffect(() => {
        if (activeTotal === 0 && currentIndex !== 0) {
            setCurrentIndex(0);
            return;
        }
        if (activeTotal > 0 && currentIndex >= activeTotal) {
            setCurrentIndex(activeTotal - 1);
        }
    }, [activeTotal, currentIndex]);

    useEffect(() => {
        setCurrentInput(activeTotal === 0 ? '0' : String(currentIndex + 1));
    }, [activeTotal, currentIndex]);

    useEffect(() => {
        const handle = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) {
                event.stopPropagation();
                event.preventDefault();
                onClose();
            }
        };
        window.addEventListener('keydown', handle, true);
        return () => window.removeEventListener('keydown', handle, true);
    }, [onClose]);

    if (certArray.length === 0 || !certArray[0]?.isCertificate) return null;

    const visibleItem = visibleCerts[currentIndex];
    const certInfo = visibleItem?.cert;
    const originalIndex = visibleItem?.originalIndex ?? currentIndex;

    const goToIndex = (index: number) => {
        if (activeTotal === 0) return;
        const nextIndex = Math.min(activeTotal - 1, Math.max(0, index));
        setCurrentIndex(nextIndex);
    };

    const restoreCurrentInput = () => {
        setCurrentInput(activeTotal === 0 ? '0' : String(currentIndex + 1));
    };

    const commitCurrentInput = () => {
        const parsedIndex = Number(currentInput);
        if (Number.isInteger(parsedIndex) && parsedIndex > 0 && parsedIndex <= activeTotal) {
            goToIndex(parsedIndex - 1);
            return;
        }

        restoreCurrentInput();
    };

    const handleExpiredOnlyChange = (checked: boolean) => {
        if (checked) {
            setExpiredOnly(true);
            setCurrentIndex(0);
            return;
        }

        setExpiredOnly(false);
        setCurrentIndex(originalIndex);
    };

    const handleCurrentInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            commitCurrentInput();
            e.currentTarget.blur();
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            restoreCurrentInput();
            e.currentTarget.blur();
        }
    };

    const info = certInfo && chainInfo(certArray, originalIndex);

    // Determine status
    const getStatus = () => {
        if (certInfo.isExpired) {
            return {
                label: 'EXPIRED',
                icon: XCircleIcon,
                color: 'bg-red-900/50 border-red-500/50 text-red-400',
                barColor: 'bg-red-500'
            };
        }
        if (certInfo.isNotYetValid) {
            return {
                label: 'NOT YET VALID',
                icon: ClockIcon,
                color: 'bg-gray-800/50 border-gray-500/50 text-gray-400',
                barColor: 'bg-gray-500'
            };
        }
        if (certInfo.daysUntilExpiry <= 7) {
            return {
                label: 'CRITICAL',
                icon: ExclamationTriangleIcon,
                color: 'bg-red-900/50 border-red-500/50 text-red-400',
                barColor: 'bg-red-500'
            };
        }
        if (certInfo.daysUntilExpiry <= 30) {
            return {
                label: 'EXPIRING SOON',
                icon: ExclamationTriangleIcon,
                color: 'bg-amber-900/50 border-amber-500/50 text-amber-400',
                barColor: 'bg-amber-500'
            };
        }
        return {
            label: 'VALID',
            icon: ShieldCheckIcon,
            color: 'bg-emerald-900/50 border-emerald-500/50 text-emerald-400',
            barColor: 'bg-emerald-500'
        };
    };

    const status = certInfo ? getStatus() : null;
    const StatusIcon = status?.icon;

    // Format expiry text
    const getExpiryText = () => {
        if (certInfo.isExpired) {
            return `Expired ${Math.abs(certInfo.daysUntilExpiry)} days ago`;
        }
        if (certInfo.isNotYetValid) {
            return 'Not yet valid';
        }
        if (certInfo.daysUntilExpiry === 0) return 'Expires today';
        if (certInfo.daysUntilExpiry === 1) return 'Expires tomorrow';
        return `Expires in ${certInfo.daysUntilExpiry} days`;
    };

    // Format dates
    const formatDate = (isoDate: any) => {
        try {
            const date = new Date(isoDate);
            return date.toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                timeZoneName: 'short'
            });
        } catch {
            return isoDate;
        }
    };

    // Copy PEM handler
    const handleCopyPem = async () => {
        try {
            await navigator.clipboard.writeText(pemData);
            setPemCopied(true);
            setTimeout(() => setPemCopied(false), 2000);
        } catch (err: any) {
            console.error('Failed to copy PEM:', err);
        }
    };

    // Collect all SANs
    const allSANs = [
        ...(certInfo?.dnsNames || []).map((v: any) => ({ type: 'DNS', value: v })),
        ...(certInfo?.ipAddresses || []).map((v: any) => ({ type: 'IP', value: v })),
        ...(certInfo?.emailAddresses || []).map((v: any) => ({ type: 'Email', value: v })),
    ];

    return createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" role="dialog" aria-label="Certificate details" aria-modal="true">
            <div className="absolute inset-0 bg-black/60" onClick={onClose} />
            <div className="relative bg-surface border border-border rounded-lg shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
                {/* Header */}
                <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-border shrink-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0">
                        <h2 className="text-lg font-medium text-white">Certificate Details</h2>
                        {hasMultiple && (
                            <div className="flex flex-wrap items-center gap-1">
                                <button
                                    onClick={() => goToIndex(0)}
                                    disabled={activeTotal === 0 || currentIndex === 0}
                                    className="p-1 text-gray-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                                    title="First certificate"
                                >
                                    <ChevronDoubleLeftIcon className="h-4 w-4" />
                                </button>
                                <button
                                    onClick={() => goToIndex(currentIndex - 1)}
                                    disabled={activeTotal === 0 || currentIndex === 0}
                                    className="p-1 text-gray-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                                    title="Previous certificate"
                                >
                                    <ChevronLeftIcon className="h-4 w-4" />
                                </button>
                                <input
                                    type="number"
                                    min={activeTotal === 0 ? 0 : 1}
                                    max={activeTotal}
                                    value={currentInput}
                                    onChange={(e) => setCurrentInput(e.target.value)}
                                    onBlur={commitCurrentInput}
                                    onKeyDown={handleCurrentInputKeyDown}
                                    disabled={activeTotal === 0}
                                    className="w-14 px-2 py-1 text-sm text-center bg-background border border-border text-text rounded focus:border-primary"
                                    aria-label="Current certificate number"
                                />
                                <span className="text-sm text-text-muted whitespace-nowrap">
                                    / {activeTotal}
                                </span>
                                <button
                                    onClick={() => goToIndex(currentIndex + 1)}
                                    disabled={activeTotal === 0 || currentIndex === activeTotal - 1}
                                    className="p-1 text-gray-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                                    title="Next certificate"
                                >
                                    <ChevronRightIcon className="h-4 w-4" />
                                </button>
                                <button
                                    onClick={() => goToIndex(activeTotal - 1)}
                                    disabled={activeTotal === 0 || currentIndex === activeTotal - 1}
                                    className="p-1 text-gray-400 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                                    title="Last certificate"
                                >
                                    <ChevronDoubleRightIcon className="h-4 w-4" />
                                </button>
                                {certInfo && (
                                    <span className="text-xs px-2 py-0.5 rounded bg-surface-light text-gray-400 ml-1">
                                        {info.label}
                                    </span>
                                )}
                                <label className="ml-2 flex items-center gap-1.5 text-xs text-gray-400 whitespace-nowrap">
                                    <input
                                        type="checkbox"
                                        checked={expiredOnly}
                                        onChange={(e) => handleExpiredOnlyChange(e.target.checked)}
                                        className="w-3 h-3 rounded border-gray-600 bg-background text-primary focus:ring-primary"
                                    />
                                    expired only
                                </label>
                            </div>
                        )}
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1 text-gray-400 hover:text-white transition-colors"
                    >
                        <XMarkIcon className="h-5 w-5" />
                    </button>
                </div>

                {/* Content - Scrollable */}
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {!certInfo ? (
                        <div className="rounded-lg border border-border bg-surface-light p-4 text-sm text-gray-400">
                            No expired certificates
                        </div>
                    ) : showRaw ? (
                        /* Raw PEM view */
                        <div className="bg-background rounded-lg p-4">
                            <pre className="text-xs font-mono text-gray-300 whitespace-pre-wrap break-all">
                                {pemData}
                            </pre>
                        </div>
                    ) : (
                        <>
                            <section className="inspection-card">
                                <h3>Bundle · {totalCerts}</h3>
                                <div className="inspection-table">
                                    <table aria-label="Certificates by issuer and lifetime"><thead><tr>
                                        <th>Subject</th><th>Issuer</th><th>Lifetime</th>
                                    </tr></thead>
                                    <tbody>{visibleCerts.map(({ cert, originalIndex: position }, i) =>
                                        <tr key={position} className={i === currentIndex ? 'bg-surface-light' : ''}>
                                            <td className="wrap"><button aria-pressed={i === currentIndex} className="inspection-link"
                                                onClick={() => goToIndex(i)}>{position + 1} · {cert.subject?.commonName || cert.subjectRaw || 'Unnamed'}</button></td>
                                            <td className="wrap">{cert.issuer?.commonName || cert.issuerRaw || 'Unknown'}</td>
                                            <td title={formatDate(cert.notBefore) + ' – ' + formatDate(cert.notAfter)}>
                                                {cert.isExpired ? 'Expired' : cert.isNotYetValid ? 'Not yet valid' : cert.daysUntilExpiry + 'd left'}
                                            </td>
                                        </tr>)}</tbody></table>
                                </div>
                                {info.missing && <p role="status" className="inspection-message warning">
                                    Issuer absent from the bundle. A missing intermediate is possible. Roots are often omitted.
                                </p>}
                                {info.parents.map((index: number) => <button key={index} className="inspection-link mr-2 mt-2"
                                    onClick={() => { setExpiredOnly(false); setCurrentIndex(index); }}>Inspect possible issuer · {index + 1}</button>)}
                                <p className="inspection-message">Links use issuer and subject names. Trust and signatures have not been checked.</p>
                            </section>
                            <CertificateMatches names={certInfo.dnsNames} />
                            {/* Status Banner */}
                            <div className={`rounded-lg border p-4 ${status?.color}`}>
                                <div className="flex items-center justify-between mb-2">
                                    <div className="flex items-center gap-2">
                                        {StatusIcon && <StatusIcon className="h-5 w-5" />}
                                        <span className="font-medium">{status?.label}</span>
                                    </div>
                                    <span className="text-sm">{getExpiryText()}</span>
                                </div>
                                {/* Progress bar */}
                                <div className="relative h-2 bg-black/30 rounded-full overflow-hidden">
                                    <div
                                        className={`absolute inset-y-0 left-0 ${status?.barColor} transition-all`}
                                        style={{ width: `${Math.min(100, Math.max(0, certInfo.validityPercentage))}%` }}
                                    />
                                </div>
                                <div className="flex justify-between mt-1 text-xs opacity-75">
                                    <span>{formatDate(certInfo.notBefore).split(',')[0]}</span>
                                    <span>{certInfo.validityPercentage}% elapsed</span>
                                    <span>{formatDate(certInfo.notAfter).split(',')[0]}</span>
                                </div>
                            </div>

                            {/* Subject / Issuer Grid */}
                            <div className="grid grid-cols-2 gap-4">
                                {/* Subject */}
                                <div className="bg-surface-light rounded-lg p-3">
                                    <h3 className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Subject</h3>
                                    <div className="flex items-center gap-1 mb-1">
                                        <span className="text-sm font-medium text-gray-200 truncate" title={certInfo.subject.commonName}>
                                            {certInfo.subject.commonName || '(none)'}
                                        </span>
                                        {certInfo.subject.commonName && <CopyButton value={certInfo.subject.commonName} />}
                                    </div>
                                    {certInfo.subject.organization && (
                                        <div className="text-xs text-gray-500">{certInfo.subject.organization}</div>
                                    )}
                                    {certInfo.subject.organizationalUnit && (
                                        <div className="text-xs text-gray-500">{certInfo.subject.organizationalUnit}</div>
                                    )}
                                </div>

                                {/* Issuer */}
                                <div className="bg-surface-light rounded-lg p-3">
                                    <h3 className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Issuer</h3>
                                    <div className="flex items-center gap-1 mb-1">
                                        <span className="text-sm font-medium text-gray-200 truncate" title={certInfo.issuer.commonName}>
                                            {certInfo.issuer.commonName || '(none)'}
                                        </span>
                                        {certInfo.issuer.commonName && <CopyButton value={certInfo.issuer.commonName} />}
                                    </div>
                                    {certInfo.issuer.organization && (
                                        <div className="text-xs text-gray-500">{certInfo.issuer.organization}</div>
                                    )}
                                    {certInfo.issuer.country && (
                                        <div className="text-xs text-gray-500">{certInfo.issuer.country}</div>
                                    )}
                                </div>
                            </div>

                            {/* SANs */}
                            {allSANs.length > 0 && (
                                <div className="bg-surface-light rounded-lg p-3">
                                    <div className="flex items-center justify-between mb-2">
                                        <h3 className="text-xs font-medium text-gray-400 uppercase tracking-wide">
                                            Subject Alternative Names
                                        </h3>
                                        <span className="text-xs text-gray-500">{allSANs.length} {allSANs.length === 1 ? 'name' : 'names'}</span>
                                    </div>
                                    <div className="space-y-1 max-h-32 overflow-y-auto">
                                        {allSANs.map((san: any, i: number) => (
                                            <SANItem key={i} type={san.type} value={san.value} />
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Key Info / Usage Grid */}
                            <div className="grid grid-cols-2 gap-4">
                                {/* Key Info */}
                                <div className="bg-surface-light rounded-lg p-3">
                                    <h3 className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Key Info</h3>
                                    <div className="space-y-0.5">
                                        <ValueRow
                                            label="Algorithm"
                                            value={certInfo.publicKey?.algorithm}
                                        />
                                        <ValueRow
                                            label="Size"
                                            value={certInfo.publicKey?.size ? `${certInfo.publicKey.size} bits` : undefined}
                                        />
                                        <ValueRow
                                            label="Signature"
                                            value={certInfo.signatureAlgorithm}
                                        />
                                    </div>
                                </div>

                                {/* Key Usage */}
                                <div className="bg-surface-light rounded-lg p-3">
                                    <h3 className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Key Usage</h3>
                                    <div className="flex flex-wrap gap-1">
                                        {(certInfo.keyUsage || []).map((usage: any, i: number) => (
                                            <Badge key={i} className="bg-zinc-800 text-zinc-300 border-zinc-600">
                                                {usage}
                                            </Badge>
                                        ))}
                                        {(certInfo.extKeyUsage || []).map((usage: any, i: number) => (
                                            <Badge key={`ext-${i}`} className="bg-blue-900/30 text-blue-400 border-blue-500/30">
                                                {usage.replace(' Authentication', ' Auth')}
                                            </Badge>
                                        ))}
                                        {(!certInfo.keyUsage?.length && !certInfo.extKeyUsage?.length) && (
                                            <span className="text-xs text-gray-500">None specified</span>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Fingerprints */}
                            <div className="bg-surface-light rounded-lg p-3">
                                <h3 className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2">Fingerprints</h3>
                                <div className="space-y-2">
                                    <div className="flex items-start justify-between gap-2">
                                        <span className="text-xs text-gray-500 shrink-0">SHA-256</span>
                                        <div className="flex items-center gap-1 min-w-0">
                                            <span className="text-xs font-mono text-gray-300 truncate" title={certInfo.fingerprintSHA256}>
                                                {certInfo.fingerprintSHA256}
                                            </span>
                                            <CopyButton value={certInfo.fingerprintSHA256} />
                                        </div>
                                    </div>
                                    <div className="flex items-start justify-between gap-2">
                                        <span className="text-xs text-gray-500 shrink-0">SHA-1</span>
                                        <div className="flex items-center gap-1 min-w-0">
                                            <span className="text-xs font-mono text-gray-500 truncate" title={certInfo.fingerprintSHA1}>
                                                {certInfo.fingerprintSHA1}
                                            </span>
                                            <CopyButton value={certInfo.fingerprintSHA1} className="opacity-50" />
                                        </div>
                                    </div>
                                    <div className="flex items-start justify-between gap-2">
                                        <span className="text-xs text-gray-500 shrink-0">Serial</span>
                                        <div className="flex items-center gap-1 min-w-0">
                                            <span className="text-xs font-mono text-gray-300 truncate" title={certInfo.serialNumber}>
                                                {certInfo.serialNumber}
                                            </span>
                                            <CopyButton value={certInfo.serialNumber} />
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between px-4 py-3 border-t border-border shrink-0">
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleCopyPem}
                            className="px-3 py-1.5 text-sm text-gray-400 hover:text-white hover:bg-surface-light rounded transition-colors"
                        >
                            {pemCopied ? 'Copied!' : 'Copy PEM'}
                        </button>
                        <button
                            onClick={() => setShowRaw(!showRaw)}
                            className={`px-3 py-1.5 text-sm rounded transition-colors ${
                                showRaw
                                    ? 'bg-primary text-white'
                                    : 'text-gray-400 hover:text-white hover:bg-surface-light'
                            }`}
                        >
                            {showRaw ? 'Show Details' : 'View Raw'}
                        </button>
                    </div>
                    <button
                        onClick={onClose}
                        className="px-4 py-1.5 text-sm bg-surface-light hover:bg-surface-hover text-gray-300 rounded transition-colors"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
}
