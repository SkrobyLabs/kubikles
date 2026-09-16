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
