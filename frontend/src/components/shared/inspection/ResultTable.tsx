import React, { useState } from 'react';

// Keep large secondary result sets bounded and keyboard accessible. Main
// resource lists retain their own windowing, selection and column settings.
export function ResultTable<T>({ title, headers, rows, render, size = 50, empty = 'No matching objects.' }: {
    title: string; headers: React.ReactNode[]; rows: T[]; render: (item: T, index: number) => React.ReactElement;
    size?: number; empty?: string;
}) {
    const [offset, setOffset] = useState(0);
    if (!rows.length) return <p className="inspection-message">{empty}</p>;
    const start = Math.min(offset, Math.floor((rows.length - 1) / size) * size);
    const end = Math.min(start + size, rows.length);
    return <>
        {rows.length > size && <div className="inspection-line">
            <button className="workspace-control" disabled={!start} onClick={() => setOffset(start - size)}>Previous</button>
            <span className="inspection-message" role="status">{start + 1}–{end} of {rows.length}</span>
            <button className="workspace-control" disabled={end === rows.length} onClick={() => setOffset(end)}>Next</button>
        </div>}
        <div className="inspection-table" role="region" aria-label={title} tabIndex={0}>
            <table aria-label={title}>
                <thead><tr>{headers.map((label, i) => <th scope="col" key={i}>{label}</th>)}</tr></thead>
                <tbody>{rows.slice(start, end).map(render)}</tbody>
            </table>
        </div>
    </>;
}
