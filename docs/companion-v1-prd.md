# Epic / PRD: Kubikles Companion v1

**Status:** Scope accepted. The disabled shared foundation is delivered by WQ-2;
the remaining approved delivery tickets await kickoff after WQ-2 review.
**Date:** 2026-09-16
**Repository baseline:** `237ad78`

## Outcome

An operator can open Kubikles on their phone, find a Kubernetes resource, inspect
it, read a pod's logs, and evict or kill a pod. The running desktop application
hosts the companion website and controls which phone sessions can access it.

The companion is a mobile website shipped with Kubikles. Scanning a QR code or
opening a connection URL loads it directly in the phone's browser. Kubernetes
connections, kubeconfigs, cloud credentials, AWS/Azure tooling, and any required
credential helpers remain on the desktop. Updating Kubikles updates the companion.

The user provides network reachability between the phone and desktop, whether
through their local network or an existing private network. Kubikles does not
configure a VPN, relay traffic through a hosted service, or require headless mode.
The desktop must remain running, awake, and reachable.

## Primary journey

1. On the desktop, open **Link phone**, enable companion access, and confirm the
   address the phone will use. The popup shows a QR code and a copyable URL.
2. Scan the QR code with the phone's camera, or paste/open the same URL in its
   browser. A valid invitation authenticates a new phone session and opens Pods.
3. Open the collapsible menu to select a resource kind, Kubernetes context, or
   namespace. Search the resource list and tap a resource.
4. Read the resource in a full-screen detail view. For a pod, open its logs or
   choose the available Evict/Kill action. Back returns to the prior view.
5. End access using **Log out** on the phone or **Revoke** beside that session on
   the desktop. Access requires a new pairing invitation afterward.

## Functional requirements and acceptance criteria

The eight requirement IDs below correspond to the eight requested v1 criteria.

### COMP-01 — Pair a phone from the desktop

- [ ] The running desktop app provides a Link phone popup. Companion access is
  opt-in and does not replace or restart the desktop UI.
- [ ] The popup shows the reachable companion address, a scannable QR code, and
  a copyable connection string. The connection string is an ordinary browser URL;
  no custom app, URL handler, or in-page QR scanner is required.
- [ ] Both entry methods perform the same pairing flow. One valid invitation
  creates one authenticated browser session without a separate account/password.
- [ ] Invitations expire and are single-use. Invalid, expired, and already-used
  invitations show a clear result and a way to obtain a fresh invitation from the
  desktop; they expose no cluster data.
- [ ] Pairing material is exchanged for a session and removed from the displayed
  URL. Refreshing the resulting page works without reusing the invitation.

### COMP-02 — Open a phone-friendly Kubikles

- [ ] Pairing opens the companion layout directly in iOS Safari and Android
  Chrome. Native installation, an app-store release, and Add to Home Screen are
  unnecessary.
- [ ] The interface works in portrait orientation from 360 CSS pixels wide, with
  readable text and touch controls. The main layout does not require horizontal
  scrolling; long log lines may scroll within the log viewer.
- [ ] Initial load, loading failures, lost connectivity, and expired/revoked
  sessions have visible states. A disconnected view is not presented as current.
- [ ] After a brief connection loss or browser suspension, a valid session can
  reconnect and refresh its data. The feature does not depend on the phone browser
  remaining active in the background.

### COMP-03 — Navigate, search, and list resources

- [ ] A compact header and collapsible menu provide resource navigation without
  a permanently open desktop sidebar. Selecting an item dismisses the menu.
- [ ] The menu includes resource kinds, context/namespace selection, and logout.
  The active context and namespace are visible while browsing.
- [ ] The proposed v1 coverage is the resource kinds already supported by
  Kubikles, including discovered custom resources, using basic read-only lists and
  generic details where needed. Desktop tools such as AI and Helm management are
  not resource-menu requirements.
- [ ] Search filters resources by name within the selected kind, context, and
  namespace scope. Clearing it restores the list. Global cross-cluster search is
  outside v1.
- [ ] Rows/cards show a name, namespace when relevant, and an available status
  summary. Pods also show readiness and restart count. Loading, empty results,
  permission errors, and refresh are handled visibly.

### COMP-04 — Open resources and navigate back

- [ ] Tapping a resource opens a full-screen detail view with a clear title and
  Back control. Details do not depend on split panes, desktop tabs, or hover.
- [ ] Details show identity, kind, context, namespace where applicable, metadata,
  and a basic status/specification summary. Custom resources may use a generic
  read-only representation. Secret resources expose metadata only in v1.
- [ ] Both the on-screen Back control and browser Back restore the prior list,
  including its kind, namespace, search, and scroll position during navigation.
