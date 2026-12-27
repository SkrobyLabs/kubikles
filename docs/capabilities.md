# What Kubikles can do

Kubikles connects to existing Kubernetes clusters from a desktop window, a browser served by a host, or a paired phone. This inventory describes the app at `b723d250` before the redesign. Use it to find a workflow and the code responsible for it. The [design audit](../design/capability-review.md) records where the first prototype reduced those capabilities.

## Start with a question

| Question | Where to start |
| --- | --- |
| Why did a workload stop serving? | Inspect [pods and controllers](#workloads), check events and previous logs, then trace [services and routes](#network). |
| Is this node under pressure? | Compare [metrics](#metrics), then check pod placement, commitment and [node diagnostics](#inspection). |
| Can a change go ahead? | Check [access](#access-control), [budgets and quotas](#config), review the selected identities and watch the individual results. |
| What changed between releases? | Compare resources under [Diagnostics](#diagnostics) or inspect revision values and manifests under [Helm](#helm). |
| How do I reach an internal service? | Choose a [local forward](#forwarding) or use the embedded browser when available. |
| Can I add a tool? | Review [plugins](#plugins), the package source, compatibility, requested access and rollback options. |
| What can I do from a phone? | Start with [desktop pairing](#desktop-companion), then see [Companion](#companion) for the phone’s scope and actions. |

## Shared behavior and limits

- **Navigation** · Switch contexts, change namespace, customize navigation, search commands, open multiple resource tabs and [share a Kubikles link](features/kubikles-links.md) to a supported view or selection.
- **Lists** · Watch changes, manually refresh or use timed polling where supported. Search and sort resources, configure columns, save views, select rows and inspect their full fields, related objects, events and manifests. The available filters and actions depend on the kind.
- **Operations** · Cluster access follows the active Kubernetes identity. Creating, changing and deleting objects, executing a shell and reading sensitive data each require the relevant permissions. A submitted operation can still be pending or fail.
- **Data** · Metrics sources are chosen by context. Historical series, coverage, log retention and event detail depend on what the cluster and provider expose. The [polling guide](features/non-streaming-access.md) covers environments where streams are unavailable.
- **Extensions** · Some pages and row actions come from [bundled or installed plugins](plugins.md). Availability also depends on platform, policy, enabled state and grants. [Custom scan rules](custom-issue-rules.md) and [operator actions](operator-actions.md) extend different workflows.
- **Deployment** · [Desktop](getting-started.md) uses a native webview. [Server mode](server-mode.md) uses the host’s shared cluster connection and requires an appropriate access boundary. The [paired companion](companion-architecture.md) has its own navigation and a restricted API. It does not provide a general shell, YAML editor or Secret value viewer.

## Capability index

## Metrics

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Metrics overview | See live cluster CPU, memory, reservations, commitment and pod-slot occupancy. Compare usage and scheduling headroom across nodes. | [MetricsOverview](../frontend/src/features/cluster/metrics/MetricsOverview.tsx) |
| Metrics settings | Discover services, test reachability and choose live and historical sources per context. Use Metrics API, Prometheus or VictoriaMetrics where supported. | [MetricsList](../frontend/src/features/cluster/metrics/MetricsList.tsx) · [MetricService](../frontend/src/features/cluster/metrics/MetricService.tsx) |

## Cluster

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Nodes | Inspect readiness, scheduling, taints, addresses, capacity and resident pods. Cordon, uncordon or review removal. Open topology, metrics, diagnostics or a node shell. | [NodeList](../frontend/src/features/cluster/nodes/NodeList.tsx) · [NodeActionsMenu](../frontend/src/features/cluster/nodes/NodeActionsMenu.tsx) |
| Namespaces | Review phase, resource usage and quotas. Narrow the active workspace to a namespace, inspect events and edit or remove eligible objects. | [NamespaceList](../frontend/src/features/cluster/namespaces/NamespaceList.tsx) · [BulkActionModal](../frontend/src/components/shared/BulkActionModal.tsx) |
| Events | Sort and filter by time, type, reason and involved object. Inspect occurrence counts, messages and reporting source and follow an available target. | [EventList](../frontend/src/features/cluster/events/EventList.tsx) · [viewColumns](../frontend/src/features/cluster/events/viewColumns.tsx) |
| Priority Classes | Check numeric priority, preemption policy, global defaults, description and creation time. | [PriorityClassList](../frontend/src/features/cluster/priorityclasses/PriorityClassList.tsx) · [PriorityClassDetails](../frontend/src/components/shared/PriorityClassDetails.tsx) |

## Workloads

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Pods | Inspect pod health, containers, readiness, restarts, placement and usage. Stream logs, exec, forward a port, inspect files, review eviction or deletion and compare objects. | [viewColumns](../frontend/src/features/workloads/pods/viewColumns.tsx) · [usePodActions](../frontend/src/features/workloads/pods/usePodActions.tsx) |
| Deployments | Monitor rollout conditions and replica counts. Inspect images, selectors and child pods. Scale and restart eligible workloads. | [DeploymentList](../frontend/src/features/workloads/deployments/DeploymentList.tsx) · [ComparisonMenuItems](../frontend/src/components/shared/ComparisonMenuItems.tsx) |
| StatefulSets | Review ready replicas, stable identities, update strategy, pod templates and claim templates. Follow associated pods and scale workloads. | [StatefulSetDetails](../frontend/src/components/shared/StatefulSetDetails.tsx) · [StatefulSetList](../frontend/src/features/workloads/statefulsets/StatefulSetList.tsx) |
| DaemonSets | Compare desired, current, ready and unavailable placements. Inspect the update strategy, node selector and matching pods. | [DaemonSetDetails](../frontend/src/components/shared/DaemonSetDetails.tsx) · [DaemonSetList](../frontend/src/features/workloads/daemonsets/DaemonSetList.tsx) |
| ReplicaSets | Follow owners, selectors, images, versions and current or desired replica counts. Inspect child pods and scale when appropriate. | [viewColumns](../frontend/src/features/workloads/replicasets/viewColumns.tsx) · [ComparisonMenuItems](../frontend/src/components/shared/ComparisonMenuItems.tsx) |
| Jobs | Compare executions, retries, completions, durations and failure conditions. Inspect pod attempts and logs. | [JobList](../frontend/src/features/workloads/jobs/JobList.tsx) · [useJobActions](../frontend/src/features/workloads/jobs/useJobActions.tsx) |
| CronJobs | Inspect schedule, time zone, concurrency, suspension, job history and the next run. Review owned Jobs and available run controls. | [CronJobDetails](../frontend/src/components/shared/CronJobDetails.tsx) · [CronJobActionsMenu](../frontend/src/features/workloads/cronjobs/CronJobActionsMenu.tsx) |

## Config

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| ConfigMaps | Filter system entries, inspect configuration keys and open the text or binary editor. Compare, back up or edit the manifest. | [ConfigMapList](../frontend/src/features/config/configmaps/ConfigMapList.tsx) · [viewColumns](../frontend/src/features/config/configmaps/viewColumns.tsx) |
| Secrets | Filter Helm-owned objects, inspect type and data keys, and reveal or edit individual authorized values. Inspect supported certificate data. | [SecretList](../frontend/src/features/config/secrets/SecretList.tsx) · [SecretActionsMenu](../frontend/src/features/config/secrets/SecretActionsMenu.tsx) |
| HPAs | Inspect the scale target, current and desired counts, minimum and maximum, metric targets and scaling conditions. | [HPAList](../frontend/src/features/config/hpas/HPAList.tsx) · [HPADetails](../frontend/src/components/shared/HPADetails.tsx) |
| PDBs | Check allowed disruptions, selectors, desired and current health, expected pods and disruption conditions. | [PDBList](../frontend/src/features/config/pdbs/PDBList.tsx) · [PDBDetails](../frontend/src/components/shared/PDBDetails.tsx) |
| Resource Quotas | Compare used and hard limits by resource. Inspect scope restrictions and quota consumption. | [ResourceQuotaList](../frontend/src/features/config/resourcequotas/ResourceQuotaList.tsx) · [ResourceQuotaDetails](../frontend/src/components/shared/ResourceQuotaDetails.tsx) |
| Limit Ranges | Inspect admission rules by resource and object type, including minimum, default request, default limit, maximum and ratios. | [LimitRangeDetails](../frontend/src/components/shared/LimitRangeDetails.tsx) · [resourceRegistry](../frontend/src/utils/resourceRegistry.ts) |
| Leases | Inspect holder identity, acquisition and renewal times, duration and transitions to investigate leader election. | [LeaseList](../frontend/src/features/config/leases/LeaseList.tsx) · [LeaseDetails](../frontend/src/components/shared/LeaseDetails.tsx) |

## Network

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Services | Inspect service type, addresses, traffic policy, selectors, named ports and targets. Open endpoints and start a local forward. | [ServiceList](../frontend/src/features/network/services/ServiceList.tsx) · [ServiceDetails](../frontend/src/components/shared/ServiceDetails.tsx) |
| Endpoints | Inspect ready and unready addresses, ports, protocols and available target references. | [EndpointsList](../frontend/src/features/network/endpoints/EndpointsList.tsx) · [EndpointsDetails](../frontend/src/components/shared/EndpointsDetails.tsx) |
| Endpoint Slices | Trace a Service to its slices, address families, topology and endpoint conditions. | [EndpointSliceList](../frontend/src/features/network/endpointslices/EndpointSliceList.tsx) · [EndpointSliceDetails](../frontend/src/components/shared/EndpointSliceDetails.tsx) |
| Ingresses | Inspect class, hosts, paths, backends and TLS associations. Review available certificates and start supported forwarding. | [IngressList](../frontend/src/features/network/ingresses/IngressList.tsx) · [semantics](../frontend/src/features/network/ingresses/semantics.ts) |
| Ingress Classes | Inspect the controller, default status and parameter reference for each class. | [IngressClassList](../frontend/src/features/network/ingressclasses/IngressClassList.tsx) · [YamlEditor](../frontend/src/components/shared/YamlEditor.tsx) |
| Network Policies | Inspect selected pods, direction, peer selectors, IP blocks, ports and exceptions in configured rules. | [NetworkPolicyList](../frontend/src/features/network/networkpolicies/NetworkPolicyList.tsx) · [NetworkPolicyDetails](../frontend/src/components/shared/NetworkPolicyDetails.tsx) |

## Forwarding

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Port Forwards | Create, edit, save, favorite, start, stop, retry and remove mappings. Choose binding, local and remote ports, persistence and browser behavior. | [PortForwardList](../frontend/src/features/portforwards/PortForwardList.tsx) |
| Ingress Forwards | Manage named controller profiles, suffixes and listeners. Inspect routing conflicts, startup, shutdown and cleanup. | [IngressForwardList](../frontend/src/features/ingressforwards/IngressForwardList.tsx) · [forwarding](../frontend/src/features/ingressforwards/forwarding.ts) |
| Ingress forward profile | Configure an ingress controller, service ports and one or more suffixes. Review coverage, conflicts and local routing effects. | [IngressForwardProfileDialog](../frontend/src/features/ingressforwards/IngressForwardProfileDialog.tsx) · [forwarding](../frontend/src/features/ingressforwards/forwarding.ts) |
| New port forward | Choose a pod or service and configure remote and local endpoints, label, browser and startup behavior. | [PortForwardDialog](../frontend/src/features/portforwards/PortForwardDialog.tsx) |

## Storage

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| PVCs | Inspect requested and bound storage, class, modes and events. Follow the volume and review expansion when allowed. | [PVCList](../frontend/src/features/storage/pvc/PVCList.tsx) · [PVCDetails](../frontend/src/components/shared/PVCDetails.tsx) |
| PVs | Inspect claim references, capacity, access modes, reclaim policy, volume source and lifecycle state. | [PVList](../frontend/src/features/storage/pv/PVList.tsx) · [PVDetails](../frontend/src/components/shared/PVDetails.tsx) |
| Storage Classes | Inspect the default, provisioner parameters, binding mode, expansion, reclaim policy and mount options. | [StorageClassList](../frontend/src/features/storage/storageclass/StorageClassList.tsx) · [StorageClassDetails](../frontend/src/components/shared/StorageClassDetails.tsx) |
| CSI Drivers | Inspect attachment and lifecycle capabilities, topology support, token requests and filesystem group policy. | [CSIDriverList](../frontend/src/features/storage/csidrivers/CSIDriverList.tsx) |
| CSI Nodes | Inspect each registered driver, node ID, topology keys and allocatable volume limits. | [CSINodeList](../frontend/src/features/storage/csinodes/CSINodeList.tsx) · [CSINodeDetails](../frontend/src/components/shared/CSINodeDetails.tsx) |

## Helm

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Releases | Browse releases by namespace and status. Inspect values and history, preview changes and review upgrades, rollback or uninstall with write access. | [HelmReleaseList](../frontend/src/features/helm/releases/HelmReleaseList.tsx) · [useHelmReleaseActions](../frontend/src/features/helm/releases/useHelmReleaseActions.tsx) |
| Chart Sources | Manage chart repositories and OCI registries, source precedence, index updates and sign-in state. | [HelmRepoList](../frontend/src/features/helm/repos/HelmRepoList.tsx) |
| Release details | Review release revisions, values, rendered resources, chart notes and available events. Select a revision for rollback. | [HelmReleaseDetails](../frontend/src/features/helm/releases/HelmReleaseDetails.tsx) · [HelmReleaseHistoryTab](../frontend/src/features/helm/releases/HelmReleaseHistoryTab.tsx) |
| Helm change preview | Inspect rendered templates and dry-run results before a change. Review manifests, notes and validation failures. | [HelmPreviewDialog](../frontend/src/features/helm/releases/HelmPreviewDialog.tsx) |
| Upgrade release | Select source and chart version, adjust values, review schema errors and control upgrade execution options. | [HelmUpgradeDialog](../frontend/src/features/helm/releases/HelmUpgradeDialog.tsx) · [HelmReleaseList](../frontend/src/features/helm/releases/HelmReleaseList.tsx) |
| Add chart source | Register a chart source with its address, name, authentication options and priority. | [HelmRepoAddDialog](../frontend/src/features/helm/repos/HelmRepoAddDialog.tsx) |
| Registry sign-in | Sign into a registry using a supported credential method and choose how to retain access. | [OCIRegistryLoginDialog](../frontend/src/features/helm/oci/OCIRegistryLoginDialog.tsx) · [HelmRepoList](../frontend/src/features/helm/repos/HelmRepoList.tsx) |

## Access Control

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Service Accounts | Review token automount policy, image pull and Secret references and related identities. | [ServiceAccountList](../frontend/src/features/access-control/serviceaccounts/ServiceAccountList.tsx) · [ServiceAccountDetails](../frontend/src/components/shared/ServiceAccountDetails.tsx) |
| Roles | Read namespaced policy rules with API groups, resources, verbs and name restrictions. | [RoleList](../frontend/src/features/access-control/roles/RoleList.tsx) · [RoleDetails](../frontend/src/components/shared/RoleDetails.tsx) |
| Cluster Roles | Inspect cluster-wide rules and aggregation selectors. Review broad grants in the relevant scope. | [ClusterRoleList](../frontend/src/features/access-control/clusterroles/ClusterRoleList.tsx) · [ClusterRoleDetails](../frontend/src/components/shared/ClusterRoleDetails.tsx) |
| Role Bindings | Resolve the referenced Role or ClusterRole and inspect its binding namespace and subjects. | [RoleBindingDetails](../frontend/src/components/shared/RoleBindingDetails.tsx) · [resourceRegistry](../frontend/src/utils/resourceRegistry.ts) |
| Cluster Role Bindings | Inspect cluster role references, users, groups and service account namespaces across the cluster. | [ClusterRoleBindingDetails](../frontend/src/components/shared/ClusterRoleBindingDetails.tsx) · [ClusterRoleBindingList](../frontend/src/features/access-control/clusterrolebindings/ClusterRoleBindingList.tsx) |

## Admission Control

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Validating Webhooks | Inspect admission operations, resource matches, selectors, failure policy, timeout and target configuration. | [ValidatingWebhookList](../frontend/src/features/cluster/webhooks/ValidatingWebhookList.tsx) · [ValidatingWebhookDetails](../frontend/src/components/shared/ValidatingWebhookDetails.tsx) |
| Mutating Webhooks | Inspect matching rules, webhook client, failure and reinvocation policies and namespace or object selectors. | [MutatingWebhookList](../frontend/src/features/cluster/webhooks/MutatingWebhookList.tsx) · [MutatingWebhookDetails](../frontend/src/components/shared/MutatingWebhookDetails.tsx) |

## Custom Resources

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Resource definitions | Browse custom definitions by group, scope and kind. Distinguish served, storage and deprecated versions and open instances. | [CRDList](../frontend/src/features/customresources/definitions/CRDList.tsx) · [semantics](../frontend/src/features/customresources/definitions/semantics.ts) |
| Custom resource instances | Inspect version-specific custom resources using server-defined columns, object status, events and manifest. Review supported operator actions. | [CustomResourceList](../frontend/src/features/customresources/instances/CustomResourceList.tsx) · [useOperatorActions](../frontend/src/features/customresources/actions/useOperatorActions.tsx) |

## Diagnostics

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Flow Timeline | Correlate a workload’s lifecycle, events, restarts and available log evidence over a chosen time range. | [FlowTimeline](../frontend/src/features/diagnostics/FlowTimeline.tsx) |
| Multi-Pod Logs | Combine logs from multiple pods and containers. Identify sources, filter, pause, inspect context and export results. | [MultiLogViewer](../frontend/src/features/diagnostics/MultiLogViewer.tsx) |
| Resource Diff | Compare real resources across selections. Switch between structured and text changes and inspect manifest differences. | [ResourceDiff](../frontend/src/features/diagnostics/ResourceDiff.tsx) · [UIContext](../frontend/src/context/UIContext.tsx) |
| RBAC Checker | Test a user, group or service account against a verb, API resource, subresource and scope. Inspect the access decision. | [RBACChecker](../frontend/src/features/diagnostics/RBACChecker.tsx) |
| Issue Detector | Select scan coverage and rules, review skipped checks and grouped findings, and follow evidence to affected resources. | [IssueDetector](../frontend/src/features/diagnostics/IssueDetector.tsx) |
| Scratch Pad | Edit, format, copy and retain working notes according to the active editor, language and granted permissions. | [TextEditor](../frontend/src/plugins/TextEditor.tsx) |
| Embedded Browser | Navigate internal applications through the browser session or a local forward. Manage the temporary pod, namespace, listener and cleanup. | [EmbeddedBrowser](../frontend/src/features/cluster/embeddedbrowser/EmbeddedBrowser.tsx) |

## Workspace

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Contexts & pinned tabs | Open and switch cluster tabs, search saved contexts and manage additional kubeconfig sources. Return to an existing workspace. | [ContextManager](../frontend/src/components/layout/ContextManager.tsx) · [ContextTabsContext](../frontend/src/context/ContextTabsContext.tsx) |
| Edit connection | Review connection details, namespace, credentials, impersonation and TLS settings. Check the configuration before use. | [ContextEditor](../frontend/src/components/layout/ContextEditor.tsx) · [ContextManager](../frontend/src/components/layout/ContextManager.tsx) |
| Disconnected cluster | Inspect connection failures, copy diagnostics, retry or switch to another context. | [App](../frontend/src/App.tsx) · [K8sContext](../frontend/src/context/K8sContext.tsx) |
| Command palette | Search destinations and commands, open tools and follow Kubikles links using the keyboard. | [CommandPalette](../frontend/src/components/shared/CommandPalette.tsx) · [useCommandPaletteItems](../frontend/src/hooks/useCommandPaletteItems.tsx) |
| Saved views | Store named resource views with namespace, filters, sort and column preferences. Reapply or change the default view. | [SavedViewsDropdown](../frontend/src/components/shared/SavedViewsDropdown.tsx) · [useSavedViews](../frontend/src/hooks/useSavedViews.tsx) |
| Choose columns | Choose visible fields, reorder and resize columns and restore the default layout. | [ResourceListHeader](../frontend/src/components/shared/ResourceListHeader.tsx) · [ResourceList](../frontend/src/components/shared/ResourceList.tsx) |
| Notifications | Monitor pod restarts and replacement events, configure alerts and sounds, and act on relevant notifications. | [PodList](../frontend/src/features/workloads/pods/PodList.tsx) · [usePodNotifications](../frontend/src/hooks/usePodNotifications.tsx) |
| Create resource | Create supported resources from a namespaced or cluster-scoped starter and edit YAML before submitting. | [App](../frontend/src/App.tsx) · [CreateResourceModal](../frontend/src/components/shared/CreateResourceModal.tsx) |
| Review bulk action | Review selected resources, exclude unsupported operations, back up eligible data, pace changes, pause, resume and inspect per-object results. | [BulkActionModal](../frontend/src/components/shared/BulkActionModal.tsx) · [DeploymentList](../frontend/src/features/workloads/deployments/DeploymentList.tsx) |
| Debug cluster | Configure a simulated cluster in development builds to exercise workloads, resource counts and reset behavior. | [DebugClusterPanel](../frontend/src/components/layout/DebugClusterPanel.tsx) |

## Inspection

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Pod details | Inspect scheduling, metadata, status, conditions, init and regular containers, environment references, ports, mounts and prior exits. | [PodDetails](../frontend/src/components/shared/PodDetails.tsx) · [usePodActions](../frontend/src/features/workloads/pods/usePodActions.tsx) |
| Node topology | Explore placement across nodes. Inspect pod state, requests and usage, then open the selected resource or review an eviction. | [NodeTopology](../frontend/src/features/cluster/topology/NodeTopology.tsx) · [topologyUtils](../frontend/src/features/cluster/topology/topologyUtils.ts) |
| Node details | Read node conditions, messages, system information, addresses, taints, capacity and assigned pods. | [NodeDetails](../frontend/src/components/shared/NodeDetails.tsx) · [NodeMetricsTab](../frontend/src/components/shared/NodeMetricsTab.tsx) |
| Node memory diagnostics | Investigate node memory pressure with kubelet headroom, OS and workload memory, pressure episodes and historical contributors when the provider supports them. | [NodeMemoryDiagnosticsTab](../frontend/src/components/shared/NodeMemoryDiagnosticsTab.tsx) · [NodeMemoryDiagnosticView](../frontend/src/components/shared/NodeMemoryDiagnosticView.tsx) |
| Resource metrics history | Inspect CPU, memory, pod counts, restart and network series where available. Change intervals, zoom and compare markers and reference guides. | [PodMetricsTab](../frontend/src/components/shared/PodMetricsTab.tsx) · [ControllerMetricsTab](../frontend/src/components/shared/ControllerMetricsTab.tsx) |
| Container logs | Select pod, sibling replica and container. Read current or previous output, follow, pause, filter with context, select lines, copy and download. | [LogViewer](../frontend/src/components/shared/log-viewer/LogViewer.tsx) |
| Pod shell | Connect an interactive terminal to a selected pod container and manage its session. | [PodShellTab](../frontend/src/features/workloads/pods/PodShellTab.tsx) · [Terminal](../frontend/src/components/shared/Terminal.tsx) |
| Node shell | Connect through a privileged node helper where authorized and manage session cleanup. | [NodeShellTab](../frontend/src/features/cluster/nodes/NodeShellTab.tsx) |
| Pod files | Browse mounted paths, preview files, transfer files and review supported changes through pod exec or a permitted helper. | [PodFileBrowser](../frontend/src/components/shared/PodFileBrowser.tsx) |
| Dependency graph | Explore owners, children, selectors and dependencies in a movable graph. Follow connected resources to inspection and editing. | [DependencyGraph](../frontend/src/components/shared/DependencyGraph.tsx) |
| YAML editor | Edit manifests with validation, version conflict handling, reload or explicit overwrite and controller warnings. | [YamlEditor](../frontend/src/components/shared/YamlEditor.tsx) |
| ConfigMap editor | Edit individual text or Base64 entries, search keys and download values. Switch between keys and the manifest. | [ConfigMapEditor](../frontend/src/components/shared/ConfigMapEditor.tsx) |
| Secret editor | Inspect masked entries, deliberately reveal or replace a value and download authorized text or binary data. | [SecretEditor](../frontend/src/components/shared/SecretEditor.tsx) |
| Certificate viewer | Review a PEM chain, validity, issuer, subject, alternate names, fingerprint, key uses and public certificate text. | [CertificateModal](../frontend/src/plugins/cert-viewer/CertificateModal.tsx) · [EditorValueActions](../frontend/src/plugins/EditorValueActions.tsx) |
| Operator actions | Discover supported controller commands, preview exact targets and inspect individual outcomes. Revalidate changed selections before another attempt. | [OperatorActionDialog](../frontend/src/features/customresources/actions/OperatorActionDialog.tsx) · [useOperatorActions](../frontend/src/features/customresources/actions/useOperatorActions.tsx) |
| Scale workload | Change the desired replica count of a supported controller. Review the current value and target before submitting. | [ScaleModal](../frontend/src/components/shared/ScaleModal.tsx) · [workload](../frontend/src/lib/validation/schemas/workload.ts) |

## Tools

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| AI assistant | Select a provider and model, ask about the active cluster and inspect tool calls and results under configured permissions. | [AIPanel](../frontend/src/components/layout/AIPanel.tsx) · [AIChatContext](../frontend/src/context/AIChatContext.tsx) |
| App performance | Inspect resource and runtime counters, watch activity, transport and performance data. | [PerformancePanel](../frontend/src/components/shared/PerformancePanel.tsx) · [StoreViewsSection](../frontend/src/components/shared/StoreViewsSection.tsx) |
| Debug log viewer | Inspect frontend and backend diagnostics by severity and source. Pause, search, copy, export and clear. | [DebugLogViewer](../frontend/src/components/shared/DebugLogViewer.tsx) · [DebugContext](../frontend/src/context/DebugContext.tsx) |

## Desktop companion

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Link a phone | Start the desktop companion service, issue an invitation, inspect linked devices and revoke one or all sessions. | [LinkPhoneDialog](../frontend/src/components/companion/LinkPhoneDialog.tsx) · [PhoneSetup](../frontend/src/components/companion/PhoneSetup.tsx) |
| Desktop phone trust setup | Configure HTTPS and device trust, export supported public trust material and verify fingerprints before pairing. | [PhoneSetup](../frontend/src/components/companion/PhoneSetup.tsx) · [LinkPhoneDialog](../frontend/src/components/companion/LinkPhoneDialog.tsx) |
| Desktop mobile preview | Exercise the phone interface in the desktop preview at different sizes and orientations. | [main](../frontend/src/companionPreview/main.tsx) |

## Settings

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| App preferences | Configure application behavior, startup and restoration settings. | [configSchema](../frontend/src/config/configSchema.ts) |
| AI providers | Manage AI providers, credentials, endpoints, models and tool permissions. | [Settings](../frontend/src/plugins/ai/Settings.tsx) · [AIProviderSettings](../frontend/src/components/shared/config-editor/AIProviderSettings.tsx) |
| Debug settings | Control diagnostics and source markers for troubleshooting. | [configSchema](../frontend/src/config/configSchema.ts) |
| Kubernetes settings | Configure kubeconfig sources, connectivity, resource refresh and polling behavior. | [configSchema](../frontend/src/config/configSchema.ts) · [ConfigEditorUI](../frontend/src/components/shared/config-editor/ConfigEditorUI.tsx) |
| Log preferences | Set line limits, wrapping, timestamps, search behavior, initial position and matching context. | [configSchema](../frontend/src/config/configSchema.ts) |
| Performance settings | Tune refresh intervals, batching and performance-related controls. | [configSchema](../frontend/src/config/configSchema.ts) |
| Appearance | Choose a theme, interface and code fonts, scale and other display preferences. | [configSchema](../frontend/src/config/configSchema.ts) |
| Edit sidebar | Rename, hide, restore and reorder sidebar entries. Arrange sections and custom groups. | [SidebarLayoutEditor](../frontend/src/components/shared/config-editor/fields/SidebarLayoutEditor.tsx) |
| All settings | Search configuration across sections and compare active settings with defaults. | [ConfigEditor](../frontend/src/components/shared/ConfigEditor.tsx) · [configSchema](../frontend/src/config/configSchema.ts) |
| Settings JSON | Inspect and edit the configuration document, review errors and apply or discard changes. | [ConfigEditor](../frontend/src/components/shared/ConfigEditor.tsx) |

## Plugins

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Plugin management | Discover installed and available capabilities, inspect activation state, grants and policy restrictions, and enable or disable plugins. | [PluginSettings](../frontend/src/plugins/PluginSettings.tsx) · [pluginSettingsModel](../frontend/src/plugins/pluginSettingsModel.ts) |
| Add plugin | Install reviewed packages from a direct HTTPS link, a GitHub release or the available examples. | [AddPluginPanel](../frontend/src/plugins/AddPluginPanel.tsx) · [PluginCatalog](../frontend/src/plugins/PluginCatalog.tsx) |
| Review installation | Inspect declared identity, origin, artifact digest, compatibility, executable behavior and requested permissions before installation. | [PluginReviewPanel](../frontend/src/plugins/PluginReviewPanel.tsx) · [pluginSettingsModel](../frontend/src/plugins/pluginSettingsModel.ts) |
| Versions & rollback | Check for available releases, pin versions, inspect replacements, roll back retained versions or recover a missing installation. | [PluginSettings](../frontend/src/plugins/PluginSettings.tsx) · [PluginCatalog](../frontend/src/plugins/PluginCatalog.tsx) |
| Developer sources | Import a local file or Git revision and manage installed files, plugin directories and rescans. | [LocalPluginManager](../frontend/src/plugins/LocalPluginManager.tsx) · [localPluginSources](../frontend/src/plugins/localPluginSources.ts) |
| Plugin text editor | Use an installed text editor with its declared language, formatting, clipboard and storage capabilities. | [TextEditor](../frontend/src/plugins/TextEditor.tsx) |
| WebAssembly tool | Run an enabled text-processing module against submitted input within the host’s resource and permission limits. | [WasmTool](../frontend/src/plugins/WasmTool.tsx) |

## Companion

| Workflow | Available capabilities | Implementation |
| --- | --- | --- |
| Phone pairing & renewal | Pair with an invitation, check desktop trust, renew a linked session and recover from lost access. | [CompanionApp](../frontend/src/companion/CompanionApp.tsx) · [PairPhone](../frontend/src/companion/PairPhone.tsx) |
| Phone resource browser | Browse supported resources using the phone’s own context, namespace, filters and refresh state. | [ResourceListView](../frontend/src/companion/ResourceListView.tsx) |
| Phone pod detail | Inspect pod identity, status, owner, node, restarts and individual container state on a phone. | [PodDetailView](../frontend/src/companion/PodDetailView.tsx) · [CompanionApp](../frontend/src/companion/CompanionApp.tsx) |
| Phone logs | Follow current and previous output for a chosen container. Pause, filter and return to live output. | [LogsView](../frontend/src/companion/LogsView.tsx) · [logController](../frontend/src/companion/logController.ts) |
| Phone action review | Review the exact pod and controller before confirming the permitted eviction or kill action. Recheck uncertain outcomes. | [PodActions](../frontend/src/companion/PodActions.tsx) · [actionController](../frontend/src/companion/actionController.ts) |
| Phone context and namespace switch | Select a cluster and namespace for this phone independently of desktop navigation. | [NavigationPanel](../frontend/src/companion/NavigationPanel.tsx) · [actionController](../frontend/src/companion/actionController.ts) |
| Phone resource picker | Search discoverable resource types, including supported custom APIs, and open a scoped list. | [NavigationPanel](../frontend/src/companion/NavigationPanel.tsx) · [ResourceListView](../frontend/src/companion/ResourceListView.tsx) |
| Phone resource detail | Read supported object metadata, specification, status and linked references from a phone. | [PodDetailView](../frontend/src/companion/PodDetailView.tsx) · [ResourceActions](../frontend/src/companion/ResourceActions.tsx) |
| Phone controller action | Review permitted controller actions and replica changes against selected identities and inspect the results. | [ResourceActions](../frontend/src/companion/ResourceActions.tsx) · [oncallController](../frontend/src/companion/oncallController.ts) |
| Phone session settings | Inspect the linked desktop, expiry and renewal and end the phone session. | [NavigationPanel](../frontend/src/companion/NavigationPanel.tsx) · [sessionController](../frontend/src/companion/sessionController.ts) |
