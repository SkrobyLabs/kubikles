import React, { useState } from 'react';
import { GetHelmChartDefaults, GetHelmReleaseValues } from 'wailsjs/go/app/App';
import FieldChanges from '~/components/shared/inspection/FieldChanges';
import { ReadNotice, useRelated } from '~/components/shared/inspection/related';
import { maskedValues } from './manifestReview';

function correspondingDefaults(defaults: any, supplied: any): any {
    if (supplied == null || typeof supplied !== 'object' || Array.isArray(supplied)) return defaults;
    return Object.fromEntries(Object.keys(supplied).filter(k => Object.prototype.hasOwnProperty.call(defaults || {}, k))
        .map(k => [k, correspondingDefaults(defaults[k], supplied[k])]));
}

export default function ValueComparison({ release, opts, editing }: { release: any; opts: any; editing: boolean }) {
    const [open, setOpen] = useState(false);
    const name = release.namespace + '/' + release.name;
    const retained = useRelated<any>(name, open, () => GetHelmReleaseValues(release.namespace, release.name));
    const candidate = useRelated<any>(JSON.stringify([opts.repoName, opts.repoUrl, opts.chartName, opts.version, opts.ociRepository]), open,
        () => GetHelmChartDefaults({ ...opts, values: {} }));
    const current = maskedValues(retained.value || {});
    const proposed = editing ? maskedValues(opts.values || {}) : opts.resetValues ? {} : current;
    return <details className="inspection-card" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
        <summary className="inspection-summary">Compare overrides and {opts.version} defaults</summary>
        <p className="inspection-message">Only supplied keys are compared. Use Preview to check the rendered resources. Sensitive values are masked.</p>
        <ReadNotice state={candidate} resource="candidate defaults" />
        <ReadNotice state={retained} resource="stored overrides" />
        {open && !candidate.loading && !candidate.error && !retained.loading && !retained.error && <>
            <FieldChanges before={correspondingDefaults(maskedValues(candidate.value || {}), current)} after={current}
                left={'Defaults · ' + opts.version} right="Stored overrides" />
            {(editing || opts.resetValues) && <>
                <h3 className="mt-4">Changes to overrides</h3>
                <FieldChanges before={current} after={proposed} left="Stored" right={editing ? 'Edited' : 'Reset'} />
            </>}
        </>}
    </details>;
}
