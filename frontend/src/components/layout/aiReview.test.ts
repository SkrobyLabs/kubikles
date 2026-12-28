import { expect, it } from 'vitest';
import { excerptFrom, maskPrompt, questionWithEvidence } from './aiReview';

it('masks pasted credentials and bounds pinned excerpts to one hundred lines', () => {
    const text = 'password=red\n- name: API_KEY\n  value: blue\nAuthorization: Bearer green';
    const row = excerptFrom({context:'cluster',name:'app',kind:'Pod',at:20,source:'logs',text:text+'\n'.repeat(300)});
    expect(row.lines).toHaveLength(100);
    const prepared = questionWithEvidence('test\nclient-secret: yellow',[row]);
    expect(prepared).toContain('[E1]');
    expect(prepared).not.toMatch(/red|blue|green|yellow/);
    expect(prepared).toContain('[masked]');
});
it('removes Secret data and private keys while retaining names and diagnostic lines', () => {
    const result = maskPrompt('kind: Secret\nmetadata:\n  name: api\ndata:\n  a: private\n  b: confidential\nstringData:\n  c: raw\n---\n-----BEGIN PRIVATE KEY-----\nmaterial\n-----END PRIVATE KEY-----\nCrashLoopBackOff');
    expect(result).not.toMatch(/a: private|confidential|raw|material/);
    expect(result).toContain('name: api');
    expect(result).toContain('CrashLoopBackOff');
});
