# Kubikles redesign checklist

Use the [capability inventory](../docs/capabilities.md) to protect existing workflows, the [audit](capability-review.md) to check losses and the [Final design](kubikles-review.html) for interaction and layout. The application must continue to use real data, existing permissions and the available platform integrations. Sample data, simulated writes, proposal controls and reviewer notes belong only in the design file.

A checked item means its production surface has been implemented and checked. The short note records evidence or a deliberate adaptation. Shared work is listed once. Leave a view open if its remaining work materially affects the workflow.

- [x] Inventory the current product and map the audited views to source. · 117 entries linked to production source.
- [x] Record the starting type check and test baseline. · Type check passed. All 2,373 tests passed across 182 files.
- [x] Build the responsive shell, shared controls, typography, scope indicators and theme support. · Context strip, collapsible navigation, current scope, simulation marker, command shortcut and dark and light palettes. Classic Dark remains available.
- [x] Provide a resizable side or lower inspector, full view, explicit return to list and independent scrolling. · Passed the Chromium test for pod filtering, keyboard resizing, changing docks, expanding, returning to the same row and reopening at 584 px.
- [x] Keep pinned evidence tied to its context, identity and selected time. · Session pins retain source, time and object metadata, with a context-restricted reference time. The Chromium test checks an exact timestamp and UID.

## Shared workspace