- [ ] Returning from pod logs restores the pod detail view. A resource that has
  disappeared has a clear unavailable state and a working way back to the list.

### COMP-05 — Revoke a phone session from the desktop

- [ ] The desktop lists paired browser sessions with enough information to
  distinguish them: session label/browser information, paired time, and last seen.
  A session remains revocable while the phone is disconnected or asleep.
- [ ] Revoke invalidates that session on the server, closes its active event/log
  connections, and rejects subsequent requests and reconnection attempts using
  its old credentials.
- [ ] A connected phone returns to an unauthenticated screen. A suspended phone
  loses access when it resumes. Revoking one session preserves desktop operation
  and other valid phone sessions.
- [ ] Disabling companion access closes the listener and invalidates all phone
  sessions and outstanding invitations. Re-enabling it requires fresh pairing.

### COMP-06 — Log out on the phone

- [ ] Logout is available from the companion menu. It invalidates the current
  session on the desktop, stops that session's streams, and clears displayed
  cluster data and client session state.
- [ ] Refresh, browser Back, and automatic reconnect do not restore access after
  logout. Another phone session and the desktop remain usable.
- [ ] The phone returns to a logged-out screen explaining how to pair again. The
  desktop session list reflects that the session has ended.
- [ ] If the desktop cannot be reached, the UI does not claim that server-side
  logout succeeded. It clears the visible data and explains the incomplete logout.

### COMP-07 — Inspect pods and read their logs

- [ ] Pod details show name, namespace, context, phase/status, readiness, restart
  counts, age, node, owner when present, labels, and container names/images/states.
  Missing optional fields do not prevent the view from opening.
- [ ] Logs open as a full-screen view for the selected pod. A container selector
  supports multi-container pods and available init-container logs.
- [ ] The viewer loads a bounded recent log history and offers live follow with
  a start/stop control. Reading older visible lines is possible without continual
  forced scrolling. An unbounded history is not required.
- [ ] Empty logs, a terminated/missing container, permission errors, and a lost
  connection have clear states. Resuming refreshes/reconnects the viewer without
  claiming that no lines were missed during suspension.
- [ ] Leaving the viewer stops its active stream. Logout and revocation also
  stop delivery; one phone never receives another client's log stream.

### COMP-08 — Evict or kill a pod

- [ ] Pod details expose the existing ownership-dependent **Evict/Kill** action
  when applicable. Existing exclusions for completed/terminating pods and the
  DaemonSet/mirror-pod eviction restriction are preserved.
- [ ] V1 uses Kubikles' existing meaning of **Kill**: the label used by the
  eviction flow for a pod classified as killable. Both Evict and Kill request the
  Kubernetes Eviction API. Force Delete is a separate operation and is outside
  this epic.
- [ ] A touch-friendly confirmation names the action, context, namespace, pod,
  and relevant owner before submission. It describes the effect without promising
  scheduling on another node or guaranteeing that a controller will not replace
  the pod.
- [ ] The action stays bound to the reviewed context and pod identity. A context
  change, stale view, or replacement pod with the same name cannot redirect it.
  Cancel makes no mutation, and repeated taps do not submit duplicate requests.
- [ ] Accepted requests, permission failures, disruption-budget refusals, and
  uncertain network outcomes are distinguished. An accepted eviction is not
  presented as proof that termination or replacement has completed. The UI
  refreshes the pod/list and never silently retries a mutation after reconnecting.

