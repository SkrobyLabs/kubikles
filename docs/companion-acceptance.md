# Companion v1 acceptance runbook

This runbook separates deterministic automated evidence from physical iPhone
Safari and Android Chrome evidence. Browser Playwright results are 360px
Chromium/WebKit simulations; they never establish trusted TLS, physical browser
suspension, or device behavior.

Before a physical run, record the candidate commit, native desktop build and OS,
phone model/OS/browser, context aliases, Kubernetes version, and tester in
`companion-acceptance-evidence.md`. Use a direct HTTPS origin whose certificate
and SAN are already trusted by both phones. Keep certificate keys on the
desktop; do not bypass browser trust warnings or put keys, invitations, cookies,
CSRF values, kubeconfigs, or live resource data in evidence.

For managed Kubikles trust, use the separate
[phone trust onboarding](companion-trust-onboarding.md) and the WQ-10 **NOT
RUN** physical matrix in [mobile verification](companion-mobile-verification.md).
Automated tests and browser emulation cannot pass root installation, no-warning
HTTPS, or phone trust removal checks.

1. Complete the explicit disposable fixture preflight in
   [`test/companion/README.md`](../test/companion/README.md), including UID and
   PDB checks. Create distinct, user-owned contexts and a limited fixture-only
   context for denied read/action observations.
2. Start the supported native desktop build, enable **Link phone**, and verify
   the desktop remains usable. For each phone, use a fresh invitation once by
   camera QR and once by copied ordinary URL. Verify the fragment disappears,
   then reload.
3. On both phones, browse contexts, namespaces, Pods, metadata-only Secret, and
   optional generic custom resource. Check search/clear, detail Back, browser
   Back, 360px portrait layout, init and normal logs, lock/app-switch resume,
   disconnected/revoked states, and no persisted offline data.
4. With desktop and both phones active, switch desktop context without stopping
   its watchers/forwards. Revoke a streaming phone then a sleeping phone; check
   the sibling and desktop continue. Test offline logout/resume, disable/enable,
   and close/restart with old credentials rejected.
5. Use only recorded fixture UIDs for cancel/double tap/stale-preview checks,
   accepted controller/standalone eviction and healthy-PDB refusal. Record API
   acceptance separately from pod completion. Unknown transport outcomes are
   automated unless a safe physical fault can be reproduced.
6. Delete only resources and namespace created by this run, with the explicit
   context and labels from the fixture README. Record cleanup status.

| Row | Automated status and evidence | iPhone Safari | Android Chrome |
| --- | --- | --- | --- |
| 01a | PASS: LINK owner lifecycle tests + T1 listener lifecycle | Deferred by user | Deferred by user |
| 01b | PASS: LINK controller tests; physical QR/copy remains deferred | Deferred by user | Deferred by user |
| 01c | PASS: T1 two cookie-jar pair exchanges; T2 pairing simulation blocked by host libraries | Deferred by user | Deferred by user |
| 01d | PASS: SEC invitation/expiry owner tests | Deferred by user | Deferred by user |
| 01e | BLOCKED: T2 fragment/reload case cannot launch browser; session owner tests pass | Deferred by user | Deferred by user |
| 02a | BLOCKED: T2 direct-browser shell cannot launch; shipped build passes | Deferred by user | Deferred by user |
| 02b | BLOCKED: T2 360px geometry cannot launch; CSS is built | Deferred by user | Deferred by user |
| 02c | BLOCKED: T2 visible error cases cannot launch; BROWSE owner tests pass | Deferred by user | Deferred by user |
| 02d | BLOCKED: T2 resume simulation cannot launch; BROWSE/LOG owner tests pass | Deferred by user | Deferred by user |
| 03a | BLOCKED: T2 menu closure cannot launch; BROWSE owner tests pass | Deferred by user | Deferred by user |
| 03b | PASS: READ/BROWSE owner tests cover explicit scope controls | Deferred by user | Deferred by user |
| 03c | PASS: READ inventory and generic detail owner tests | Deferred by user | Deferred by user |
| 03d | BLOCKED: T2 search/scroll history cannot launch; BROWSE pagination tests pass | Deferred by user | Deferred by user |
| 03e | PASS: READ/BROWSE list-state owner tests | Deferred by user | Deferred by user |
| 04a | PASS: READ detail presentation owner tests | Deferred by user | Deferred by user |
| 04b | PASS: READ secret/generic projection owner tests + T1 detail | Deferred by user | Deferred by user |
| 04c | BLOCKED: T2 browser Back/scroll cannot launch; navigation owner tests pass | Deferred by user | Deferred by user |
| 04d | BLOCKED: T2 log/browser Back cannot launch; LOG owner tests pass | Deferred by user | Deferred by user |
| 05a | PASS: T1 two sessions and SEC/LINK session tests | Deferred by user | Deferred by user |
| 05b | PASS: T1 revoke cancels a blocked follow stream | Deferred by user | Deferred by user |
| 05c | PASS: T1 sibling session survives A revocation | Deferred by user | Deferred by user |
| 05d | PASS: T1 disable lifecycle plus SEC/LINK owner tests | Deferred by user | Deferred by user |
| 06a | BLOCKED: T2 logout UI cannot launch; SEC owner logout tests pass | Deferred by user | Deferred by user |
| 06b | BLOCKED: T2 reload/Back cannot launch; session owner tests pass | Deferred by user | Deferred by user |
| 06c | BLOCKED: T2 logged-out UI cannot launch; SEC/LINK tests pass | Deferred by user | Deferred by user |
| 06d | BLOCKED: T2 offline latch cannot launch; session owner tests pass | Deferred by user | Deferred by user |
| 07a | PASS: READ/BROWSE pod projection owner tests | Deferred by user | Deferred by user |
| 07b | PASS: T1 history endpoint + LOG owner selector tests | Deferred by user | Deferred by user |
| 07c | PASS: LOG bounded history/follow owner tests | Deferred by user | Deferred by user |
| 07d | PASS: LOG owner error/reconnect tests | Deferred by user | Deferred by user |
| 07e | PASS: T1 revoke cancellation and LOG isolation tests | Deferred by user | Deferred by user |
| 08a | PASS: ACT ownership/exclusion owner tests | Deferred by user | Deferred by user |
| 08b | PASS: T1 exact one policy/v1 eviction POST + ACT tests | Deferred by user | Deferred by user |
| 08c | BLOCKED: T2 touch confirmation cannot launch; ACT markup tests pass | Deferred by user | Deferred by user |
| 08d | PASS: T1 replay has one POST + ACT stale/cancel tests | Deferred by user | Deferred by user |
| 08e | PASS: ACT outcome/no-retry owner tests | Deferred by user | Deferred by user |
| OB1 | PASS: T1 ctx-a/ctx-b markers remain independent | Deferred by user | Deferred by user |
| OB2 | PASS: T1 unauthenticated route makes zero upstream calls | Deferred by user | Deferred by user |
| OB3 | PASS: T1 temporary TLS/cookie jars; trusted browser certificate remains deferred | Deferred by user | Deferred by user |
| OB4 | PASS: T1 revoke/disable; native desktop restart remains deferred | Deferred by user | Deferred by user |
| OB5 | BLOCKED: T2 offline mutation case cannot launch; ACT no-retry owner tests pass | Deferred by user | Deferred by user |

Every physical status is intentionally outstanding under the delivery
instructions. The deferred columns are not passes and this document does not
claim physical epic acceptance.
