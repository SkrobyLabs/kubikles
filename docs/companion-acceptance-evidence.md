# Companion v1 acceptance evidence

## Automated candidate evidence

Candidate commit and UTC timestamp are filled after the final WQ-9 commit.
Automated commands, exit codes, and sanitized logs are recorded under the run
directory `test-results/WQ-9/`. T1 is a real temporary TLS listener with two
cookie jars and two synthetic Kubernetes endpoints. T2 is a Vite production
preview intercepted with synthetic shared wire DTOs; no mocked backend is part
of the shipped application.

| Evidence class | Status | Observation |
| --- | --- | --- |
| T1 real service TLS harness | PASS | `go test -race ./pkg/companion ./pkg/k8s` passes; T1 covers two sessions, explicit contexts, read/detail/log/action, zero-upstream unauthenticated admission, one eviction POST, revoke cancellation, sibling survival, disable lifecycle |
| T2 Chromium/WebKit 360px simulation | BLOCKED | Browser test sources compile and production preview starts, but both projects fail before test execution because this host lacks Playwright shared libraries; `npx playwright install-deps` requires unavailable root authentication |
| Native build | BLOCKED | `make build` stops before build because Wails is not available on PATH; the supported native build remains a host prerequisite |

## Physical acceptance handoff

Physical iPhone Safari, Android Chrome, trusted reachable TLS/network, and
disposable-cluster runs are explicitly user-deferred. No tester, device, desktop
build, context alias, cluster version, TLS trust observation, screenshot, or
physical outcome has been recorded. These rows remain outstanding and prevent a
claim of physical epic acceptance.

When executed, append one record per phone and matrix row with UTC time, tester,
desktop OS/build, device model/OS/browser, context aliases, Kubernetes version,
TLS trust result, observed result, and cleanup result. Sanitize all artifacts.
