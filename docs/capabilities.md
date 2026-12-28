# What Kubikles can do

Kubikles connects to existing Kubernetes clusters. Use it to investigate incidents, follow workloads and their dependencies, review changes and run permitted operations. The inventory below covers **117 views and workflows** across the desktop, hosted browser and paired phone. The numbers match the [redesign checklist](../design/redesign-checklist.md). Each row links to the code behind it.

## Start with a question

| Question | Where to start |
| --- | --- |
| Why did a workload stop serving? | Inspect [pods and controllers](#workloads), check events and previous logs, then trace [Services and routes](#network). |
| Is this node under pressure? | Compare [CPU and memory](#metrics), then check [pod placement, requests and node diagnostics](#inspection). |
| Can a change go ahead? | Check [access](#access-control), [budgets and quotas](#config) and [admission rules](#admission-control). Review the targets and watch individual results. |
| What changed between releases? | Compare two objects in [Diagnostics](#diagnostics) or inspect revision values and manifests under [Helm](#helm). |
| How do I reach an internal service? | Choose a [local forward](#forwarding) or use [Embedded Browser](#diagnostics) where permitted. |
| How do I share what I found? | Pin evidence in this session, or [copy a Kubikles link](features/kubikles-links.md) to a supported view, object or tab. Recipients still need access. |
| Can I install a tool from a URL? | Open [Plugins](#plugins), choose **Add plugin**, paste the HTTPS or GitHub release link and review the origin, version and requested access. |
| What can I do from a phone? | Start with [desktop pairing](#desktop-companion), then check [Companion](#companion) for phone browsing, logs and reviewed actions. |

## Shared behavior and limits

- **Scope and navigation** · Switch cluster tabs, choose namespaces and customize the sidebar. Use the filter beside **Jump to…** to narrow just the menu. Check the context and configured kubeconfig identity before making a change. Open an object beside or below the list, resize the inspector or expand it. Return to the list with its search and selection intact. Short windows favor full inspection.
- **Lists and inspection** · [Watch, refresh or poll](features/resource-browsing.md) where supported. Filter, sort, customize columns and save views. When there is room, the first name column stays visible as you scroll sideways. Expand details for status, metadata, related objects, events and manifests. Available fields, filters and actions depend on the resource kind.
- **Evidence** · Pin supported samples and log lines with their time and object identity. Use the marked time across related charts and logs. [Metrics coverage](features/metrics.md), events and retained logs depend on the connected systems. [Polling](features/non-streaming-access.md) is available where streams cannot be used.
- **Changes** · Cluster permissions determine what can be read, modified, deleted or executed. A preview can become stale. An accepted operation may still be in progress. Check per-target outcomes and refresh uncertain results before retrying.
- **Extensions** · [Plugin](plugins.md) contributions depend on host compatibility, policy, enabled state and grants. [Custom issue rules](custom-issue-rules.md) extend scans. [Operator actions](operator-actions.md) depend on the resource and installed controller.

## Where it runs

| Surface | Capabilities and boundaries |
| --- | --- |
| [Desktop](getting-started.md) | Native webview, local kubeconfigs, file dialogs, plugin installation, local listeners, paired phone administration and platform integration. [Linux requirements](linux.md) and [wildcard forwarding](ingress-forwarding.md) vary by platform. |
| [Server mode](server-mode.md) | Browser access through the host’s shared cluster connection. Some plugin and native file operations are restricted. The server has no built-in user authentication. Restrict who can reach it. |
| [Companion](companion-architecture.md) | The paired phone has independent navigation and a restricted HTTPS API. It uses desktop credentials for allowed operations. No general terminal, YAML editing or Secret values. The desktop must be running. |
| [MCP server](../main_mcp.go) | The desktop and headless binaries can expose [tools over standard input and output](../pkg/mcp/server.go) with `--mcp-server`, a selected context, optional extra kubeconfigs and tool and command allowlists. |

## Capability index

- **Investigate** · [Workspace](#workspace) · [Cluster](#cluster) · [Workloads](#workloads) · [Metrics](#metrics) · [Inspection](#inspection) · [Diagnostics](#diagnostics)
- **Operate** · [Config](#config) · [Network](#network) · [Forwarding](#forwarding) · [Storage](#storage) · [Helm](#helm) · [Custom resources](#custom-resources)
- **Review and customize** · [Access control](#access-control) · [Admission control](#admission-control) · [Tools](#tools) · [Settings](#settings) · [Plugins](#plugins)
- **Use a phone** · [Desktop setup](#desktop-companion) · [Phone workflows](#companion)

## Metrics

| Workflow | What you can do | Source |
| --- | --- | --- |
| 1. Metrics overview | Compare CPU and memory usage, requests and commitments with allocatable resources and pod slots. Rank nodes and pods by usage, check coverage and age, and pin a sample for the current investigation. | [MetricsOverview](../frontend/src/features/cluster/metrics/MetricsOverview.tsx) · [Evidence](../frontend/src/components/layout/Evidence.tsx) |
| 2. Metrics settings | Discover and test Prometheus and VictoriaMetrics Services. Select live and historical sources independently per context, verify the tenant and sample 31 days for gaps. The Kubernetes Metrics API provides live readings. | [MetricsList](../frontend/src/features/cluster/metrics/MetricsList.tsx) · [MetricService](../frontend/src/features/cluster/metrics/MetricService.tsx) |

## Cluster

| Workflow | What you can do | Source |
| --- | --- | --- |
| 3. Nodes | See readiness, pressure, scheduling, taints, addresses, CPU, memory and resident pods. Cordon, uncordon, review removal or open topology, diagnostics and a node shell. | [NodeList](../frontend/src/features/cluster/nodes/NodeList.tsx) · [NodeActionsMenu](../frontend/src/features/cluster/nodes/NodeActionsMenu.tsx) |
| 4. Namespaces | Find terminating namespaces, check quotas and request workload and resource counts. See which counts are unavailable and switch just the active workspace to a namespace. | [NamespaceList](../frontend/src/features/cluster/namespaces/NamespaceList.tsx) · [NamespaceHealth](../frontend/src/components/shared/inspection/NamespaceHealth.tsx) |
| 5. Events | Filter by time, reason, type or object. Group repeated events by identity, inspect messages and counts and jump to logs at the last occurrence where available. | [EventList](../frontend/src/features/cluster/events/EventList.tsx) · [EventTrail](../frontend/src/components/shared/inspection/EventTrail.tsx) |
| 6. Priority Classes | Compare exact signed priorities, preemption policies and global defaults. Find pods explicitly assigned to a class. | [PriorityClassList](../frontend/src/features/cluster/priorityclasses/PriorityClassList.tsx) · [PriorityClassDetails](../frontend/src/components/shared/PriorityClassDetails.tsx) |

## Workloads

| Workflow | What you can do | Source |
| --- | --- | --- |
| 7. Pods | Compare readiness, restarts, placement and usage. Inspect containers, stream logs, open shells and files, forward ports, compare pods and review eviction or deletion. | [PodList](../frontend/src/features/workloads/pods/PodList.tsx) · [usePodActions](../frontend/src/features/workloads/pods/usePodActions.tsx) |
| 8. Deployments | Compare desired, updated and available replicas. Review conditions, compare retained templates, trace owned pods, restart or scale. | [DeploymentList](../frontend/src/features/workloads/deployments/DeploymentList.tsx) · [Revisions](../frontend/src/components/shared/inspection/Revisions.tsx) |
| 9. StatefulSets | Trace each ordinal to its revision, pod, projected claims, mounts and binding events. Inspect strategy and templates or scale the set. | [StatefulSetDetails](../frontend/src/components/shared/StatefulSetDetails.tsx) · [PlacementPanels](../frontend/src/components/shared/inspection/PlacementPanels.tsx) |
| 10. DaemonSets | Compare desired, current and ready placements. Separate known scheduling exclusions from unbound, unready or missing pods and open related evidence. | [DaemonSetDetails](../frontend/src/components/shared/DaemonSetDetails.tsx) · [PlacementPanels](../frontend/src/components/shared/inspection/PlacementPanels.tsx) |
| 11. ReplicaSets | Group revisions by owner, find lost controller references and follow selectors, images, replica counts, shortfalls and child pods. Scale eligible sets. | [ReplicaSetList](../frontend/src/features/workloads/replicasets/ReplicaSetList.tsx) · [ReplicaSetDetails](../frontend/src/components/shared/ReplicaSetDetails.tsx) |
| 12. Jobs | Inspect active, successful and failed attempts, retries and elapsed time. Open logs for an attempt and check exit codes. | [JobList](../frontend/src/features/workloads/jobs/JobList.tsx) · [RunPanels](../frontend/src/components/shared/inspection/RunPanels.tsx) |
| 13. CronJobs | Check schedule and time zone, step through projected runs, inspect suspension and concurrency, review owned Jobs and open run controls. | [CronJobDetails](../frontend/src/components/shared/CronJobDetails.tsx) · [CronJobActionsMenu](../frontend/src/features/workloads/cronjobs/CronJobActionsMenu.tsx) |

## Config

| Workflow | What you can do | Source |
| --- | --- | --- |
| 14. ConfigMaps | Filter system entries, search text and binary keys, trace consumers and mount paths, compare live revisions, back up and edit data or YAML. | [ConfigMapList](../frontend/src/features/config/configmaps/ConfigMapList.tsx) · [ConsumerList](../frontend/src/components/shared/inspection/ConsumerList.tsx) |
| 15. Secrets | Filter Helm-owned objects, review types, key counts and consumers. Reveal or replace an authorized value and inspect supported certificate data. | [SecretList](../frontend/src/features/config/secrets/SecretList.tsx) · [SecretEditor](../frontend/src/components/shared/SecretEditor.tsx) |
| 16. HPAs | Inspect a horizontal autoscaler’s target, current and desired replicas, bounds, per-metric targets, observations and reasons a measurement is missing. | [HPAList](../frontend/src/features/config/hpas/HPAList.tsx) · [HPADetails](../frontend/src/components/shared/HPADetails.tsx) |
| 17. PDBs | Check pod disruption budget allowances, generation, desired and current health. Find matching pods, their readiness and eviction state. | [PDBList](../frontend/src/features/config/pdbs/PDBList.tsx) · [PDBDetails](../frontend/src/components/shared/PDBDetails.tsx) |
| 18. Resource Quotas | Compare usage and remaining quota for each resource. Inspect scope restrictions and matching admission events. | [ResourceQuotaList](../frontend/src/features/config/resourcequotas/ResourceQuotaList.tsx) · [ResourceQuotaDetails](../frontend/src/components/shared/ResourceQuotaDetails.tsx) |
| 19. Limit Ranges | Review minimum, maximum, default request, default limit and ratios in compatible units for containers, pods and claims. | [LimitRangeList](../frontend/src/features/config/limitranges/LimitRangeList.tsx) · [LimitRangeDetails](../frontend/src/components/shared/LimitRangeDetails.tsx) |
| 20. Leases | Compare holder, acquisition, renewal, duration and transitions. Freeze a shared clock and distinguish estimated expiry from missing timestamps or clock skew. | [LeaseList](../frontend/src/features/config/leases/LeaseList.tsx) · [LeaseDetails](../frontend/src/components/shared/LeaseDetails.tsx) |

## Network

| Workflow | What you can do | Source |
| --- | --- | --- |
| 21. Services | Inspect addresses, type, traffic policy, ports and targets. Compare selectors with ready backends, open endpoints or start a local forward. | [ServiceList](../frontend/src/features/network/services/ServiceList.tsx) · [Backends](../frontend/src/components/shared/inspection/Backends.tsx) |
| 22. Endpoints | Trace ready and unready addresses to ports, protocols and target references. Follow truncation warnings to EndpointSlices. | [EndpointsList](../frontend/src/features/network/endpoints/EndpointsList.tsx) · [EndpointsDetails](../frontend/src/components/shared/EndpointsDetails.tsx) |
| 23. Endpoint Slices | Follow a Service to each slice, address family and zone. Inspect readiness, serving and termination flags independently. | [EndpointSliceList](../frontend/src/features/network/endpointslices/EndpointSliceList.tsx) · [EndpointSliceDetails](../frontend/src/components/shared/EndpointSliceDetails.tsx) |
| 24. Ingresses | Trace each host and path through its class and backend. Check linked TLS expiry on demand and open forwarding options. | [IngressList](../frontend/src/features/network/ingresses/IngressList.tsx) · [Routes](../frontend/src/components/shared/inspection/Routes.tsx) |
| 25. Ingress Classes | Inspect controllers, parameter references and assigned routes. Detect multiple classes marked as default. | [IngressClassList](../frontend/src/features/network/ingressclasses/IngressClassList.tsx) · [IngressClassDetails](../frontend/src/components/shared/IngressClassDetails.tsx) |
| 26. Network Policies | Inspect selected pods, directions, ports, IP blocks, exceptions and namespace peers. Distinguish rule matching from enforcement by the cluster network. | [NetworkPolicyList](../frontend/src/features/network/networkpolicies/NetworkPolicyList.tsx) · [PolicyPeers](../frontend/src/components/shared/inspection/PolicyPeers.tsx) |

## Forwarding

| Workflow | What you can do | Source |
| --- | --- | --- |
| 27. Port Forwards | Create, edit, save, favorite, start, stop, retry and remove Pod and Service listeners. Manage startup, keepalive and browser options. Local binds are restricted to loopback. | [PortForwardList](../frontend/src/features/portforwards/PortForwardList.tsx) · [usePortForwards](../frontend/src/hooks/usePortForwards.tsx) |
| 28. Ingress Forwards | Manage named controller profiles and suffixes. Check competing listeners, matching routes and platform-specific DNS or hosts changes before activation. Track cleanup. | [IngressForwardList](../frontend/src/features/ingressforwards/IngressForwardList.tsx) · [ForwardImpact](../frontend/src/components/shared/inspection/ForwardImpact.tsx) |
| 78. Ingress forward profile | Choose a controller, Service ports and suffixes. Review matched routes, competing profiles and local routing effects before activation. | [IngressForwardProfileDialog](../frontend/src/features/ingressforwards/IngressForwardProfileDialog.tsx) · [ForwardImpact](../frontend/src/components/shared/inspection/ForwardImpact.tsx) |
| 79. New port forward | Choose a pod or Service, verify target and available local ports, set a label, startup and browser behavior and retry a failed mapping. | [PortForwardDialog](../frontend/src/features/portforwards/PortForwardDialog.tsx) |

## Storage

| Workflow | What you can do | Source |
| --- | --- | --- |
| 29. PVCs | Compare requested size with bound capacity, class and modes. Follow a claim to its volume, events and consumer mounts. Review supported expansion. | [PVCList](../frontend/src/features/storage/pvc/PVCList.tsx) · [StoragePanels](../frontend/src/components/shared/inspection/StoragePanels.tsx) |
| 30. PVs | Group volumes by phase. Check capacity, source, modes, reclaim policy and claim UID before following a reference that may have been replaced. | [PVList](../frontend/src/features/storage/pv/PVList.tsx) · [PVDetails](../frontend/src/components/shared/PVDetails.tsx) |
| 31. Storage Classes | Identify defaults and compare two classes by provisioner, parameters, binding, topology, mount options, expansion and reclaim policy. | [StorageClassList](../frontend/src/features/storage/storageclass/StorageClassList.tsx) · [StoragePanels](../frontend/src/components/shared/inspection/StoragePanels.tsx) |
| 32. CSI Drivers | Inspect attachment and lifecycle support, token requests and filesystem group policy. Compare declared capabilities and dependent classes with actual node registration. | [CSIDriverList](../frontend/src/features/storage/csidrivers/CSIDriverList.tsx) · [DriverPanels](../frontend/src/components/shared/inspection/DriverPanels.tsx) |
| 33. CSI Nodes | Inspect registered drivers, node IDs, topology keys and allocatable volume limits. Distinguish unreported limits from zero. | [CSINodeList](../frontend/src/features/storage/csinodes/CSINodeList.tsx) · [DriverPanels](../frontend/src/components/shared/inspection/DriverPanels.tsx) |

## Helm

| Workflow | What you can do | Source |
| --- | --- | --- |
| 34. Releases | Browse releases by namespace. Compare Helm status with live workload health and see gaps in access. Inspect revisions and review an upgrade, rollback or uninstall where authorized. | [HelmReleaseList](../frontend/src/features/helm/releases/HelmReleaseList.tsx) · [WorkloadHealth](../frontend/src/features/helm/releases/WorkloadHealth.tsx) |
| 35. Chart Sources | Manage chart repositories and OCI registries, source priority and sign-in. Search cached versions, check freshness and retry individual index updates. | [HelmRepoList](../frontend/src/features/helm/repos/HelmRepoList.tsx) |
| 80. Release details | Inspect recorded revision values, rendered resources, notes, history and events. Compare with the previous revision and preview a rollback before confirming it. | [HelmReleaseDetails](../frontend/src/features/helm/releases/HelmReleaseDetails.tsx) · [HelmReleaseHistoryTab](../frontend/src/features/helm/releases/HelmReleaseHistoryTab.tsx) |
| 81. Helm change preview | Compare local rendering and Helm dry-run results. Inspect additions, removals, changed resources, hooks, masked YAML and incomplete checks. | [HelmPreviewDialog](../frontend/src/features/helm/releases/HelmPreviewDialog.tsx) · [ChangeReview](../frontend/src/features/helm/releases/ChangeReview.tsx) |
| 82. Upgrade release | Choose repository and version. Compare retained overrides with defaults, edit separate user and computed drafts, review schema errors and preview the exact request. The SDK checks enabled dependency schemas. Lite relies on Helm at execution. | [HelmUpgradeDialog](../frontend/src/features/helm/releases/HelmUpgradeDialog.tsx) · [useChartSources](../frontend/src/features/helm/releases/useChartSources.ts) |
| 83. Add chart source | Preview a repository index or test OCI access before saving the address, name and priority. | [HelmRepoAddDialog](../frontend/src/features/helm/repos/HelmRepoAddDialog.tsx) |
| 84. Registry sign-in | Sign into a registry using supported credentials, Helm login or Azure CLI where available. Review retention options. | [OCIRegistryLoginDialog](../frontend/src/features/helm/oci/OCIRegistryLoginDialog.tsx) |

## Access Control

| Workflow | What you can do | Source |
| --- | --- | --- |
| 36. Service Accounts | Inspect token automount settings, image pull and Secret references, consuming pods, and visible namespace and cluster grants. | [ServiceAccountDetails](../frontend/src/components/shared/ServiceAccountDetails.tsx) · [AccessPanels](../frontend/src/components/shared/inspection/AccessPanels.tsx) |
| 37. Roles | Explore namespaced rules by resource and verb. Inspect API groups, wildcards, resource name restrictions and bound subjects. | [RoleDetails](../frontend/src/components/shared/RoleDetails.tsx) · [AccessPanels](../frontend/src/components/shared/inspection/AccessPanels.tsx) |
| 38. Cluster Roles | Inspect rules, aggregation sources, selectors and bound identities. Identify wildcard grants and check where the role is applied. | [ClusterRoleDetails](../frontend/src/components/shared/ClusterRoleDetails.tsx) · [AccessPanels](../frontend/src/components/shared/inspection/AccessPanels.tsx) |
| 39. Role Bindings | Resolve a Role or ClusterRole in the binding namespace. Filter subjects by account namespace and open an access check. | [RoleBindingDetails](../frontend/src/components/shared/RoleBindingDetails.tsx) · [AccessPanels](../frontend/src/components/shared/inspection/AccessPanels.tsx) |
| 40. Cluster Role Bindings | Trace a cluster-wide grant to its ClusterRole, users, groups or service accounts. Inspect exact rules and account namespaces. | [ClusterRoleBindingDetails](../frontend/src/components/shared/ClusterRoleBindingDetails.tsx) · [AccessPanels](../frontend/src/components/shared/inspection/AccessPanels.tsx) |

## Admission Control

| Workflow | What you can do | Source |
| --- | --- | --- |
| 41. Validating Webhooks | Review operations, resource matches, selectors, failure policy, timeouts and target configuration. Look up the backing Service and endpoints. | [ValidatingWebhookDetails](../frontend/src/components/shared/ValidatingWebhookDetails.tsx) · [Admission](../frontend/src/components/shared/inspection/Admission.tsx) |
| 42. Mutating Webhooks | Inspect mutation rules, selectors, client targets, failure and reinvocation policies. A matching endpoint alone cannot confirm runtime reachability or execution order. | [MutatingWebhookDetails](../frontend/src/components/shared/MutatingWebhookDetails.tsx) · [Admission](../frontend/src/components/shared/inspection/Admission.tsx) |

## Custom Resources

| Workflow | What you can do | Source |
| --- | --- | --- |
| 43. Resource definitions | Browse definitions by API group, scope and kind. Check served, deprecated and storage flags, inspect conditions and choose the version for the instance list. | [CRDList](../frontend/src/features/customresources/definitions/CRDList.tsx) · [DefinitionBrowser](../frontend/src/components/shared/inspection/DefinitionBrowser.tsx) |
| 51. Custom resource instances | Use the chosen served version for listing, watching, inspecting and editing. See printer columns, generation, conditions, events and YAML. Review supported operator actions. | [CustomResourceList](../frontend/src/features/customresources/instances/CustomResourceList.tsx) · [useOperatorActions](../frontend/src/features/customresources/actions/useOperatorActions.tsx) |

## Diagnostics

| Workflow | What you can do | Source |
| --- | --- | --- |
| 44. Flow Timeline | Correlate workload lifecycle, restarts, termination, events and available log evidence by time. Mark an incident time and see denied or unavailable sources. | [FlowTimeline](../frontend/src/features/diagnostics/FlowTimeline.tsx) |
| 45. Multi-Pod Logs | Merge pod and container logs by timestamp across selected namespaces and labels. Check source status, pause, filter by pod, level, exact field or text and download matching lines. Switch between raw, column and stacked views. Mark a UTC timestamp or pin the exact line. Follow polls every three seconds with a 10,000-line buffer. | [MultiLogViewer](../frontend/src/features/diagnostics/MultiLogViewer.tsx) · [sourceLogs](../frontend/src/components/shared/inspection/sourceLogs.ts) |
| 46. Resource Diff | Compare objects in split, unified or structured views. Swap sides, include server fields and move between changes. Secret differences are masked. | [ResourceDiff](../frontend/src/features/diagnostics/ResourceDiff.tsx) |
| 47. RBAC Checker | Test an identity, including a service account, against a verb, resource, subresource and scope. Distinguish denials from inconclusive reviews. | [RBACChecker](../frontend/src/features/diagnostics/RBACChecker.tsx) |
| 48. Issue Detector | Choose scan scope and rules. Review severity, distinct affected objects, skipped checks and data coverage. Pin findings or open the affected object. | [IssueDetector](../frontend/src/features/diagnostics/IssueDetector.tsx) |
| 49. Scratch Pad | Edit, format, copy and retain notes. Pin a pad beside resources and insert the current scope, marked time or an object link without its contents. | [TextEditor](../frontend/src/plugins/TextEditor.tsx) |
| 50. Embedded Browser | Run Chromium in a temporary pod or follow an existing local forward. Monitor the original cluster, pod and listener, send text when allowed and retry failed cleanup. | [EmbeddedBrowser](../frontend/src/features/cluster/embeddedbrowser/EmbeddedBrowser.tsx) · [app_embeddedbrowser](../internal/app/app_embeddedbrowser.go) |

## Workspace

| Workflow | What you can do | Source |
| --- | --- | --- |
| 52. Contexts & pinned tabs | Search contexts by identity, alias or address. Manage additional kubeconfigs, test connections and preview scope and pins. Restore a workspace by number or open another tab. | [ContextManager](../frontend/src/components/layout/ContextManager.tsx) · [ContextTabStrip](../frontend/src/components/layout/ContextTabStrip.tsx) |
| 53. Edit connection | Compare a draft with masked saved fields. Edit endpoint, namespace, credentials, impersonation and TLS settings. Test before saving and see the first failing stage. | [ContextEditor](../frontend/src/components/layout/ContextEditor.tsx) |
| 54. Disconnected cluster | Read the failure stage, copy diagnostics, switch context or retry. A timestamped, read-only sample keeps up to 60 loaded identities and lifecycle labels per view during an outage. | [ConnectionError](../frontend/src/components/shared/ConnectionError.tsx) |
| 55. Command palette | Open **Jump to…** with ⌘K or Ctrl+K. ⌘⇧P and Ctrl+Shift+P also work. Search pages, tools, plugins and object commands, preview the target and blocked reasons or follow a Kubikles link. | [CommandPalette](../frontend/src/components/shared/CommandPalette.tsx) · [useCommandPaletteItems](../frontend/src/hooks/useCommandPaletteItems.tsx) |
| 56. Saved views | Save namespace, filters, sort, columns and widths. Preview a saved view, check unavailable namespaces, set defaults or compare a copy without replacing the original query. | [SavedViewsDropdown](../frontend/src/components/shared/SavedViewsDropdown.tsx) · [SavedViewComparison](../frontend/src/components/shared/SavedViewComparison.tsx) |
| 57. Choose columns | Preview real columns against a sample row. Show, hide, resize and reorder movable fields by pointer or keyboard and restore defaults, including on an empty list. | [ColumnConfigurator](../frontend/src/components/shared/ColumnConfigurator.tsx) |
| 58. Notifications | Follow restarts, replacements and observed recovery. Filter session history, adjust sounds and return to the original context, object and incident time. | [NotificationInbox](../frontend/src/components/layout/NotificationInbox.tsx) · [usePodNotifications](../frontend/src/hooks/usePodNotifications.tsx) |
| 59. Create resource | Start with one of 22 templates or custom YAML. Keep destination and identity in sync, review the payload and follow server dry-run errors to fields before submission. | [CreateResourceModal](../frontend/src/components/shared/CreateResourceModal.tsx) · [resourceTemplates](../frontend/src/lib/resourceTemplates.ts) |
| 60. Review bulk action | Check scope, permissions, object identities and applicable Helm revisions. Exclude ineligible targets, confirm the count, back up, pace or pause changes and retry individual failures. | [BulkActionModal](../frontend/src/components/shared/BulkActionModal.tsx) · [useBulkActions](../frontend/src/hooks/useBulkActions.tsx) |
| 61. Debug cluster | In debug builds, configure a marked simulation, preview generated resource totals and review apply and reset separately. | [DebugClusterPanel](../frontend/src/components/layout/DebugClusterPanel.tsx) |

## Inspection

| Workflow | What you can do | Source |
| --- | --- | --- |
| 62. Pod details | Inspect scheduling, status, metadata, conditions, ports, mounts, environment references, regular and init containers and prior exits. Compare requests and readings by container. | [PodDetails](../frontend/src/components/shared/PodDetails.tsx) · [PodMetricsTab](../frontend/src/components/shared/PodMetricsTab.tsx) |
| 63. Node topology | Filter nodes and compare placement, requests, commitments and measured usage. Pan, zoom, dim a namespace or retry a failed pod lookup. Focus a pod for its readings. Enter inspects it and Shift+F10 opens actions including eviction review. | [NodeTopology](../frontend/src/features/cluster/topology/NodeTopology.tsx) · [topologyUtils](../frontend/src/features/cluster/topology/topologyUtils.ts) |
| 64. Node details | Inspect condition messages, transitions and heartbeats, system data, addresses and taints. Compare capacity, allocatable resources, usage, requests and commitments. Rank resident pods by CPU or memory. | [NodeDetails](../frontend/src/components/shared/NodeDetails.tsx) · [NodeCapacity](../frontend/src/components/shared/inspection/NodeCapacity.tsx) |
| 65. Node memory diagnostics | Check kubelet headroom, OS and workload memory, pressure episodes and historical contributors alongside CPU usage, events and condition changes where available. | [NodeMemoryDiagnosticsTab](../frontend/src/components/shared/NodeMemoryDiagnosticsTab.tsx) · [NodeMemoryDiagnosticView](../frontend/src/components/shared/NodeMemoryDiagnosticView.tsx) |
| 66. Resource metrics history | Compare CPU and memory on a shared UTC axis. Zoom, inspect events and pin a reading. Check scheduling guides, capacity, pod counts, restarts, traffic and dropped packets where available. Missing samples stay distinct from zero. | [MetricPair](../frontend/src/components/shared/metrics/MetricPair.tsx) · [SupplementalCharts](../frontend/src/components/shared/metrics/SupplementalCharts.tsx) · [useMetricHistory](../frontend/src/hooks/useMetricHistory.ts) |
| 67. Container logs | Select pod, replica or container. Inspect current or previous output, follow, pause, search with context, jump to a marked time, pin lines, copy or download. Read JSON or logfmt in columns or stacked rows, inspect original payloads, filter fields and save layouts by context or workload. | [LogViewer](../frontend/src/components/shared/log-viewer/LogViewer.tsx) · [Evidence](../frontend/src/components/layout/Evidence.tsx) |
| 68. Pod shell | Review the exact context, namespace, UID and container. Connect, switch sessions, disconnect or verify a target again after an interruption. | [PodShellTab](../frontend/src/features/workloads/pods/PodShellTab.tsx) · [Terminal](../frontend/src/components/shared/Terminal.tsx) |
| 69. Node shell | Review privileges and helper image, check node identity and open a host shell where authorized. Follow temporary pod startup, disconnect and retry cleanup by original UID. | [NodeShellTab](../frontend/src/features/cluster/nodes/NodeShellTab.tsx) |
| 70. Pod files | Review pod and container access, jump to mounts and see read-only boundaries. Preview text, upload and download, create folders, review individual overwrites and inspect transfer history. | [PodFileBrowser](../frontend/src/components/shared/PodFileBrowser.tsx) |
| 71. Dependency graph | Explore owners, children, selectors and dependencies on a movable graph. Trace routes through backends, slices, pods and nodes, follow links and inspect lookup gaps. | [DependencyGraph](../frontend/src/components/shared/DependencyGraph.tsx) · [RouteMap](../frontend/src/components/shared/inspection/RouteMap.tsx) |
| 72. YAML editor | Validate a manifest, navigate field errors, compare revisions and jump to the controlling object. Keep drafts across tab changes, reload or resolve conflicts before saving. | [YamlEditor](../frontend/src/components/shared/YamlEditor.tsx) · [manifestMerge](../frontend/src/lib/manifestMerge.ts) |
| 73. ConfigMap editor | Search and edit text or Base64 entries, download data and switch between keys and YAML in one draft. Inspect mounts and compare live changes before saving. | [ConfigMapEditor](../frontend/src/components/shared/ConfigMapEditor.tsx) · [DataEditor](../frontend/src/components/shared/inspection/DataEditor.tsx) |
| 74. Secret editor | Review masked keys, reveal one value for up to 30 seconds, replace it or download authorized data. Leaving the value hides it. Unchanged bytes survive a save. | [SecretEditor](../frontend/src/components/shared/SecretEditor.tsx) · [DataEditor](../frontend/src/components/shared/inspection/DataEditor.tsx) |
| 75. Certificate viewer | Navigate a PEM chain, validity, issuers, subjects, fingerprints, key uses and alternative names. Inspect public PEM and compare linked Ingress hosts against DNS names. | [CertificateModal](../frontend/src/plugins/cert-viewer/CertificateModal.tsx) · [EditorValueActions](../frontend/src/plugins/EditorValueActions.tsx) |
| 76. Operator actions | Discover supported controller commands, preview identities, select targets and track outcomes separately. Review a fresh plan after changed selections or uncertain failures. | [OperatorActionDialog](../frontend/src/features/customresources/actions/OperatorActionDialog.tsx) · [useOperatorActions](../frontend/src/features/customresources/actions/useOperatorActions.tsx) |
| 77. Scale workload | Review replica changes, estimated CPU and memory requests, quota headroom and relevant autoscaler and budget warnings. Recheck identity before submitting. | [ScaleModal](../frontend/src/components/shared/ScaleModal.tsx) · [ScalePreview](../frontend/src/components/shared/inspection/ScalePreview.tsx) |

## Tools

| Workflow | What you can do | Source |
| --- | --- | --- |
| 85. AI assistant | Select provider and model. Review context, individual evidence lines and exclusions before sending. Inspect permitted tool calls, stream replies and cancel work. | [AIPanel](../frontend/src/components/layout/AIPanel.tsx) · [aiReview](../frontend/src/components/layout/aiReview.ts) |
| 87. App performance | Inspect frame spacing, runtime memory and limit, watch activity and interval peaks. Compare samples and inspect resource stores, workers, canceled requests and transport. | [PerformancePanel](../frontend/src/components/shared/PerformancePanel.tsx) · [PerformanceTimeline](../frontend/src/components/shared/inspection/PerformanceTimeline.tsx) |
| 88. Debug log viewer | Capture, filter or pause frontend and backend diagnostics. Select a time range, inspect rows, review masked or explicitly unmasked JSON, copy, export and clear. | [DebugLogViewer](../frontend/src/components/shared/DebugLogViewer.tsx) · [DebugExport](../frontend/src/components/shared/inspection/DebugExport.tsx) |

## Desktop companion

| Workflow | What you can do | Source |
| --- | --- | --- |
| 86. Link a phone | Start the desktop Companion service. Inspect its certificate and access, issue a short-lived invitation, review linked devices and revoke one or all sessions. | [LinkPhoneDialog](../frontend/src/components/companion/LinkPhoneDialog.tsx) · [app_companion](../internal/app/app_companion.go) |
| 111. Desktop phone trust setup | Configure HTTPS, manage the trust root, export public certificates or a supported device profile, follow device steps and compare fingerprints before pairing. | [PhoneSetup](../frontend/src/components/companion/PhoneSetup.tsx) · [trust](../pkg/companion/trust.go) |
| 112. Desktop mobile preview | Preview the phone interface at three sizes, rotate, fit or pan. The viewport is simulated and an active connection can still affect the selected cluster. | [Preview](../frontend/src/companionPreview/main.tsx) |

## Settings

| Workflow | What you can do | Source |
| --- | --- | --- |
| 89. App preferences | Preview startup with the last context, restored tabs or a picker. Configure restoration and compare reset effects. View the full build revision, any modified marker and diagnostic paths. | [AppPreview](../frontend/src/components/shared/config-editor/AppPreview.tsx) · [ConfigEditorUI](../frontend/src/components/shared/config-editor/ConfigEditorUI.tsx) |
| 90. AI providers | A green dot marks a configured provider. Yellow means setup is needed. The checkmark shows the current selection. Manage endpoints, credentials, model, CLI flags and tool permissions. Test a catalog, Vertex location or local CLI before changing the default. | [AIProviderSettings](../frontend/src/components/shared/config-editor/AIProviderSettings.tsx) |
| 91. Debug settings | Configure timed diagnostic capture and source markers independently of container log downloads. Track remaining capture time. | [DebugPreview](../frontend/src/components/shared/config-editor/DebugPreview.tsx) |
| 92. Kubernetes settings | Manage kubeconfig precedence, check the active API and configure polling, connection timing and debug images per context. Review reconnect effects and follow metrics settings. | [KubernetesSettings](../frontend/src/components/shared/config-editor/KubernetesSettings.tsx) |
| 93. Log preferences | Set the line limit, starting position, wrap and timestamps. Preview search, regular expressions and matching context with the viewer’s own search logic. | [LogPreview](../frontend/src/components/shared/config-editor/LogPreview.tsx) |
| 94. Performance settings | Review current watches and configure refresh, batching, connections and pool settings. Check backend support and when a change takes effect. | [PerformancePreview](../frontend/src/components/shared/config-editor/PerformancePreview.tsx) |
| 95. Appearance | Resource lists default to compact rows. Choose standard density, theme, fonts and zoom. Preview CPU and memory as bars with percentages, current values or bars with values below. Hover or focus a reading to inspect its breakdown. | [AppearancePreview](../frontend/src/components/shared/config-editor/AppearancePreview.tsx) |
| 96. Edit sidebar | Rename, hide, restore and reorder entries by drag or keyboard. Arrange sections and custom groups and recover hidden items through search. | [SidebarLayoutEditor](../frontend/src/components/shared/config-editor/fields/SidebarLayoutEditor.tsx) |
| 97. All settings | Find configuration paths and descriptions across sections. Filter overrides, jump to the editor and review an individual or full reset. | [AllSettings](../frontend/src/components/shared/config-editor/AllSettings.tsx) · [SettingsReset](../frontend/src/components/shared/config-editor/SettingsReset.tsx) |
| 98. Settings JSON | Edit one validated draft as flat text or JSON. Follow line errors, compare masked values, jump to controls and apply or discard changes. | [SettingsText](../frontend/src/components/shared/config-editor/SettingsText.tsx) · [settingsDraft](../frontend/src/components/shared/config-editor/settingsDraft.ts) |

## Plugins

| Workflow | What you can do | Source |
| --- | --- | --- |
| 99. Plugin management | Search by workflow, origin or permission. Inspect installed and available features, policy restrictions and pending changes. Grant access, enable a plugin or review what disabling will stop. | [PluginSettings](../frontend/src/plugins/PluginSettings.tsx) · [PluginHost](../frontend/src/plugins/PluginHost.tsx) |
| 100. Add plugin | Paste a direct HTTPS URL or GitHub release link. Choose the exact release asset, or search the offline examples and try a version. | [AddPluginPanel](../frontend/src/plugins/AddPluginPanel.tsx) · [PluginCatalog](../frontend/src/plugins/PluginCatalog.tsx) |
| 101. Review installation | Compare declared identity, publisher evidence, origin, digest, compatibility, executable behavior and requested grants. Reject stale or incompatible replacements before activation. | [PluginReviewPanel](../frontend/src/plugins/PluginReviewPanel.tsx) · [pluginSettingsModel](../frontend/src/plugins/pluginSettingsModel.ts) |
| 102. Versions & rollback | Check for releases, pin versions and compare artifacts, digests and permission changes. Roll back to a verified retained copy or recover a missing installation where possible. | [PluginSettings](../frontend/src/plugins/PluginSettings.tsx) · [local_plugin_releases](../internal/app/local_plugin_releases.go) |
| 103. Developer sources | Under Advanced, import a local file or a Git revision, inspect plugin folders and preview a rescan. Review lost grants and affected tools before applying the checked files. | [LocalPluginManager](../frontend/src/plugins/LocalPluginManager.tsx) · [localPluginSources](../frontend/src/plugins/localPluginSources.ts) |
| 104. Plugin text editor | Edit temporary or saved text in supported languages. Preview formatting changes, jump to lines, use granted clipboard and storage features and diagnose save failures. | [TextEditor](../frontend/src/plugins/TextEditor.tsx) |
| 105. WebAssembly tool | Inspect the installed module, version, digest and byte limits. Run a permitted text transformation, compare input and output and edit for another run. | [WasmTool](../frontend/src/plugins/WasmTool.tsx) |

## Companion

| Workflow | What you can do | Source |
| --- | --- | --- |
| 106. Phone pairing & renewal | Scan or paste a same-origin invitation. Compare endpoint, certificate fingerprint and initial context. Confirm the connection, renew access and recover from an expired or revoked session. | [PairPhone](../frontend/src/companion/PairPhone.tsx) · [SessionIdentity](../frontend/src/companion/SessionIdentity.tsx) |
| 107. Phone resource browser | Browse resources within an independent scope. Review list freshness, filter for problems, search and return to the same visible object after inspection. | [ResourceListView](../frontend/src/companion/ResourceListView.tsx) · [WindowedList](../frontend/src/companion/WindowedList.tsx) |
| 108. Phone pod detail | Expand identity to check UID, follow the owner or node, inspect failing containers and prior exits and return from previous logs to the originating container. | [PodDetailView](../frontend/src/companion/PodDetailView.tsx) |
| 109. Phone logs | Choose a container and current or previous output. Filter, wrap and pause scrolling independently of stream status. Track unread lines and return to live output. | [LogsView](../frontend/src/companion/LogsView.tsx) · [logController](../frontend/src/companion/logController.ts) |
| 110. Phone action review | Review the exact pod, owner, version and impact. Confirm an eviction by hold or exact name. Check uncertain outcomes without repeating the request. Both Evict and Kill use eviction. | [PodActions](../frontend/src/companion/PodActions.tsx) · [actionController](../frontend/src/companion/actionController.ts) |
| 113. Phone context and namespace switch | Compare current and proposed scope before switching. Enter a namespace manually if discovery is restricted and optionally check pod listing, logs and eviction access. | [ScopePicker](../frontend/src/companion/ScopePicker.tsx) |
| 114. Phone resource picker | Search available kinds and API groups, including served custom resources. Distinguish an unread scope from an empty list. | [NavigationPanel](../frontend/src/companion/NavigationPanel.tsx) · [ResourceListView](../frontend/src/companion/ResourceListView.tsx) |
| 115. Phone resource detail | Inspect metadata, specification, status, owners and typed references using the discovered API version. Return to the same field and scroll position. | [DetailFields](../frontend/src/companion/DetailFields.tsx) |
| 116. Phone controller action | Review a single allowed restart, scale, CronJob operation or provider action. Search targets by scope or UID, confirm the preview and check the result by request. | [ResourceActions](../frontend/src/companion/ResourceActions.tsx) · [actions](../pkg/companion/actions.go) |
| 117. Phone session settings | Inspect the desktop connection, device label, certificate, expiry and diagnostics. Renew or end this phone’s session and see whether an offline sign-out completed. | [NavigationPanel](../frontend/src/companion/NavigationPanel.tsx) · [sessionController](../frontend/src/companion/sessionController.ts) |

## Verification

The [desktop scenarios](../frontend/e2e/plugins) and [phone scenarios](../frontend/e2e/companion) exercise the application with controlled data. The [implementation checklist](../design/redesign-checklist.md) records coverage and limitations. The [earlier capability audit](../design/capability-review.md) compares the original app with the design prototype. Its findings describe that prototype, so use the source links above for current behavior.
