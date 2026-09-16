# Companion mobile verification

The automated companion controller and static-markup suites cover pairing/session recovery, logout gating, browsing pagination, history state, detail safety, extension cancellation, isolated production imports, and the CSS constraints that support a 360 CSS pixel portrait layout.

| Check | Evidence | Status |
| --- | --- | --- |
| Frontend tests, typecheck, and build | WQ-6 integration log | Automated |
| Headless Go regression suite | WQ-6 integration log | Automated |
| Companion dependency boundary | `dependencyGraph.test.ts` | Automated |
| CSS overflow, wrapping, focus, and 44px controls | `dependencyGraph.test.ts` | Automated source check |
| iPhone Safari portrait and trusted HTTPS/network | User-run physical acceptance | Deferred by delivery instructions |
| Android Chrome portrait and trusted HTTPS/network | User-run physical acceptance | Deferred by delivery instructions |
| Disposable Kubernetes cluster list/detail/Back interaction | User-run physical acceptance | Deferred by delivery instructions |

Run the physical acceptance with a paired session, long names and labels, long generic JSON values, and an accessible keyboard. Confirm that the menu can be opened and closed with its labelled control, primary controls are comfortably touchable, no main page horizontal scroll appears at 360 CSS pixels, and list-to-detail Back restores the selected context, namespace, search, and scroll position. Repeat after an event/network interruption and after offline logout retry.

For pod logs, select a regular container and an available init container, read older retained lines without scrolling to the tail, then start and stop follow. Confirm that a long line scrolls only inside the viewer, Back returns to the same pod detail, and a brief suspension refreshes with the displayed possible-gap notice. Revoke the paired session while follow is active and confirm it cannot reconnect; a separately paired phone must continue to read only its own selected context. These device and disposable-cluster checks remain deferred by the delivery instructions.

For pod actions, open an eligible pod at 360 CSS pixels and verify that the Evict or Kill confirmation names its context, namespace, pod, and owner with usable Cancel and Confirm controls. Cancel once and confirm no mutation occurs. Then confirm once and verify that the message says only that Kubernetes accepted the request, then refresh the detail/list. Exercise a PDB refusal, a restricted context, a replaced pod with the same name, and a network loss immediately after submission; each must retain its distinct safe result and must never replay the POST after reconnecting. These phone and disposable-cluster checks remain deferred by the delivery instructions.
