type Entry = { subjectRaw?: string; issuerRaw?: string };

// Bundle order and a shared name are hints, never proof of trust or a valid signature.
export function chainInfo(chain: Entry[], index: number) {
    const { issuerRaw, subjectRaw } = chain[index];
    const parents = issuerRaw ? chain.flatMap((c, i) => i !== index && c.subjectRaw === issuerRaw ? [i] : []) : [];
    const self = !!issuerRaw && subjectRaw === issuerRaw;
    const issuing = subjectRaw && chain.some((c, i) => i !== index && c.issuerRaw === subjectRaw);
    const label = self ? 'Self-issued' : issuing ? 'Issuer' : index === 0 ? 'Leaf candidate' : 'Certificate';
    return { parents, label, missing: !!issuerRaw && !self && !parents.length };
}
