import React, { useMemo } from 'react';
import yaml from 'js-yaml';
import FieldChanges from '~/components/shared/inspection/FieldChanges';
import { ResultTable } from '~/components/shared/inspection/ResultTable';
import { reviewChanges, type RenderedSet } from './manifestReview';

export function Artifact({ value }: { value: string }) {
    return <pre className="helm-artifact">{value || 'No recorded content.'}</pre>;
}

export function ChangeReview({ current, proposed, left = 'Deployed', right = 'Proposed' }: {
    current?: RenderedSet; proposed: RenderedSet; left?: string; right?: string;
}) {
    const groups = useMemo(() => reviewChanges(current, proposed), [current, proposed]);
    const issues = [...(current?.issues || []), ...proposed.issues];
    return <>
        <p className="inspection-message">Manifest comparison · Secret bodies and sensitive fields are masked. Live admission, hook execution and resource retention remain unverified.</p>
        {!!issues.length && <p role="alert" className="inspection-message warning">Incomplete checks · {[...new Set(issues)].join(' ')}</p>}
        {!Object.keys(groups).length && <p className="inspection-message">No identified resources.</p>}
        {['Removals', 'Hooks', 'Unverified', 'Updates', 'Creates', 'Rendered', 'Masked Secrets', 'No visible change'].map(group =>
            groups[group] && <details key={group} className="inspection-card" open={['Removals', 'Hooks', 'Unverified', 'Updates', 'Rendered'].includes(group)}>
                <summary className={`inspection-summary ${group === 'Removals' ? 'inspection-danger' : ''}`}>{group} · {groups[group].length}</summary>
                <ResultTable title={group} rows={groups[group]} headers={['Resource', 'Effect']}
                    render={({ before, after }) => {
                        const item = (after || before)!;
                        return <tr key={item.key}><td className="wrap">
                            <details><summary className="inspection-summary">{item.label}</summary>
                                {before && after && !item.secret ?
                                    <FieldChanges left={left} right={right} before={before.value} after={after.value} /> :
                                    <Artifact value={yaml.dump(item.value, { noRefs: true })} />}
                            </details>
                        </td><td className="wrap">{item.hook || (item.secret ? 'Masked' : group)}</td></tr>;
                    }} />
            </details>)}
    </>;
}
