# Companion mobile verification

The automated companion controller and static-markup suites cover pairing/session recovery, logout gating, browsing pagination, history state, detail safety, extension cancellation, isolated production imports, and the CSS constraints that support a 360 CSS pixel portrait layout.

## Browser checks

In `frontend`, run `npm run test:companion:e2e` with Playwright Chromium and
WebKit installed. The test server builds a separate copy of the browser
entries under `node_modules/.cache` and listens on loopback. Its desktop bridge
and Kubernetes responses are simulated. This leaves the release build alone.

The first HTTPS visit should explain how to get the second QR code. No
resource request should occur before pairing. On a narrow phone, scroll
through the list, open **Resources**, and filter by name or API group. In a
pod, open **Logs**, switch containers and toggle **Previous container**.
During live follow, scroll up to pause automatic scrolling and use
**Jump to latest** to resume it. Rotate the viewport and check that Back
remains visible.

## Live mobile preview on a computer

In the running desktop app, open **Link phone**, start Companion through **Pair phone** if needed, then choose **Open mobile preview**. This opens your default browser at the Companion HTTPS address with a fresh pairing invitation. The computer browser must trust the same Companion certificate; use **Manage certificate** to export the root certificate and install it in the computer's trust store if needed. If setup takes longer than the invitation lifetime, open a fresh preview afterward.

The preview uses your real clusters and the normal Companion session. Workload controls and CRD actions have real effects, with the same confirmation and access checks as on a phone. Keep Kubikles running. Revoke the browser session from Link phone when finished, or log out inside Companion. Browser tabs at the same Companion origin share the session.

Choose a 360, 390, or 430 CSS pixel phone size, rotate, or turn off **Fit to window** for 100% display size. These controls resize the actual embedded browser viewport without reloading Companion, so navigation, log viewing, and pending confirmations remain in place. The page is also available at `/companion/preview/` for an already paired browser.

This previews layout and live interactions using your PC browser. It does not emulate a phone's touch input, keyboard, operating system, or network. Physical device checks below still apply.

| Check | Evidence | Status |
| --- | --- | --- |
| Frontend tests, typecheck, and build | WQ-6 integration log | Automated |
| Headless Go regression suite | WQ-6 integration log | Automated |
| Companion dependency boundary | `dependencyGraph.test.ts` | Automated |
| Touch targets, rotation, long lists, history and live logs | `mobile-layout.spec.ts` and `journey.spec.ts` | Browser simulation |
| Windows display scaling, desktop zoom, listener indicator, QR codes, cancellation and revocation | `desktop.spec.ts` | Browser simulation |
| iPhone Safari portrait and trusted HTTPS/network | User-run physical acceptance | Deferred by delivery instructions |
| Android Chrome portrait and trusted HTTPS/network | User-run physical acceptance | Deferred by delivery instructions |
| Disposable Kubernetes cluster list/detail/Back interaction | User-run physical acceptance | Deferred by delivery instructions |

Run the physical acceptance with a paired session, long names and labels, long generic JSON values, and an accessible keyboard. Confirm that the menu can be opened and closed with its labelled control, primary controls are comfortably touchable, no main page horizontal scroll appears at 360 CSS pixels, and list-to-detail Back restores the selected context, namespace, search, and scroll position. Repeat after an event/network interruption and after offline logout retry.

For pod logs, select a regular container and an available init container, read older retained lines without scrolling to the tail, then start and stop follow. Confirm that a long line scrolls only inside the viewer, Back returns to the same pod detail, and a brief suspension refreshes with the displayed possible-gap notice. Revoke the paired session while follow is active and confirm it cannot reconnect; a separately paired phone must continue to read only its own selected context. These device and disposable-cluster checks remain deferred by the delivery instructions.

For pod actions, open an eligible pod at 360 CSS pixels and verify that the Evict or Kill confirmation names its context, namespace, pod, and owner with usable Cancel and Confirm controls. Cancel once and confirm no mutation occurs. Then confirm once and verify that the message says only that Kubernetes accepted the request, then refresh the detail/list. Exercise a PDB refusal, a restricted context, a replaced pod with the same name, and a network loss immediately after submission; each must retain its distinct safe result and must never replay the POST after reconnecting. These phone and disposable-cluster checks remain deferred by the delivery instructions.

## WQ-10 managed trust physical matrix — not run

No physical phone is connected for this delivery. The following rows are
explicitly **not run**, not passed by browser simulation or automated tests.
Record the desktop OS/build/commit, phone model/OS/browser, selected LAN IP,
root fingerprint, and authenticated transfer channel. Redact invitations and
sessions.

| Device baseline | Required observations | Status |
| --- | --- | --- |
| Named iPhone / iOS / Safari | Begin without the root; confirm token-free HTTPS fails. Send the generated `.mobileconfig` as a private-email attachment to the already signed-in Mail account; record attachment download, Profile Downloaded/Install, Certificate Trust Settings, no-warning HTTPS, fresh pair, read-only request, revoke, disable/restart re-pair, address leaf renewal without root reinstall, and root removal causing TLS failure. Record the eight-minute expiry, missing-full-trust, unreachable-IP, and profile-policy recovery labels. | NOT RUN |
| Named Android Pixel / Android / Chrome | Begin without the root; confirm token-free HTTPS fails. Use the private Google Drive download route (or separately recorded cable route), install the generated `.cer` as a CA certificate, then record the same HTTPS/pair/read/revoke/restart/renew/remove sequence and actual menu/policy labels. | NOT RUN |

Do not claim device validation until both rows contain actual device/version and
outcome evidence. The detailed transfer and removal instructions are in
[Companion phone trust onboarding](companion-trust-onboarding.md).
