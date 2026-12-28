import { createContext, useContext } from 'react';

// Nested history tabs override the live list source. Keep the label separate
// from numeric row records so a selection change does not rebuild columns.
export const MetricSourceContext = createContext<string | undefined>(undefined);

export function MetricSourceCaption() {
    const source = useContext(MetricSourceContext);
    return source ? <div className="mb-1 max-w-44 whitespace-normal break-words text-[11px] text-gray-400">{source}</div> : null;
}
