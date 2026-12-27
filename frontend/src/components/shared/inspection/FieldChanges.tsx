import React, { useMemo, useState } from 'react';
import { fieldChanges } from './changes';

function display(value: unknown) {
    if (value === undefined) return <span className="text-gray-500">Absent</span>;
    const text = typeof value === 'string' && value ? value : JSON.stringify(value);
    return <code className="whitespace-pre-wrap break-all">{text}</code>;
}

export default function FieldChanges({ before, after, left, right, mask, onSelect }: {
    before: unknown; after: unknown; left: string; right: string;
    mask?: (path: string) => boolean; onSelect?: (path: string) => void;
}) {
    const changes = useMemo(() => fieldChanges(before, after), [before, after]);
    const [limit, setLimit] = useState(25);
    if (!changes.length) return <p className="inspection-message">No field differences.</p>;
    return <div className="inspection-table">
        <table aria-label="Changed fields"><thead><tr><th>Field · {changes.length}</th><th>{left}</th><th>{right}</th></tr></thead>
            <tbody>{changes.slice(0, limit).map(change => {
                const value = (v: unknown) => v !== undefined && mask?.(change.path) ? 'Masked' : display(v);
                return <tr key={change.path}>
                    <td className="wrap">{onSelect ? <button className="inspection-link" onClick={() => onSelect(change.path)}>{change.path}</button> :
                        <code>{change.path}</code>}</td>
                    <td className="wrap">{value(change.before)}</td><td className="wrap">{value(change.after)}</td>
                </tr>;
            })}</tbody>
        </table>
        {limit < changes.length && <button className="inspection-link mt-2" onClick={() => setLimit(n => n + 50)}>More changes</button>}
    </div>;
}
