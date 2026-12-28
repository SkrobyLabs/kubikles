# Kubikles Companion v1 architecture

The running desktop serves a phone browser site over HTTPS. The
[original delivery plan](companion-v1-prd.md) covers pairing, browsing, logs
and pod eviction. The [current inventory](capabilities.md#companion) also
covers reviewed single-target controller actions.

## Product boundary

The desktop manages invitations, trust and revocation. A paired device can
browse supported resources, inspect details, read pod logs, review allowed
actions and sign out. Requests use the desktop’s Kubernetes credentials and
the selected context. The phone does not create a new Kubernetes identity.

Desktop and phone selections are independent. A phone request must not switch
the desktop context, stop desktop watchers or forwards, alter desktop event
delivery, or affect another phone. No offline cluster cache, native app, relay,
VPN, port-forward, terminal, Secret value, YAML editing, Force Delete, or
unrestricted desktop method/API access is in v1.

## Host, transport, and lifetime

SEC adds a separate `pkg/companion` service owned by the desktop App. LINK
constructs it during native startup with
`NewService(assets fs.FS, kubeClient *k8s.Client) *Service`, rooted at the
embedded `frontend/dist` assets. Construction is inert. The service is disabled
by default and only desktop-only controls may enable it; it never calls
`RunServer`, replaces the App emitter, registers the legacy `MethodCaller`, or
changes server/headless mode.

V1 uses a direct TLS listener. Link phone accepts supplied certificate/key
paths or a native-only managed root. On macOS and Linux the existing
owner-only configuration directory stores PEM files. On Windows the store
uses Local AppData, verifies protected current-user file and directory ACLs,
and encrypts both keys using the current user's Windows Data Protection API.
The TLS service consumes the checked key in memory. Managed setup derives the
HTTPS origin and leaf SAN from a selected LAN IP or DNS name and exports only
the public root as a `.cer` or `.mobileconfig` file. The user supplies network reachability.
Validate HTTPS, host, port agreement, root-only URL, certificate/key parsing,
certificate validity, and hostname before binding. See
[Companion phone trust onboarding](companion-trust-onboarding.md) for the
authenticated transfer and installation steps.
There is no HTTP fallback, self-signed bypass, ACME, proxy termination, VPN,
relay, firewall change, or certificate/key contents in settings or the browser.
The advertised host/port is exact and Forwarded headers are never trusted.

Every start creates a new listener. Quitting Kubikles cancels invitations,
requests and streams, closes sockets, and keeps saved pairings. The listener
stays off until the user starts it from **Link phone**. **Stop and sign out**
also removes the listener's saved pairings. A user can revoke a saved phone
before starting the listener. Native HTTP and SSE writes have explicit bounds.

## Identity and Kubernetes boundary

The shared DTOs are `ResourceIdentity`, `ResourceKind`, `ResourceSummary`,
`APIError`, and `SessionInfo`. A resource identity always contains exact
`context`, `group`, `version`, `resource`, `namespace`, `name`, `uid`, and
`resourceVersion`; an empty group denotes core. Summary readiness and restarts
are optional. Session IDs are management identifiers, never bearer credentials;
no bearer session token is exposed to UI data.

Invitation creation captures no context. Only the successful atomic pair exchange
samples the injected desktop client's mutex-protected `GetCurrentContext()` once
and freezes it as `initialContext` on that session. A nil test client yields an
empty valid selection. Later phone operations always provide an explicit,
nonempty context and resolve it through the injected client's existing kubeconfig
and extra-kubeconfig rules. They never call `App.SwitchContext`, follow desktop
context changes, return REST configuration/credentials, or treat debug cluster
as a remote cluster. Missing contexts fail closed; in-flight work retains its
constructed client.

READ owns explicit-context helpers in `pkg/k8s/companion.go`. It uses
dynamic/discovery clients for allowlisted generic reads and typed clients for
pod logs/eviction. It discovers served versions and scope, reports RBAC/discovery
failures visibly, preserves partial useful discovery with warnings, and never
offers arbitrary paths, subresources, proxies, or tool menu entries. Built-ins
are the resource menu inventory: nodes, namespaces, events, priority classes;
workloads; config/config policy resources; network; storage; RBAC; webhooks;
CRDs and discovered custom resources. Secrets are server-sanitized metadata only:
name, namespace, UID, resourceVersion, creation/deletion time, labels,
ownerReferences and finalizers. Data, stringData, annotations, raw object and
credential-plugin output never cross the service boundary.

## Allowlisted protocol and protection

The service owns `/companion/` (including its navigation fallback) and `/assets/`.
Its only API prefix is `/companion/api/v1`; it never exposes legacy `/api/call`,
`/ws`, terminal/forward routes, desktop HTML, or arbitrary embedded files. The
public shell has no cluster data. JSON envelopes are `{data: ...}` or
`{error: {code, message, retryable}}`, with safe messages and codes: 400 invalid
input, 401 unauthenticated, 403 origin/CSRF/RBAC, 404 missing, 409 stale,
410 unavailable invitation, 429 rate/PDB refusal, and 503 unavailable cluster.

The Companion data API exposes the following routes under its versioned prefix.

| Owner | Endpoints |
| --- | --- |
| SEC | `POST /pair`, `GET /session`, `POST /logout`, `GET /events` |
| READ | `GET /contexts`, `/namespaces`, `/scope-access`, `/kinds`, `/resources`, `/resource`, `/resource-events` |
| LOG | `GET /pods/logs` |
| ACT | `GET /pods/eviction-preview`, `POST /pods/evictions`, `GET /resource-actions`, `POST /resource-actions/preview`, `POST /resource-actions/execute`, `GET /resource-actions/result` |

The phone remembers the last chosen namespace separately for each context in the
current session. A proposed context can load its namespaces without switching
the active list. A known namespace can also be entered manually. **Compare pod
access** requests a fixed set of Kubernetes `SelfSubjectAccessReview` checks
for each scope. They cover listing pods, reading logs and creating an eviction.
Only the three access decisions come back. Unavailable checks show as unknown.
These checks do not authorize actions, predict disruption budget decisions or
replace the target-specific review. The phone loads object counts only as part
of a normal list read. Unread or partial lists never count as zero.

All data and stream requests validate active sessions. Pair requires exact Origin;
authenticated mutations additionally require exact Origin and
`X-Companion-CSRF`. Cross-site fetch metadata is rejected and no CORS is enabled.
Cookies are same-origin; EventSource has no URL credential. Pair/logout/eviction
bodies are limited to 16 KiB and reject unknown fields. Static and API responses
use appropriate no-store, no-referrer, nosniff, same-origin CSP, and
`frame-ancestors 'none'` policies. Successful Companion app HTML allows only
same-origin framing for the desktop mobile preview at `/companion/preview/`;
the preview wrapper itself remains unframeable. The manifest and home screen
icons use the public assets route. The start URL is always `/companion/`
without resource parameters or an invitation. There is no service worker or
browser persistence for resource or log data.

## Sessions, UI routing, logs, and actions

SEC issues a hashed, 32-byte base64url, five-minute, single-use invitation and
the desktop presents `https://host:port/companion/#pair=TOKEN` in QR and copy
forms. Pair atomically consumes it, creates a session and cookie, and removes
pairing material from the displayed URL. The Secure, HttpOnly, SameSite=Strict
host cookie requests 400 days and renews on successful session checks at most
once a day. The phone and desktop warn within 14 days of that date. A browser
may discard the cookie earlier. The phone can scan a new invitation locally or
accept a pasted link for the same origin. The scanner opens only on request.

The desktop keeps each pairing in an owner-only file beside the managed trust
directory. It saves the cookie hash, public management metadata and a binding
to the HTTPS origin and public key. For managed certificates the binding uses
the root, so normal leaf renewal works. Each restored session gets fresh CSRF
credentials and a new request context. Invitations and action records never
survive shutdown. Pairings have no scheduled server expiry. Logout, revocation
and **Stop and sign out** remove the saved verifier.

Only an incomplete logout flag is kept in local storage so closing the browser
offline cannot silently undo a logout. Session cancellation governs every
request and stream; revoke/logout invalidates before cancellation and closes only
that session's work. Already-sent bytes and accepted Kubernetes actions cannot be
recalled. Disconnection leaves a session revocable. On resume, the browser probes
the session before refresh and discards stale work through generation guards.

The desktop sidebar reads listener status on mount and on the native
`companion:status-changed` event. The event has no payload. It fires on listener
changes and when the first authenticated browser event stream connects or the
last one closes. A steady **On** shows that the listener is running. An active
connection adds a highlight and a pulse unless reduced motion is enabled.
Frequent session polling stops when the dialog closes. The sidebar checks for
cookie reminders on close, on status changes and once a day.

LINK owns native-only administration of status, enable/disable, invitation,
session list, and revocation. Leaving the pairing step invalidates the displayed
unused invitation by its independent ID. A late cancellation cannot revoke
another invitation or an established session. These methods must be denied through legacy remote
method dispatch. Its popup supplies TLS setup, QR/copy, expiry/replacement, and
session label/browser/paired/last-seen/revocation without changing global desktop
events.

BROWSE owns the React root under `/companion/`, pairing/session gate/logout,
mobile menu, selection, list, generic detail, pod detail, and browser history.
It imports no desktop providers or Wails adapters. Query state carries selected
kind, context, namespace, name/UID, and list/detail/log view; the fragment is
only for initial pairing. It preserves list search/scroll on Back, clears and
auth-gates all cached display after logout, and explains unreachable logout
without claiming server invalidation. At 360 CSS pixels it provides compact,
accessible touch controls, visible context/namespace, and distinct loading,
empty, permission, unavailable, disconnected, and expired states. It polls only
while visible and never starts desktop watches.

LOG owns a session-scoped full-screen viewer. It validates context, UID and
container membership. History covers up to 200 lines or 1 MiB. Live lines use
up to 1 MiB each and travel in UTF-8 fragments of at most 64 KiB on a separate
SSE connection. The phone joins fragments before it renders ANSI colors and
keeps up to 2,000 lines or 2 MiB. A long line expands locally. A separate
message identifies the hard limit. Slow consumers receive an explicit
gap/reconnect state. Stop, Back, unmount, logout, revoke, and suspension cancel
the stream. Pod replacement is checked around stream opening/restart; Kubernetes
has no atomic UID precondition for logs.

ACT handles two kinds of reviewed changes. A pod eviction preview is session-bound, single-use and
expires after 60 seconds with exact context/GVR/name/namespace/UID/resourceVersion,
category and owner. It denies completed, terminating, mirror and DaemonSet pods.
Submission re-fetches/revalidates the same object, records request outcomes per
session for ten minutes, and makes one policy/v1 Eviction API attempt with UID
and resourceVersion deletion preconditions and `MaxRetries(0)`. Both Evict and
Kill labels use eviction. Force Delete is excluded. 403, PDB 429, accepted, and
uncertain transport outcomes remain distinct and are never silently retried.

For [controller actions](../pkg/companion/actions.go), the server builds a
catalog from the current resource. Deployments and StatefulSets can restart or
scale. DaemonSets can restart. CronJobs can run once, suspend or resume.
Eligible operator commands can offer a choice of targets. The server excludes
all-target and cluster modes and accepts one reviewed target per request.

[Selection and preview records](../pkg/companion/action_store.go) belong to a
session and expire after one minute. A changed identity, replica request or
target requires another preview. The phone can check a request ID for up to
ten minutes without resubmitting the operation. An uncertain response stays
distinct from a confirmed failure or an accepted request.

## Delivery map and verification

| Story | Depends on | COMP ownership |
| --- | --- | --- |
| FND / WQ-2 | — | inert contracts for COMP-01..08 |
| SEC / WQ-4 | FND | 01, 02, 05, 06; service/auth/lifetime |
| LINK / WQ-3 | SEC | 01, 05; desktop control |
| READ / WQ-5 | SEC | 03, 04, 07; explicit-context reads |
| BROWSE / WQ-6 | LINK, READ | 01, 02, 03, 04, 06, 07 presentation |
| LOG / WQ-7 | BROWSE | 07 plus lifecycle implications |
| ACT / WQ-8 | BROWSE | 08 |
| VERIFY / WQ-9 | LINK, READ, BROWSE, LOG, ACT | all COMP-01..08 |

The delivery ownership is complete: COMP-01 is SEC/LINK/BROWSE; COMP-02 is
SEC/BROWSE/LOG; COMP-03 is READ/BROWSE; COMP-04 is READ/BROWSE/LOG; COMP-05 is
SEC/LINK/BROWSE/LOG; COMP-06 is SEC/BROWSE/LOG; COMP-07 is READ/BROWSE/LOG; and
COMP-08 is ACT. VERIFY validates every one of COMP-01 through COMP-08.

Each story starts from the latest `task/companion` after its dependencies land
and integrates only back to that branch. Queue priority does not enforce the
DAG. Consult a plan with `wq get WQ-N`; those mutable lifecycle packets are
historical planning evidence, not product documentation links.

VERIFY owns final Go/headless/native/frontend gates, focused service/race tests,
browser coverage, a physical iPhone Safari and Android Chrome runbook, and
disposable Kubernetes workloads. Its matrix covers every PRD checkbox and every
operating boundary, including trusted TLS, two phones, desktop context change,
pause/resume, disconnected/streaming revoke, multi-container/init logs, Secret
projection, PDB refusal, and ready/unhealthy PDB resourceVersion behavior.
Missing devices, certificates, or cluster access are recorded as outstanding
evidence, never fabricated as passing acceptance.