- [ ] **52. [Contexts & pinned tabs](kubikles-review.html#context-manager/F)** · Search by cluster or identity. Preview connection state, namespace and pinned tabs before restoring a workspace by number.
- [ ] **53. [Edit connection](kubikles-review.html#context-editor/F)** · Compare saved and edited connection fields with credentials concealed. Test the draft and retain the first failing stage below.
- [ ] **54. [Disconnected cluster](kubikles-review.html#connection/F)** · Timestamp frozen rows under an offline banner. Show failed stage and retry timing, disabling writes until target identities refresh.
- [ ] **55. [Command palette](kubikles-review.html#command-palette/F)** · Open with Cmd or Ctrl plus Shift and P. Rank current-object commands first and preview scope and disabled reasons with arrows.
- [x] **56. [Saved views](kubikles-review.html#saved-views/F)** · Preview scope, filters, sort and columns. Flag inaccessible namespaces and open a copy beside the current table. · Preview saved filters, scope, sort, columns and widths. Compared a snapshot in Chromium while preserving the original query, including a missing namespace warning. Windowed copies use their own view ID.
- [x] **57. [Choose columns](kubikles-review.html#columns/F)** · Preview order and width against a sample row. Move fields with keys while keeping identity and status fixed. · Chromium verified the sample pod, fixed name and status, keyboard order, width, visibility and cancel behavior. The picker remains available on empty lists.
- [ ] **58. [Notifications](kubikles-review.html#notifications/F)** · Collapse repeats by object and reason, retaining observed recoveries. Enter restores the source cluster tab and marks the evidence time.
- [ ] **59. [Create resource](kubikles-review.html#create/F)** · Fix destination and kind above a synchronized form and YAML draft. Link available server validation errors to the relevant fields.
- [ ] **60. [Review bulk action](kubikles-review.html#bulk/F)** · Lock one context and group selected identities by namespace. Exclude denied or replaced targets, confirm the count and retain individual outcomes.
- [ ] **61. [Debug cluster](kubikles-review.html#debug-cluster/F)** · Use a striped Simulation tab. Recalculate sample totals as counts change and preview which objects a reset replaces.

## Inventory and resource lists

- [x] **3. [Nodes](kubikles-review.html#nodes/F)** · Inspect a node beside the list or expand it. Rank pod requests by CPU or memory, then compare observed usage in Metrics. · Verified a side inspector with CPU and memory rankings, requests and usage. The same inspector can expand or dock below.
- [x] **4. [Namespaces](kubikles-review.html#namespaces/F)** · Align failing workloads, quota headroom and termination age by namespace. Label denied listings and scope only the active tab. · On-demand cross-namespace health, termination age, per-kind listing errors and quota headroom. Chromium confirmed partial results and switching only the current context scope. Go tested denied secrets with readable counts.
- [x] **5. [Events](kubikles-review.html#events/F)** · Fold repeated events under each affected object. Mark first or last occurrence to align related logs in the inspector. · Folded the filtered list by object identity. Chromium verified aggregated event counts, the last-occurrence log jump and refusal to follow a replacement UID.
- [x] **6. [Priority Classes](kubikles-review.html#priorityclasses/F)** · Rank numeric priorities around zero. Show the global default and preemption policy, then expand a class for referencing pods. · Signed, zero-centered priority scale with exact values, default and preemption. Chromium followed an explicit assignment to the matching pod.
- [x] **7. [Pods](kubikles-review.html#pods/F)** · Compare pod CPU and memory, open Details for placement and conditions, or pin previous logs. Return to the filtered list with Esc. · Side-by-side readings, placement, conditions, previous log line pins with UID and an explicit return to list. Tested search retention, Esc and dock resizing.
- [x] **8. [Deployments](kubikles-review.html#deployments/F)** · Align desired, updated and available replicas. Expand revision branches to compare pod readiness and retained templates. · Desired, updated and available counts default on. Chromium compared two retained templates by container name and checked pod ownership by UID.
- [x] **9. [StatefulSets](kubikles-review.html#statefulsets/F)** · Pair numbered ordinals with claims and readiness. Select a stalled slot to inspect its revision and binding events. · Nonzero ordinals, projected and mounted claims, readiness, revision and binding events. Chromium verified a stalled ordinal. Large sets are paged.
- [x] **10. [DaemonSets](kubikles-review.html#daemonsets/F)** · Expand the coverage shortfall into a node grid separating unavailable, unscheduled, ineligible and unknown placements. Inspect scheduling evidence per node. · Node coverage distinguishes known hard exclusions, unbound targets, unready pods, ready pods and unknowns. Tested all shortfall states and opened scheduling evidence.
- [x] **11. [ReplicaSets](kubikles-review.html#replicasets/F)** · Nest revisions beneath owners, dim empty sets and flag missing controller references. Expand a shortfall into events and pods. · Grouped the filtered set by owner, marked missing controller references and dimmed empty revisions. Chromium verified counts and pod drill-down. Shortfalls include related events.
- [x] **12. [Jobs](kubikles-review.html#jobs/F)** · Align succeeded, active and failed counts with duration bars. Open the selected failed attempt’s exit reason and available logs. · Visible success, active, failed and duration columns. A terminal condition stops the clock. Chromium opened logs for an attempt with exit code 137.
- [x] **13. [CronJobs](kubikles-review.html#cronjobs/F)** · Show schedule, time zone, suspension and last run together. Step through projected times beside owned Jobs and concurrency policy. · Schedule and time zone now agree in local and windowed lists. Chromium stepped through suspended projections, concurrency and an owned Job. Regenerated and verified both row schemas.
- [x] **14. [ConfigMaps](kubikles-review.html#configmaps/F)** · Expand key names into visible volume and environment references. Select a consumer to inspect the exact field path. · One draft for keys and YAML, searchable binary and edited keys, scoped workload and mount paths, live revision comparison and guarded saves.
- [x] **15. [Secrets](kubikles-review.html#secrets/F)** · List type and key count. Inspect visible consumers with values masked, reserving timed reveal for authorized access. · Metadata key counts, focused 30s reveal with blur hiding, single-key replacement and masked changes. Tested preserving untouched bytes and blocking stale saves.
- [x] **16. [HPAs](kubikles-review.html#hpas/F)** · Pair observed metrics with targets above a replica range marking current and desired counts. Expand unavailable readings into conditions. · Metric identity matching, target ratios, desired and current range markers, and controller reasons for unavailable samples.
- [x] **17. [PDBs](kubikles-review.html#pdbs/F)** · Lead with allowed disruptions and observation freshness. Expand zero allowance into healthy counts, selectors and matching pods. · Observed generation and allowance lead the table. Zero opens expression-matched pods, readiness and eviction state.
- [x] **18. [Resource Quotas](kubikles-review.html#resourcequotas/F)** · Sort used and hard limits by remaining headroom within each resource. Expand scopes and matching admission events. · Cross-quota headroom ordered within each resource, scopes and admission events matching the exact quota.
- [x] **19. [Limit Ranges](kubikles-review.html#limitranges/F)** · Group bounds by container, pod and claim. Compare a selected request against minimum, default and maximum markers. · Rule-specific request, default and bound markers for containers, pods and claims with unit-aware comparisons.
- [x] **20. [Leases](kubikles-review.html#leases/F)** · Align holder, renewal time and duration. Freeze a reference time to inspect estimated expiry and possible clock skew. · Shared clock, freeze, estimated expiry, unknowns and clock skew alongside recorded holder and timestamps.
- [x] **21. [Services](kubikles-review.html#services/F)** · Align ports, targets and ready endpoint counts. Follow zero through selectors to pod conditions, labeling denied slice lookups. · Scope-aware backend inventory with named target ports, explicit unknown and denied reads, and selector matches beside empty pools.
- [x] **22. [Endpoints](kubikles-review.html#endpoints/F)** · Split ready and unready addresses. Open available target references or follow a truncation notice to EndpointSlices. · Ready and unready address targets, truncation to slice navigation, zone and family groups with independent flags and source indices.
- [x] **23. [Endpoint Slices](kubikles-review.html#endpointslices/F)** · Group slices by Service, address family and zone. Expand individual addresses with ready, serving, terminating and unknown states. · Ready and unready address targets, truncation to slice navigation, zone and family groups with independent flags and source indices.
- [x] **24. [Ingresses](kubikles-review.html#ingresses/F)** · Expand hosts into paths and backend ports. Show known certificate expiry and distinguish missing Services from inaccessible ones. · Host and path inspection, exact backend lookup, on-demand linked TLS expiry, class parameters, competing defaults and route assignments.
- [x] **25. [Ingress Classes](kubikles-review.html#ingressclasses/F)** · Keep controller, parameter reference and competing default badges together. Expand each class to inspect explicitly assigned routes. · Host and path inspection, exact backend lookup, on-demand linked TLS expiry, class parameters, competing defaults and route assignments.
- [x] **26. [Network Policies](kubikles-review.html#networkpolicies/F)** · Center selected pods between ingress and egress rules. Expand matching peers, labeling unreadable namespaces and unverified enforcement. · Pod-centered rules with expression selectors, CIDR exclusions, port ranges and per-namespace peer expansion. Unverified enforcement and denied reads stay explicit.
- [ ] **29. [PVCs](kubikles-review.html#pvcs/F)** · Pair request size, bound volume and mounting pod with the age of pending claims. Expand the latest provisioning event and class.
- [ ] **30. [PVs](kubikles-review.html#pvs/F)** · Group volumes by phase with capacity, reclaim policy and available claim references. Inspect a released volume’s recorded claim identity.
- [ ] **31. [Storage Classes](kubikles-review.html#storageclasses/F)** · Pin the default class above provisioner, binding, expansion and reclaim columns. Select two classes to highlight differing parameters.
- [ ] **32. [CSI Drivers](kubikles-review.html#csidrivers/F)** · List declared capabilities beside dependent classes. Expand registration by visible node and label unsupported and unknown features separately.
- [ ] **33. [CSI Nodes](kubikles-review.html#csinodes/F)** · Cross nodes with registered drivers, displaying allocatable volume counts. Select a cell to read its topology keys.
- [ ] **36. [Service Accounts](kubikles-review.html#serviceaccounts/F)** · Connect an account’s pods to visible namespace and cluster bindings. Show token mounting settings and label inaccessible scopes.
- [ ] **37. [Roles](kubikles-review.html#roles/F)** · Outline wildcards in a resource and verb grid. Expand a cell for API groups, name restrictions, rules and bound subjects.
- [ ] **38. [Cluster Roles](kubikles-review.html#clusterroles/F)** · Expand aggregation sources under each role. Separate cluster bindings from namespace bindings and highlight wildcard grants.
- [ ] **39. [Role Bindings](kubikles-review.html#rolebindings/F)** · Freeze the binding namespace while stepping through subjects. Resolve the referenced role and its rules in the inspector.
- [ ] **40. [Cluster Role Bindings](kubikles-review.html#clusterrolebindings/F)** · Keep cluster scope above roles and subjects. Filter by account namespace and launch an access check for one identity.
- [ ] **41. [Validating Webhooks](kubikles-review.html#validatingwebhooks/F)** · Align matched resources, failure policy, timeout and target. Expand a potentially blocking webhook to inspect selectors and available endpoints.
- [ ] **42. [Mutating Webhooks](kubikles-review.html#mutatingwebhooks/F)** · List configured rules by resource and operation. Inspect selectors, target and reinvocation policy without implying runtime order.
- [ ] **43. [Resource definitions](kubikles-review.html#crds/F)** · Group definitions by API group. Mark served versions separately from storage and open instances directly from a served version.
- [ ] **51. [Custom resource instances](kubikles-review.html#custom-instances/F)** · Keep identity and served version alongside server-defined columns. Expand reported conditions to compare observed and current generations when present.

## Inspection and metrics

- [x] **1. [Metrics overview](kubikles-review.html#metrics-overview/F)** · Rank CPU and memory consumers in aligned columns. Show live values, ages and coverage, with optional pinning of available historical samples. · Ranked live node and pod consumption, displayed coverage and age, and retained the allocation table. Chromium pinned a pod sample from the overview.
- [x] **2. [Metrics settings](kubikles-review.html#metrics-settings/F)** · Separate live and historical sources per context. Test Prometheus coverage and show retention before enabling VictoriaMetrics. · Kept separate context selections and tenant checks. Explicit Service tests sample 31 daily CPU and memory points and distinguish gaps from the configured retention policy. Verified source selection and rescan in Chromium.
- [x] **62. [Pod details](kubikles-review.html#pod-details/F)** · Inspect scheduling, containers and mounts. Compare CPU and memory against requests and limits for the whole pod or one container. · Scheduling, prior fields, container actions, effective requests, observed totals and per-container history share a responsive inspector. Tested with uneven samples.
- [x] **63. [Node topology](kubikles-review.html#node-topology/F)** · Hover or focus a pod for usage and requests. Select it for details or switch the grid from readiness to CPU or memory requests. · Keyboard and pointer tooltips show usage separately from requests. Chromium checked both request maps and Enter to inspect.
- [x] **64. [Node details](kubikles-review.html#node-detail/F)** · Compare CPU and memory with allocatable capacity, rank resident pods and inspect node conditions, taints and system details. · Usage and requested resources sit beside allocatable capacity. Chromium checked the pod rankings and links to diagnostics.
- [x] **65. [Node memory diagnostics](kubikles-review.html#node-diagnostics/F)** · Compare available memory and CPU, check pod requests and review recorded node conditions on the same timeline. · Aligned CPU usage, available memory, events and condition transitions. Chromium selected a pressure event and verified the reference time.
- [x] **66. [Resource metrics history](kubikles-review.html#metrics-history/F)** · Compare CPU and memory at the same time. Step through individual samples, switch the resource and pin the selected reading. · Switch one or both series, move through exact sample times and pin a reading. Missing points stay unknown. Tested the empty-to-loaded transition.
- [x] **71. [Dependency graph](kubikles-review.html#dependencies/F)** · Place ingress, Service, EndpointSlice, pod and node in fixed columns. Expand siblings and inspect each link’s source field or lookup gap. · Route table follows backend, slice, pod and node fields with siblings and lookup gaps. The interactive graph stays available.

## Logs, consoles, files and diagnostics

- [x] **67. [Container logs](kubikles-review.html#logs/F)** · Freeze timestamps beside output. Pause on a line, pin it beside events and retain search when switching to previous output. · Sticky timestamps, pause and inspect, session pins, reference time jumps and search across previous output. Verified in Chromium and tested the streaming and log selection helpers.
- [ ] **68. [Pod shell](kubikles-review.html#shell/F)** · Lock cluster, namespace, pod and container above the prompt. Suspend input on context changes or replacement until identity is reviewed.
- [ ] **69. [Node shell](kubikles-review.html#node-shell/F)** · Review node, privileges and helper image before connecting. Keep a prominent host header and track temporary pod creation and cleanup.
- [ ] **70. [Pod files](kubikles-review.html#pod-files/F)** · Keep container and mount breadcrumbs above a file preview. Mark read-only paths and queue transfers for destination and conflict review.
- [ ] **44. [Flow Timeline](kubikles-review.html#flow-timeline/F)** · Anchor the selected workload above lanes for related events, restarts and available logs. Mark a time and label inaccessible sources.
- [ ] **45. [Multi-Pod Logs](kubikles-review.html#multi-log-viewer/F)** · Merge timestamped lines with fixed pod and container labels. Pause streams together and mark denied or disconnected sources in the gutter.
- [ ] **46. [Resource Diff](kubikles-review.html#resource-diff/F)** · Pin each context and namespace above aligned manifests. Fold server-managed fields and step through remaining changes with arrow keys.
- [ ] **47. [RBAC Checker](kubikles-review.html#rbac-checker/F)** · Autocomplete identity, verb, resource and scope. Display allowed, denied or indeterminate beside the authorization response.
- [ ] **48. [Issue Detector](kubikles-review.html#issue-detector/F)** · Rank findings by severity and affected count. Expand the rule into dated evidence, linked resources and checks skipped for permissions.
- [ ] **49. [Scratch Pad](kubikles-review.html#scratchpad/F)** · Keep notes in a pinned tab. Insert context, timestamp and resource link at the caret, excluding secret values.
- [ ] **50. [Embedded Browser](kubikles-review.html#embedded-browser/F)** · Keep context, temporary browser pod and local forward above the page. Link listener failures to details and track cleanup on stop.

## Editors, changes and forwarding

- [ ] **72. [YAML editor](kubikles-review.html#yaml-editor/F)** · Link validation errors to changed fields. Pause on server updates and compare original, draft and live revisions before merging.
- [x] **73. [ConfigMap editor](kubikles-review.html#configmap-editor/F)** · Mark edited and binary keys in a persistent index. Compare each draft with live content beside mount and environment references. · One draft for keys and YAML, searchable binary and edited keys, scoped workload and mount paths, live revision comparison and guarded saves.
- [x] **74. [Secret editor](kubikles-review.html#secret-editor/F)** · Mask every value in the change list. Replace one key, review consumers and allow temporary reveal only for the focused value. · Metadata key counts, focused 30s reveal with blur hiding, single-key replacement and masked changes. Tested preserving untouched bytes and blocking stale saves.
- [x] **75. [Certificate viewer](kubikles-review.html#cert-viewer/F)** · Step through the chain by issuer and lifetime. Flag missing intermediates and compare certificate names with linked ingress hosts. · Issuer and lifetime navigation, missing issuer warning, linked Ingress DNS SAN comparison and retained raw PEM and expiry filtering.
- [ ] **76. [Operator actions](kubikles-review.html#operator-actions/F)** · Select targets by identity and review the affected set. Invalidate on context changes and link accepted requests to available status events.
- [x] **77. [Scale workload](kubikles-review.html#scale/F)** · Preview the extra CPU and memory requested by new replicas beside namespace quota headroom and any autoscaler warning. · CPU and memory request changes, projected quota headroom, matching autoscaler and budget notices, and a target identity check before submit.
- [x] **78. [Ingress forward profile](kubikles-review.html#ingress-forward-profile/F)** · Select the controller and listener ports. Preview matched hosts, suffix conflicts and proposed hosts file edits before activation. · Profiles expose controller and cleanup state. An activation preview pairs matching routes with competing profiles and platform-specific DNS or legacy hosts changes.
- [x] **79. [New port forward](kubikles-review.html#portforward-dialog/F)** · Tab from remote target to loopback address and local port. Preserve the target on collisions and review wider exposure explicitly. · Shared Pod and Service form verifies context, target ports and loopback availability, retains a failed target for retry, and stops one listener at a time. Wider binds remain unavailable.
- [x] **27. [Port Forwards](kubikles-review.html#portforwards/F)** · Align local address, context, namespace and target. Stop one tunnel inline or reopen a failed binding with a loopback suggestion. · Shared Pod and Service form verifies context, target ports and loopback availability, retains a failed target for retry, and stops one listener at a time. Wider binds remain unavailable.
- [x] **28. [Ingress Forwards](kubikles-review.html#ingressforwards/F)** · Show profile controller, suffixes and cleanup state. Expand conflicts to compare competing listeners and pending hosts file changes. · Profiles expose controller and cleanup state. An activation preview pairs matching routes with competing profiles and platform-specific DNS or legacy hosts changes.

## Helm

- [ ] **34. [Releases](kubikles-review.html#helmreleases/F)** · Separate Helm status from visible workload health beside revision and chart version. Compare a failed revision with its predecessor.
- [ ] **35. [Chart Sources](kubikles-review.html#helmrepos/F)** · Show source type, sign-in state, index age and refresh errors. Keep cached versions searchable during individual retries.
- [ ] **80. [Release details](kubikles-review.html#helm-detail/F)** · Keep a revision list beside values, manifests, notes and recorded hooks. Label live workload health separately and preview rollback.
- [ ] **81. [Helm change preview](kubikles-review.html#helm-preview/F)** · Group rendered creates, updates and removals. Review deletions, hooks and incomplete checks first, masking Secret contents throughout.
- [ ] **82. [Upgrade release](kubikles-review.html#helm-upgrade/F)** · Fix release and namespace above version selection. Compare retained overrides with candidate defaults and follow edited values into rendered manifests.
- [ ] **83. [Add chart source](kubikles-review.html#helm-repo-add/F)** · Detect index or OCI source from the address. Preview resolved host, authentication needs and available sample charts before saving.
- [ ] **84. [Registry sign-in](kubikles-review.html#oci-login/F)** · Keep registry host and account above masked credentials. Show storage choice and test read access against the intended repository.

## Tools and preferences

- [ ] **85. [AI assistant](kubikles-review.html#ai-chat/F)** · Pin the provider, cluster and redacted excerpts above the composer. Remove individual lines before sending and open cited evidence when available.
- [ ] **87. [App performance](kubikles-review.html#app-performance/F)** · Align local memory, frame time and active watch counts. Select an interval to compare open tunnels and retained terminals.
- [ ] **88. [Debug log viewer](kubikles-review.html#debug-log-viewer/F)** · Filter app logs by subsystem and severity. Show session boundaries and preview redactions for a selected time range before export.
- [ ] **89. [App preferences](kubikles-review.html#settings-app/F)** · Preview which cluster tabs reopen on startup. Keep app version and a shortcut to local crash logs alongside restoration settings.
- [ ] **90. [AI providers](kubikles-review.html#settings-ai/F)** · Show endpoint, model, credential status and permitted data types per provider. Test the selected connection before directing chats there.
- [ ] **91. [Debug settings](kubikles-review.html#settings-debug/F)** · Group diagnostic switches by subsystem. Preview redacted messages and source markers alongside the active verbosity and its expiration when set.
- [ ] **92. [Kubernetes settings](kubikles-review.html#settings-kubernetes/F)** · Compare inherited and overridden connection settings per context. Highlight changes that require reconnecting before applying them.
- [ ] **93. [Log preferences](kubikles-review.html#settings-logs/F)** · Update a sample stream as wrapping, timestamps and line limits change. Keep a search match centered inside a long entry.
- [ ] **94. [Performance settings](kubikles-review.html#settings-performance/F)** · Preview polling intervals and batching against current watch counts. Mark reconnect requirements and offer a reset for each setting.
- [ ] **95. [Appearance](kubikles-review.html#settings-ui/F)** · Preview theme, density and type size on a pod table and terminal. Show focus, failure, unknown and denied states together.
- [ ] **96. [Edit sidebar](kubikles-review.html#customize-menu/F)** · Edit sidebar groups in place with announced keyboard moves. Search hidden destinations and restore one item at a time.
- [ ] **97. [All settings](kubikles-review.html#settings-flat/F)** · Search labels and paths across a scoped table of defaults and current values. Filter overrides and reset the focused row.
- [ ] **98. [Settings JSON](kubikles-review.html#settings-json/F)** · Compare masked draft and last saved JSON. Mark schema errors in the gutter and jump to corresponding visual controls.

## Plugins

- [ ] **99. [Plugin management](kubikles-review.html#plugins/F)** · List installed tools with contributed pages, source, version pins, health and grants. Search by capability in adjacent discovery results.
- [ ] **100. [Add plugin](kubikles-review.html#plugin-add/F)** · Accept direct URLs and GitHub releases in one field. Resolve the artifact, compatible version and available publisher details before grant review.
- [ ] **101. [Review installation](kubikles-review.html#plugin-install-review/F)** · Fix origin, reported publisher and digest above feature-linked permissions. Mark unverified packages and leave optional grants off by default.
- [ ] **102. [Versions & rollback](kubikles-review.html#plugin-updates/F)** · Compare pinned and candidate source, checksum and grant changes. Show available rollback copies and preview an earlier revision.
- [ ] **103. [Developer sources](kubikles-review.html#plugin-advanced/F)** · Keep developer sources collapsed. Separate Git revisions, local files and folders, previewing resolved paths and changes before import.
- [ ] **104. [Plugin text editor](kubikles-review.html#text-editor/F)** · Label temporary and saved drafts in the status strip. Preview formatting changes, jump to errors and explain unavailable clipboard access.
- [ ] **105. [WebAssembly tool](kubikles-review.html#wasm-tool/F)** · Pair submitted input with output. Show the pinned module revision, input limit and granted capabilities above the Run control.

## Desktop and phone companion

- [ ] **86. [Link a phone](kubikles-review.html#phone-link/F)** · Place an expiring invitation beside certificate identity and granted scope. List each phone’s last contact and individual revocation control.
- [ ] **111. [Desktop phone trust setup](kubikles-review.html#phone-setup/F)** · Pin the desktop fingerprint beside iOS and Android installation steps. Verify the fingerprint and HTTPS connection before revealing the pairing code.
- [ ] **112. [Desktop mobile preview](kubikles-review.html#companion-preview/F)** · Keep a live-impact warning and simulation label above the centered phone. Preserve position across three sizes, rotation and fit changes.
- [ ] **106. [Phone pairing & renewal](kubikles-review.html#companion-pair/F)** · Scan or paste an invitation, then confirm desktop identity and cluster scope. Keep expiry and renewal prominent after linking.
- [ ] **107. [Phone resource browser](kubikles-review.html#companion-browse/F)** · Keep context, namespace and freshness above tall rows. Place Problems within thumb reach and preserve scroll position when filtering.
- [ ] **108. [Phone pod detail](kubikles-review.html#companion-details/F)** · Pin cluster and pod identity above owner and node links. Expand a container’s latest exit to open matching previous logs.
- [ ] **109. [Phone logs](kubikles-review.html#companion-logs/F)** · Keep the container picker fixed above wrapped lines. Pause on scroll and show an unread count on the return-to-live button.
- [ ] **110. [Phone action review](kubikles-review.html#companion-actions/F)** · Review cluster, namespace, owner, pod UID and eviction impact. Recheck freshness before holding to confirm and refresh uncertain outcomes before retrying.
- [ ] **113. [Phone context and namespace switch](kubikles-review.html#companion-context/F)** · Compare current and proposed cluster, namespace and access in a bottom sheet. Confirm the switch for this phone alone.
- [ ] **114. [Phone resource picker](kubikles-review.html#companion-kinds/F)** · Keep kind and API group search above expandable sections. Mark the selected kind with cobalt brackets and hatch unknown counts.
- [ ] **115. [Phone resource detail](kubikles-review.html#companion-resource/F)** · Fix kind and identity above expandable specification and status fields. Follow a reference and return to the same field.
- [ ] **116. [Phone controller action](kubikles-review.html#companion-resource-actions/F)** · Review each controller target’s UID and proposed change in tall rows. Show individual outcomes and recheck uncertain results without resubmitting.
- [ ] **117. [Phone session settings](kubikles-review.html#companion-settings/F)** · Show the paired desktop address, fingerprint and expiry above a separate sign-out row. Confirm which phone disconnects and explain reconnection.

## Release checks

- [ ] Run the frontend suite, type checks and production build.
- [ ] Exercise real application views at laptop, wide and phone widths, in light and dark themes. Test keyboard and touch navigation.
- [ ] Verify affected backend and browser integration paths. Record any limits.
- [ ] Reconcile every view with the capability inventory and record remaining differences.