The [Kubernetes Eviction API](https://kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/)
honors disruption budgets and graceful termination. This epic does not add a
bypass when an eviction is refused.

## Required operating boundaries

These requirements support the eight user journeys; they do not add another
product surface.

- **Desktop and phone coexistence:** Phone context/namespace selection is
  independent of desktop selection and other phones. Reads, subscriptions, logs,
  and actions retain their originating context. Phone navigation must not stop
  desktop watchers or forwards.
- **Authenticated access:** Every companion data request and stream requires a
  valid session. Pairing confers the v1 capabilities using the desktop's existing
  Kubernetes permissions; it introduces no separate Kubernetes identity or
  elevation. The companion backend exposes only the operations needed here,
  rather than unrestricted access to all desktop methods.
- **Protected sessions:** Pairing/session credentials are not logged or included
  in shared resource URLs. Authenticated transport uses browser-trusted HTTPS,
  with request-origin and cross-site request protection. The browser must already
  trust the endpoint; scanning a QR code does not establish certificate trust.
- **Desktop lifetime:** Closing Kubikles ends companion access. A temporary
  network interruption is recoverable while the desktop remains available.
  Session revocation prevents further access but cannot undo a Kubernetes action
  that was already accepted.
- **No offline cluster access:** No offline resource/log cache is required. A
  disconnected phone cannot submit actions for later automatic execution.

## Proposed defaults for product review

These choices make the draft concrete and can be changed before ticket planning.

| Decision | Proposed v1 choice |
| --- | --- |
| Resource breadth | Basic read-only browsing for existing supported kinds and discovered custom resources; pod-specific logs and actions. |
| Search | Name filtering in the current resource list, with context and namespace selected separately. |
| Initial view/context | Open Pods using the desktop context captured when the phone pairs; subsequent selection is independent. |
| Kill semantics | Preserve the existing Evict/Kill flow; do not introduce Force Delete. |
| Invitation lifetime | Single-use invitation valid for five minutes, with a way to generate a replacement. |
| Session lifetime | Survive page reloads and brief disconnects; end on logout, revocation, disabling companion access, or desktop shutdown/restart. Persistent pairing across desktop restarts is deferred. |
| Connection setup | User supplies network reachability. Link phone must support selecting/correcting the advertised address instead of assuming localhost. |
| HTTPS setup | A browser-trusted endpoint is required. The certificate/termination setup and corresponding Link phone settings must be resolved in technical planning; automatic trusted HTTPS on an arbitrary LAN address is not assumed. |

## Outside this first version

- Native iOS/Android packages, app stores, mandatory PWA installation, offline
  operation, background phone tunnels, and push notifications.
- Bundled Tailscale/WireGuard, public relays, automatic network/firewall setup,
  cloud accounts, or a new headless deployment requirement.
- Opening or managing port forwards, ingress proxies, embedded service iframes,
  or raw TCP access. Those were discussed as future possibilities and are not
  needed for this first companion release.
- Pod terminals, file transfer, resource/YAML editing, Secret value access,
  scaling, rollout restarts, node operations, bulk mutations, and Force Delete.
- Desktop feature parity for Helm, AI, metrics dashboards, graphs, diagnostics,
  settings customization, or every resource-specific detail panel.
- Managing kubeconfigs or installing AWS/Azure/other CLIs on the phone; creating
  user accounts or a new multi-user role/permission system.

## Repository grounding for subsequent planning

The following source references were checked at `237ad78`. They explain reuse
opportunities and constraints, not a committed implementation design.

| Area | Existing source and implication |
| --- | --- |
| Desktop/server startup | [`main.go`](../main.go), [`main_desktop.go`](../main_desktop.go), [`server_mode.go`](../server_mode.go), [`app.go`](../app.go): desktop and server are alternatives today, with one event emitter per App. Hosting a companion alongside the desktop needs explicit lifecycle and event delivery integration. |
| Browser transport | [`pkg/server/server.go`](../pkg/server/server.go), [`frontend/src/lib/wailsjs-adapter/`](../frontend/src/lib/wailsjs-adapter/): static assets, HTTP calls, and WebSocket events already exist. The current server has no application authentication and broadcasts events across clients; pairing and session boundaries are new work. |
| Context selection | [`app_context.go`](../app_context.go): switching context changes shared state and stops watchers/forwards. Companion calls cannot simply reuse desktop context switching as independent phone navigation. |
| Resource navigation | [`menuStructure.ts`](../frontend/src/constants/menuStructure.ts), [`Sidebar.tsx`](../frontend/src/components/layout/Sidebar.tsx), [`ResourceList.tsx`](../frontend/src/components/shared/ResourceList.tsx): existing kinds, navigation, filtering, and resource models can inform the mobile presentation. |
| Pod details/logs | [`PodInfoTab.tsx`](../frontend/src/components/shared/PodInfoTab.tsx), [`app_logs.go`](../app_logs.go), [`pkg/k8s/podlogs.go`](../pkg/k8s/podlogs.go): details, bounded log history, and streaming exist. Authenticated ownership and cleanup of phone log streams need to be established. |
| Pod actions | [`usePodActions.tsx`](../frontend/src/features/workloads/pods/usePodActions.tsx), [`app_pods.go`](../app_pods.go), [`pkg/k8s/pods.go`](../pkg/k8s/pods.go): Evict/Kill already share the eviction API. Context and identity must be bound on the server to the phone's confirmed target. |

## Completion and handoff

V1 is complete when COMP-01 through COMP-08 and the operating boundaries can be
demonstrated end to end on a real iPhone and Android phone, alongside an active
desktop session. Verification must include a multi-container pod, a refused
eviction, a desktop context change during phone use, browser suspension/resume,
and revocation while a phone is disconnected or streaming logs. Pod mutations are
validated against disposable test workloads.

The [delivery index](companion-v1-delivery.md) maps these requirement IDs to their
owners and records delivery dependencies and reviewed implementation decisions,
including the HTTPS setup. The [architecture contract](companion-architecture.md)
is delivered by WQ-2. Later journeys remain unimplemented until their approved
tickets are kicked off.
