# Kubikles AI Reference

Quick-access reference for AI assistants. This document eliminates the need to re-scan the codebase.

> **Required**: This document is the single source of truth for the file index. When adding/removing files in `pkg/k8s/`, `frontend/src/features/`, `frontend/src/hooks/`, `frontend/src/context/`, `internal/`, or root `.go` files, update **this document** in the same session. `.claude/rules/kubikles-context.md` and `.claude/skills/kubikles-ref/SKILL.md` reference this doc rather than duplicating it, so there is only one index to maintain.

> **DO NOT** store line counts, file sizes, file counts, or any metrics that become stale after code changes.

## Identity

**Kubikles** - Lightweight, high-performance desktop Kubernetes client. Go+React via Wails framework. Alternative to Lens.

## Tech Stack

| Layer | Tech |
|-------|------|
| Desktop | Wails 3 |
| Backend | Go 1.26+, client-go |
| Frontend | React 18, TypeScript, Vite, TailwindCSS |
| Editor | Monaco |
| Terminal | xterm.js (WebGL) |
| Graphs | React Flow + dagre |

## Project Structure

```
kubikles/
├── main.go                 # Entry point: flags, MCP server mode, PATH setup; starts desktop or server mode
├── main_headless.go        # Headless build entry (//go:build headless): server mode only
├── generate.go             # go:generate directives: dispatcher (internal/app) and row schemas
├── profiling.go            # pprof server (//go:build profiling)
│
├── internal/
│   ├── app/                # Package app: the App struct that Wails binds (frontend: wailsjs/go/app/App)
│   │   ├── app_ingressprofiles.go # Global wildcard ingress profile API
│   │   ├── ingressprofiles.go     # Persistent wildcard profiles and independent sessions
│   │   ├── ingressprofiles_test.go # Lifecycle and cleanup tests
│   │   ├── portforward_ingress_test.go # Internal tunnel ownership
│   │   ├── app.go                  # App struct & lifecycle
│   │   ├── plugins.go, plugins_test.go # Bundled plugin catalog, permissions, live switches and startup hooks
│   │   ├── desktop.go              # RunDesktop: Wails window, menus, asset and bulk middleware (//go:build !headless)
│   │   ├── desktop_contexts.go     # ContextWindows service, per-window clients, event and bulk routing, redock and cleanup
│   │   ├── desktop_contexts_test.go # Workspace isolation, shared settings and single Companion listener
│   │   ├── desktop_dev.go          # Enables the Vite proxy in development builds
│   │   ├── desktop_clipboard.go    # Desktop-only clipboard service that checks native success flags
│   │   ├── desktop_tools.go        # Native dialog and browser callbacks, absent in server mode
│   │   ├── server.go               # RunServer: HTTP/WebSocket server mode
│   │   ├── app_*.go                # Domain-specific Wails bindings, one file per domain:
│   │   ├── app_companion.go       # Native phone listener lifecycle, trust setup and session controls
│   │   ├── app_watchermgr.go       # ResourceWatcherManager
│   │   ├── app_watchers.go         # Watch loops, event types
│   │   ├── app_perfmetrics.go      # Performance metrics (includes shared-store stats)
│   │   ├── app_store.go            # Shared store wiring: client provider, sinks, PodNodeSource install, reset/resync/close hooks
│   │   ├── app_bulk.go             # Bulk transport: GetBulkInfo (token, setting), ReportBulkProbe, BulkBenchIPC, handler construction
│   │   ├── app_eventdedupe.go      # Opt-in dedupe of resourceVersion-only MODIFIED watch events (setting legacyEventDedupe, SetLegacyEventDedupe)
│   │   ├── app_views.go            # View protocol bindings (OpenView, UpdateView, CloseView, SetViewActive, GetViewWindow, GetViewRefs, GetViewFacet, SetViewSelection, GetResourceObject(s), GetViewsInfo), object lookup (warm shard, else live GET), view route provider, server-mode disconnect hook
│   │   ├── app_overlays.go         # Metrics overlays of views: poller wiring over rows.OverlayHub, preferred-source rules of the legacy hooks, SetMetricsOverlayConfig
│   │   ├── app_pods.go             # Pod operations
│   │   ├── app_delete_checked.go   # Identity-checked destructive bindings (...WithUID): delete/force delete/evict with a uid precondition
│   │   ├── app_deployments.go      # Deployment operations
│   │   ├── app_services.go         # Service operations
│   │   ├── app_helm.go, app_helm_test.go # Helm plugin bindings for SDK and CLI builds
│   │   ├── app_logs.go             # Log streaming
│   │   ├── app_terminal.go         # Terminal sessions
│   │   ├── app_ai.go               # AI assistant plugin and provider bindings
│   │   ├── app_certificates.go, app_certificates_test.go # Certificate Viewer plugin bindings and lifecycle checks
│   │   ├── app_diagnostics.go, app_diagnostics_test.go # Flow Timeline, Multi-Pod Logs, Resource Diff and RBAC Checker plugins
│   │   ├── app_issuedetector.go, app_issuedetector_test.go # Live issue scan sessions, rule access and cancellation
│   │   ├── app_embeddedbrowser.go, app_embeddedbrowser_test.go # Browser session ownership, text transfer and cleanup
│   │   ├── ...                     # (one app_<domain>.go per area; list the folder for all)
│   │   ├── dispatch_gen.go         # Generated method dispatch (go generate)
│   │   ├── runtime_tuning.go       # GC percent + soft memory limit plan (env GOGC/GOMEMLIMIT win)
│   │   ├── runtime_desktop.go      # isHeadlessBuild = false (//go:build !headless)
│   │   ├── runtime_headless.go     # isHeadlessBuild = true (//go:build headless)
│   │   ├── runtime_mem_*.go        # Physical memory probe per OS (darwin, linux, windows, other)
│   │   ├── perfmem.go              # Dashboard memory stats from runtime/metrics (no stop-the-world)
│   │   ├── viewnotifier.go         # ViewNotifier: one batched `view-updates` event per frame, following the EventCoalescer cadence and background mode
│   │   ├── eventcoalescer.go       # Frame-window event batching, ordered async delivery, background cadence
│   │   ├── logcoalescer.go         # Log streaming batching (per-stream buffers, background cadence)
│   │   ├── portforward.go          # Port forward manager types
│   │   ├── ingressforward.go       # Ingress forwarding types
│   │   ├── metricsrequests.go      # Prometheus metrics handling
│   │   ├── listrequests.go         # Cancellable K8s list requests
│   │   ├── theme.go                # Theme manager and built-in palettes
│   │   ├── theme_test.go           # Workspace theme selection and persistence
│   │   └── version.go              # Version info (ldflags: -X kubikles/internal/app.GitCommit)
│   └── e2ehook/            # Desktop test hook ("e2e" build tag): token-guarded loopback /eval and /window, off unless KUBIKLES_E2E_PORT and KUBIKLES_E2E_TOKEN are set
│       ├── hook.go                 # Registers the test-only E2EBridge service
│       ├── snapshot_darwin.go      # Test-window pointer input, WKWebView snapshot and NSWindow control bounds
│       └── hook_off.go             # No-op stand-ins for builds without the "e2e" tag
│
├── pkg/
│   ├── k8s/
│   │   ├── client.go           # Core client struct, config, lifecycle, per-context clientsets
│   │   ├── contexts.go         # Context DTOs + kubeconfig CRUD (get/delete/rename/update)
│   │   ├── identity.go         # Kubikles link identity: server and cluster digests, kube-system uid probes (cached, cancelable), link contexts, FindContextByClusterUID
│   │   ├── watch.go            # WatchResource + WatchCRD
│   │   ├── bulk.go, bulk_test.go # Bulk permission and identity checks, context-bound writes
│   │   ├── apply.go, apply_test.go # YAML creation, server dry-run and rejection field paths
│   │   ├── configmaps.go       # ConfigMaps & Secrets CRUD
│   │   ├── csi.go              # CSI Drivers & CSI Nodes
│   │   ├── customresources.go, crd_version_test.go # Custom resources and version-specific printer columns
│   │   ├── daemonsets.go       # DaemonSet operations
│   │   ├── dependencies.go     # Dependency graph types + GetResourceDependencies/ExpandDependencyNode entry points
│   │   ├── deps_cache.go       # Request-scoped resourceCache + getters
│   │   ├── deps_graph.go       # Graph aggregation + node/edge primitives
│   │   ├── deps_pod.go         # Pod dependency resolution (owner refs, volumes, PVC/PV, container refs)
│   │   ├── deps_controllers.go # Workload resolvers (deployment, statefulset, daemonset, replicaset, job, cronjob)
│   │   ├── deps_resources.go   # Remaining resource resolvers + selector/find helpers
│   │   ├── deployments.go      # Deployment operations
│   │   ├── diff.go, diff_test.go # Line-aligned comparisons and masked Secret changes
│   │   ├── events.go           # Event operations
│   │   ├── fileops.go          # File operations for K8s resources
│   │   ├── flowtimeline.go     # Timestamped events, restarts and optional error logs
│   │   ├── diagnostic_sources_test.go # Partial reads and timestamps in multi-pod logs and flow timelines
│   │   ├── ingresses.go        # Ingress & IngressClass operations
│   │   ├── jobs.go             # Job & CronJob operations
│   │   ├── metrics.go          # Metrics-server node/pod metrics
│   │   ├── metrics_snapshot.go # Single-flight short-TTL cache of cluster-wide Pod/Node/PodMetrics lists
│   │   ├── multilog.go         # Multi-resource log streaming
│   │   ├── namespaces.go       # Namespace operations + resource counts
│   │   ├── networkpolicies.go  # NetworkPolicies, HPAs, PDBs, Quotas, LimitRanges, Endpoints
│   │   ├── debugcluster_test.go    # Simulation sizing against generated workloads, events and supporting objects
│   │   ├── debugcluster_policy.go  # (debugcluster tag) service accounts, quotas, limit ranges, network policies, HPAs, PDBs, claims and leases of each fake debug namespace
│   │   ├── debugcluster_network.go # (debugcluster tag) ingresses, endpoints, endpoint slices, roles and role bindings of each fake debug namespace
│   │   ├── debugcluster_metrics.go # (debugcluster tag) synthetic pod and node metrics when KUBIKLES_DEBUG_METRICS=1
│   │   ├── nodes.go            # Node operations
│   │   ├── pods.go             # Pod listing, CRUD, eviction, owner resolution
│   │   ├── delete_checked.go   # Kind-keyed typed deleters, evict and CR/CRD delete with a UID precondition; ObjectReplacedError
│   │   ├── podlogs.go          # Pod log retrieval + streaming (single/all containers, all pods)
│   │   ├── podlogs_history.go  # Bounded history paging (first page / page before a cutoff) without full download
│   │   ├── listpages.go        # List page observer + out-of-band ListOutcome (resourceVersion anchor)
│   │   ├── prometheus.go       # Prometheus types + detection
│   │   ├── prometheus_query.go # Raw query plumbing + range helpers
│   │   ├── prometheus_history.go # Pod/controller/namespace/node metrics-history builders
│   │   ├── prometheus_batch.go # Bounded-concurrency batch of independent range queries
│   │   ├── resources.go        # ResourceDef table (GVR, list, watch per built-in type); behind WatchResource and the store
│   │   ├── table.go            # Server-side Table list (ListTable), RESTClientOf, ResourcePath; shared by secrets list and the store
│   │   ├── storeread.go        # StoreReader seam, WithStoreRead, StoreList[T], NewClientWithClientset
│   │   ├── store_clients.go    # KubeClient/DynamicClient/MetadataClient accessors for the store, APIPodNodeSource
│   │   ├── rbac.go, rbac_review_test.go # RBAC decisions, review attributes and binding explanations
│   │   ├── rbacresources.go    # Roles, ClusterRoles, Bindings CRUD
│   │   ├── replicasets.go      # ReplicaSet operations
│   │   ├── scheduling.go       # PriorityClasses & Leases
│   │   ├── serviceaccounts.go  # ServiceAccount operations
│   │   ├── services.go         # Service operations + backing pods
│   │   ├── service_forward.go  # Ready-pod selection and numeric/named targetPort resolution
│   │   ├── statefulsets.go     # StatefulSet operations
│   │   ├── storage.go          # PVC, PV, StorageClass operations
│   │   └── webhooks.go         # Validating & Mutating webhook configs
│   ├── terminal/
│   │   ├── manager.go      # Session lifecycle
│   │   ├── outputcoalescer.go # PTY output batching, UTF-8 safe, immediate first write after idle
│   │   ├── session_unix.go # Unix/macOS PTY
│   │   └── session_windows.go # Windows conpty
│   ├── helm/
│   │   ├── client.go       # Helm operations (//go:build helm)
│   │   ├── values_validation_test.go # SDK preflight for active and disabled dependency schemas
│   │   ├── client_stub.go  # CLI client for lite builds (//go:build !helm)
│   │   ├── types.go        # Pure data types (no build tag)
│   │   ├── source.go, source_test.go # Cached chart versions and index and OCI read previews
│   │   ├── oci.go          # OCI registry (//go:build helm)
│   │   └── repo.go         # Repository management (//go:build helm)
│   ├── companion/          # Isolated HTTPS service for paired phones, managed certificates and Kubernetes actions
│   │   └── scope_access.go, scope_access_test.go # Per-scope reviews for pods, logs and eviction
│   ├── bulk/               # Same-origin GET bulk transport under /_kubikles/v1/ (no Wails imports)
│   │   ├── handler.go      # NewHandler, call route (allowlisted reads, NDJSON for slices), Chain for the Wails asset middleware
│   │   ├── allowlist.go    # Read-method allowlist (mirrored by frontend/src/lib/bulk/bulkMethods.ts)
│   │   ├── guards.go       # Marker + token + Host checks, no-store, GET/HEAD only, never 304, no CORS
│   │   ├── stream.go       # ChunkWriter: 64KB chunks, per-chunk write deadline, write error means cancel
│   │   ├── gzip.go         # Flushing gzip writer (server mode only)
│   │   ├── host.go         # Host checker for server mode
│   │   └── probe.go        # probe/ping, stream, bench, bytes routes used by the in-app probe
│   ├── store/              # Shared list+watch shards (no internal/app imports); read by row views, the PodNodeSource seam and the warm readers
│   │   ├── doc.go          # Package overview
│   │   ├── key.go          # Key{Context,Type,Namespace}, CRD type strings
│   │   ├── entry.go        # Immutable Entry, Change types
│   │   ├── source.go       # Mode, Source interface, TableRow, ErrModeUnsupported
│   │   ├── source_list.go  # Shared paged LIST driver and item extraction
│   │   ├── source_typed.go # Typed clientset source over k8s.ResourceDef (works on kubernetes/fake)
│   │   ├── source_dynamic.go # Custom resources as unstructured
│   │   ├── source_meta.go  # Metadata client source and in-process metadata conversion fallback
│   │   ├── source_table.go # Table list and Table watch stream decoder
│   │   ├── shard.go        # Reflector (backoff, premature close, stale RV, forbidden, diffing relist, polling) and entry maps
│   │   ├── subscribe.go    # Bounded subscriber queues with reset-on-overflow
│   │   ├── manager.go      # Leases, linger, cluster-wide-serves-namespaced, Peek, Lookup (one object from a warm full shard), Pin, PinExisting (never creates a shard), Reset, Resync, byte budget, Stats
│   │   ├── podnode.go      # k8s.PodNodeSource backed by warm shards
│   │   ├── reader.go       # Reader: k8s.StoreReader/StoreCounter over warm shards (dependency graphs, issue detector, tools, namespace counts)
│   │   ├── source_prune.go # Full-object custom resource source that keeps only metadata and the JSONPath roots the columns read
│   │   └── clock.go        # Injectable clock
│   ├── watchevents/
│   │   └── watchevents.go  # watcher-status / watcher-error payload types shared by watcher manager and store
│   ├── rows/               # Windowed list engine over store shards (no internal/app imports); migrated type == registered Spec
│   │   ├── spec.go         # Spec, Column, Row, Preset, Derived, Overlay, SchemaVersion
│   │   ├── attention_test.go # Node attention filters
│   │   ├── registry.go     # Register (validation), Lookup, Types
│   │   ├── spec_common.go  # Shared metadata columns and common search fields
│   │   ├── spec_crd.go     # GenericCRDSpec: row spec of any custom resource from its printer columns (JSONPath via client-go, Table cells when present); CRDDescriptor, CRDResolver
│   │   ├── spec_namespaces.go, spec_configmaps.go, spec_secrets.go, spec_events.go, spec_priorityclasses.go, spec_ingressclasses.go, spec_storageclasses.go, spec_webhooks.go (validating and mutating), spec_csidrivers.go, spec_csinodes.go, spec_persistentvolumes.go, spec_clusterroles.go, spec_clusterrolebindings.go, spec_hpas.go, spec_pdbs.go, spec_resourcequotas.go, spec_limitranges.go, spec_leases.go, spec_networkpolicies.go, spec_serviceaccounts.go, spec_roles.go, spec_rolebindings.go, spec_endpoints.go, spec_endpointslices.go, spec_services.go, spec_ingresses.go, spec_replicasets.go, spec_jobs.go, spec_cronjobs.go, spec_daemonsets.go, spec_persistentvolumeclaims.go, spec_deployments.go, spec_statefulsets.go, spec_pods.go, spec_nodes.go, spec_crdefinitions.go (the CustomResourceDefinition list)  # One spec per migrated type; spec_workload_common.go holds the controller owner reference, pod template and workload search-field helpers the workload specs share
│   │   ├── types.go        # ViewSpec, ViewPatch, ViewState, ViewWindow, ViewNotice, Facet and the error values
│   │   ├── values.go       # JS-compatible comparison (UTF-16 order), cell equality, JS key order and JSON.stringify lengths
│   │   ├── sort.go         # sortItems port: primary key, newest-first, name collator tie-breaks
│   │   ├── columnfilter.go # compileColumnFilters port: select, regex and numeric column filters
│   │   ├── core.go         # Per-view engine: scope rows, sorted index, facets, incremental upsert/remove, incremental overlay and derived-column application (applyOverlay, applyPods, refreshRows)
│   │   ├── podindex.go     # Derived-column engine: podIndex (namespace plus label inverted index of pods, effective pod status port), PodRef, match by matchLabels
│   │   ├── podfeed.go      # A workload view's pod feed: leases on the pod shards of its namespaces, subscriptions that keep the index current, onPods fold into the view
│   │   ├── transitions.go  # ViewSpec.NotifyOn "pods": Transition log (restart, deleted, added) merged per pod between notices, carried in ViewNotice.Transitions
│   │   ├── derived_golden_test.go, derived_property_test.go, derived_view_test.go, transitions_test.go  # Derived cells per recorded pod list, incremental-equals-brute-force property test, workload view following pods, pod transitions
│   │   ├── overlay.go      # OverlayHub: latest snapshot per context and source, delta between snapshots, subscriptions with demand callbacks
│   │   ├── overlay_metrics.go  # Pod, node and namespace metrics: record layouts, the percentage transforms of the legacy hooks, overlay cells and filter values
│   │   ├── overlay_poller.go   # OverlayPoller: polls a source only while a view wants it and the window is visible
│   │   ├── overlay_golden_test.go, overlay_view_test.go, overlay_poller_test.go, overlay_bench_test.go  # Overlay golden parity per metrics state, incremental-equals-rebuild property tests, poller gating, large-view tick benchmarks
│   │   ├── view.go         # View: leases and subscriptions, rebuild off-lock, windows with seq deltas, facets, selection, notices
│   │   ├── manager.go      # ViewManager: Open/Update/Close, lease expiry, caps, Reset, client disconnect, namespace planning
│   │   ├── planner.go      # chooseNamespaceScope port (cluster-wide vs per-namespace shards)
│   │   ├── routes.go       # GET /_kubikles/v1/views/{id}/window|refs|rows and /objects/{type} (bulk.RouteProvider)
│   │   ├── tsgen.go        # Renders frontend/src/generated/rowSchemas.ts from the registry
│   │   ├── store_integration_test.go   # Golden fixtures served through a fake clientset, the real store and real views (live-data check for types the debug cluster cannot hold; also scopes namespaced types by namespace)
│   │   ├── testdata/golden/# Parity files written by the legacy frontend code (see frontend/src/test/golden)
│   │   └── query/          # Search language: parser.go (queryParser.ts port), engine.go (filterEngine.ts port), jsregex.go (RE2 first, regexp2 ECMAScript fallback), jsstring.go (JavaScript string semantics: UTF-16 order, whitespace set, pattern rewriting for JS parity)
│   ├── compressedassets/
│   │   └── handler.go      # Wails middleware + gzip-aware file server (hashed assets immutable, index revalidated)
│   ├── ai/                 # AI integration
│   │   ├── provider_check.go, provider_check_test.go # Provider identity and read-only connection tests
│   │   ├── provider.go     # Provider interface, Request, StreamEvent
│   │   ├── registry.go     # Provider registry, static (fallback) model list per provider, GetModels with runtime model lists (parallel, 5 s timeout, 1 h cache per provider, InvalidateModels)
│   │   ├── model_list.go   # ModelLister interface and runtime model sources: Anthropic Models API, OpenAI/DeepSeek GET /models (OpenAI filtered to chat models), Gemini models.list (generateContent only), Bedrock ListInferenceProfiles (Claude profiles), `codex debug models --bundled` (temp CODEX_HOME)
│   │   ├── manager.go      # AI session manager (history, streaming to the UI)
│   │   ├── config.go       # MCP tool prefix and server name
│   │   ├── anthropic_api.go, anthropic_tools.go  # anthropic-api: Messages API with the in-process tool loop; shared Anthropic tool loop (runAnthropicToolLoop) and Anthropic tool type conversions
│   │   ├── openai_api.go   # openai-api: Chat Completions (SSE over net/http, base URL parameter for OpenAI-compatible vendors) with the in-process tool loop (runOpenAIToolLoop); OpenAI pricing
│   │   ├── gemini_api.go   # gemini-api: generateContent streaming (SSE over net/http; base URL and auth function are parameters, so gemini-vertex reuses geminiClient) with the in-process tool loop (runGeminiToolLoop); replays thought signatures; Gemini pricing
│   │   ├── gemini_vertex.go # gemini-vertex: Gemini on Vertex AI; reuses geminiClient and runGeminiToolLoop with the Vertex publisher base URL (regional host, or aiplatform.googleapis.com for region global) and an ADC bearer token; shares ai.vertex.project/region and the credential lookup with anthropic-vertex
│   │   ├── deepseek_api.go # deepseek-api: DeepSeek API (base URL https://api.deepseek.com) on the OpenAI-compatible client and runOpenAIToolLoop; deepseek-reasoner is sent no tools; no pricing (usage only)
│   │   ├── tool_exec.go    # Vendor-neutral tool loop helpers for API providers: allow set, tool defs, tool execution (calls outside the allowlist are rejected), tool_use/tool_result events, result truncation, 25-iteration limit
│   │   ├── anthropic_vertex.go # anthropic-vertex: Claude on Vertex AI (ADC credentials, ai.vertex.project/region via SetVertexConfig); reuses runAnthropicToolLoop
│   │   ├── anthropic_bedrock.go # anthropic-bedrock: Claude on Amazon Bedrock (AWS credential chain, ai.bedrock.* settings, model → inference profile mapping); reuses runAnthropicToolLoop
│   │   ├── apikey.go       # API key storage (OS keyring, 0600 file fallback)
│   │   ├── claude_cli.go   # claude-cli: Claude Code CLI in print mode (stream-json), only the Kubikles MCP server, no built-in tools, no saved sessions
│   │   ├── cli_args.go     # Shared MCP arguments and provider-specific CLI flag previews
│   │   ├── codex_cli.go    # codex-cli: Codex CLI exec with the Kubikles MCP server via per-invocation config overrides in a temporary workspace
│   │   └── gemini_cli.go   # gemini-cli: Gemini CLI headless (stream-json), isolated GEMINI_CLI_HOME, only Kubikles MCP tools
│   ├── issuedetector/       # Cluster issue detection engine
│   │   ├── types.go         # Core types (Finding, ScanResult, ScanProgress, RuleInfo)
│   │   ├── rule.go          # Rule interface and base helper
│   │   ├── resourcecache.go # Parallel resource fetching with typed getters
│   │   ├── engine.go        # ScanEngine orchestration
│   │   ├── yamlloader.go    # YAML rule file parser (6 check types)
│   │   ├── rules_builtin.go # Built-in rule registration
│   │   ├── rules_networking.go    # NET001-NET005
│   │   ├── rules_workloads.go     # WRK001-WRK004
│   │   ├── rules_storage.go       # STR001-STR002
│   │   ├── rules_security.go      # SEC001-SEC002
│   │   ├── rules_config.go        # CFG001-CFG002
│   │   ├── rules_deprecation.go   # DEP001-DEP005
│   │   └── engine_test.go         # Unit tests
│   ├── debug/              # Structured debug logging
│   │   └── logger.go       # Debug logger with categories, emits events
│   ├── mcp/                # MCP server
│   │   └── server.go       # MCP protocol implementation
│   ├── tools/              # Tool registry for AI
│   │   ├── registry.go     # Tool registration
│   │   ├── run_command.go  # Controlled shell command execution with prefix allowlist
│   │   ├── tools.go        # Tool registry (AllToolDefs), dispatch (CallTool), arg helpers
│   │   ├── tools_resources.go   # Resource tools: logs, yaml, list, events, describe
│   │   ├── tools_metrics.go     # Metrics & dependency tools
│   │   ├── tools_crd.go         # CRD & custom-resource tools
│   │   ├── tools_diagnostics.go # Flow timeline, multi-pod logs, diff, RBAC
│   │   └── tools_format.go      # Formatting & string helpers
│   ├── server/             # Server mode
│   │   ├── api.go          # REST API handlers
│   │   ├── client.go       # Per-WebSocket-client bounded send queue + writer goroutine
│   │   ├── gzip.go         # Gzip for large API responses when the client accepts it
│   │   └── server.go       # HTTP server (uses MethodCaller interface), encode-once fan-out
│   ├── events/             # Event system
│   │   └── emitter.go      # Event emitter
│   ├── hosts/              # Platform-specific hosts file
│   ├── ingressproxy/       # Portable suffix DNS, HTTP Host routing and TLS SNI passthrough
│   ├── ingressnet/         # Shared listeners, macOS resolver files, Windows NRPT transactions (nrpt.ps1)
│   ├── certviewer/         # Certificate inspection
│   └── crashlog/           # Crash logging
│
├── cmd/
│   ├── gen-dispatcher/
│   │   └── main.go         # Code generator for method dispatch switch
│   └── gen-rows/
│       └── main.go         # Writes frontend/src/generated/rowSchemas.ts from the pkg/rows registry
│
├── scripts/
│   └── compress-dist.sh    # Post-build gzip compression of frontend dist
│
├── frontend/src/
│   ├── App.tsx             # Root component, providers, view routing
│   ├── main.tsx            # Entry, Monaco config, initial plugin load
│   ├── plugins/            # PluginHost.tsx, runtime.ts, catalog.ts, PluginSettings.tsx, pages.ts
│   │   ├── PluginPageOutlet.tsx # First visit, visibility and retained page state
│   │   ├── diagnostics.tsx # Lazy diagnostic pages and shortcut inputs
│   │   ├── issue-detector.tsx # Page-local scan provider
│   │   ├── manifest.tsx    # Validates data-only manifests and chooses host renderers
│   │   ├── TextEditor.tsx  # Scratch Pad renderer with scoped draft and clipboard access
│   │   ├── scratchpad/     # Text editor manifest
│   │   ├── cert-viewer/    # Editor action manifest and certificate display
│   │   ├── helm/           # Lazy Helm pages and stable menu metadata
│   │   ├── ai/             # AI provider, panel, actions and configuration
│   │   └── companion.ts    # Phone pairing control
│   ├── fonts/              # Bundled font CSS: core.css (Inter, JetBrains Mono, eager), dm-sans.css (lazy)
│   ├── context/
│   │   ├── K8sContext.tsx      # K8s state (contexts, namespaces, CRDs)
│   │   ├── UIContext.tsx       # UI state (tabs, modals, panels)
│   │   ├── ContextTabsContext.tsx # Docked and detached context tabs, view restoration, native window lifecycle
│   │   ├── ConfigContext.tsx   # User settings, port forwards
│   │   ├── ThemeContext.tsx    # Active theme
│   │   ├── MenuContext.tsx     # Context menus
│   │   ├── DebugContext.tsx    # Debug logging
│   │   ├── NotificationContext.tsx # Toast notifications
│   │   ├── MainListContext.ts  # The view and context of the main pane list; only that list takes Kubikles link requests
│   │   ├── TabIdContext.ts     # The id of the bottom tab a component renders in (tab link state)
│   │   └── AIChatContext.tsx   # AI chat integration
│   ├── features/
│   │   ├── ingressforwards/ # Cross-cluster manager and controller editor, suffix validation and coverage in forwarding.ts
│   │   ├── workloads/      # pods/, deployments/, statefulsets/, daemonsets/,
│   │   │                   # replicasets/, jobs/, cronjobs/; workloadSemantics.ts (controller
│   │   │                   # owner reference and pod template reads shared by the migrated lists),
│   │   │                   # ControlledBy.tsx (the Controlled By link of the replica set and job lists)
│   │   ├── cluster/        # nodes/, namespaces/, events/, metrics/, webhooks/,
│   │   │                   # priorityclasses/, topology/
│   │   │   └── topology/
│   │   │       ├── NodeTopology.tsx          # Main topology canvas with React Flow
│   │   │       ├── TopologyNodeComponent.tsx # Custom React Flow node for K8s nodes
│   │   │       ├── topology.css             # Card, toolbar and canvas themes
│   │   │       └── topologyUtils.ts         # Layout and pod grouping utilities
│   │   ├── config/         # configmaps/, secrets/, hpas/, pdbs/, resourcequotas/,
│   │   │                   # leases/, limitranges/
│   │   ├── storage/        # pv/, pvc/, storageclass/, csidrivers/, csinodes/
│   │   ├── network/        # services/, ingresses/, networkpolicies/, endpoints/,
│   │   │                   # endpointslices/, ingressclasses/
│   │   ├── access-control/ # roles/, clusterroles/, rolebindings/,
│   │   │                   # clusterrolebindings/, serviceaccounts/
│   │   ├── customresources/ # CRDs and custom instances
│   │   ├── helm/           # Helm releases, repos, OCI
│   │   │   ├── repos/      # HelmRepoList, HelmRepoAddDialog, sources.css and registry sign-in via oci/
│   │   │   └── releases/   # WorkloadHealth, ChangeReview, ValueComparison, useChartSources, manifestReview and its tests, helm.css
│   │   ├── diagnostics/    # Resource comparison, diagnostics, issue detection
│   │   │   ├── diagnostics.css # Shared diagnostic controls, timeline lanes and source labels
│   │   └── portforwards/   # PortForwardList, PortForwardDialog, forwarding.css for shared Pod and Service forwards
│   ├── components/
│   │   ├── layout/         # Sidebar.tsx, BottomPanel.tsx, AIPanel.tsx,
│   │   │                   # ContextTabStrip.tsx (context tabs, move to new window and redock),
│   │   │                   # MessageBubble.tsx (one bubble per turn),
│   │   │                   # ToolCallCard.tsx (inline collapsible tool call), AIMarkdown.tsx
│   │   │                   # AIModelPicker.tsx + aiChatModel.ts (per-chat provider/model picker above the chat input)
│   │   └── shared/         # ResourceList.tsx, YamlEditor.tsx, LogViewer.tsx,
│   │       │               # Terminal.tsx, DependencyGraph.tsx, ConfigEditor/
│   │       ├── resourceListPipeline.ts # Pure sort/filter/unique-value logic for ResourceList
│   │       ├── ResourceListHeader.tsx  # Memoised sortable/reorderable header
│   │       ├── ResourceListRows.tsx    # Memoised row and cell rendering
│   │       ├── LiveAge.tsx             # Age cell that re-renders itself when its text is due to change (per second while seconds show)
│   │       ├── LiveText.tsx            # Cell text that follows the wall clock between updates (running job duration, cron job next run)
│   │       ├── MenuBound.tsx           # Row actions menu bound to the open-menu store
│   │       └── log-viewer/
│   │           ├── logBuffer.ts        # Bounded append-optimised log store, frame-throttled snapshots
│   │           ├── followPin.ts        # Whether a followed log view stays pinned to its end (released and restored by user scrolling)
│   │           ├── streamLedger.ts     # Ids of the streams this page opened, kept across a reload so the next page stops leftovers (desktop)
│   │           ├── listReady.ts        # Cover state while a remounted log list measures its first rows
│   │           └── TabActiveContext.ts # Whether the hosting bottom-panel tab is shown
│   ├── components/companion/ # Desktop Link phone dialog and controller
│   ├── companion/          # Standalone mobile browser UI and its session-scoped API client
│   │   └── useActionFocus.ts # Focus for action previews, cancellations and results
│   ├── companionPreview/   # Desktop browser preview of the mobile UI
│   ├── features/cluster/nodes/NodeMetricCells.tsx    # Node metric bars and their store-backed (legacy) and view-row cells
│   ├── features/cluster/nodes/NodeCells.tsx, bulkCordon.ts, useSelectedNodeCordonState.ts, semantics.ts, viewColumns.tsx    # Conditions and taints cells; sort/filter semantics (createNodeSemantics, metrics read through a lookup); windowed columns
│   ├── features/cluster/namespaces/NamespaceMetricCells.tsx    # Namespace metric bars and their store-backed and view-row cells
│   ├── features/workloads/pods/PodMetricCells.tsx    # Pod metric bars and their store-backed (legacy) and view-row cells
│   ├── features/workloads/pods/PodCells.tsx, evictable.ts, semantics.ts, viewColumns.tsx    # Container squares, status, controller link; sort/filter semantics (createPodSemantics, metrics read through a lookup); windowed columns
│   ├── features/workloads/podDerivation.ts, PodSquares.tsx    # Legacy pod-to-workload matching (deploymentPodMaps, podRefsText) shared with the golden generator; the Pods cell squares of a windowed workload row
│   ├── features/workloads/deployments/semantics.ts, viewColumns.tsx, features/workloads/statefulsets/semantics.ts, viewColumns.tsx    # createDeploymentSemantics / createStatefulSetSemantics (the Pods column reads a pod lookup); windowed columns
│   ├── hooks/useViewOverlay.ts      # useMetricsOverlayConfig (sends source and poll interval to the backend), useOverlayAvailability (metricsAvailable of a view as a store)
│   ├── hooks/              # useResource.tsx, useResourceWatcher.tsx, useStableCallbacks.ts,
│   │                       # usePortForwards.tsx, useIssueDetector.tsx, etc.
│   ├── constants/
│   │   ├── menuStructure.ts      # Sidebar menu items, default sections, reconciliation
│   │   ├── logs.ts               # ALL_PODS: pod name of a logs tab that shows every pod of a workload
│   │   └── sidebarLayoutUtils.ts # Pure sidebar layout manipulation functions
│   ├── types/
│   │   └── k8s.ts          # TypeScript K8s resource type definitions
│   ├── generated/rowSchemas.ts # Generated by cmd/gen-rows: per migrated type the columns, filter types, predefined values, search fields and cell types
│   ├── test/golden/        # generateGolden.test.ts runs the legacy list code over fixtures.ts and writes/asserts pkg/rows/testdata/golden/*.json (GOLDEN=1 rewrites); goldenIo.js reads and writes the golden files from the test; rowSchemas.test.ts checks the generated schema against the legacy modules
│   ├── lib/bulk/           # Bulk transport client: transport.ts (fetch + NDJSON + per-call fallback),
│   │                       # probe.ts (capability probe, decision table, window.__kubiklesProbe),
│   │                       # bulkMethods.ts (allowlist mirror), types.ts (shared caps and info types), probeWorker.js (probe worker source)
│   ├── lib/views/          # View client for windowed lists: protocol.ts (wire types), viewClient.ts (pure, injected transport and notices),
│   │                       # transport.ts (bulk GET with binding fallback, shared notice feed), rowItem.ts, schema.ts (accessors over generated/rowSchemas.ts),
│   │                       # viewColumns.ts (defineViewColumns, column-filter wire conversion), viewRegistry.ts (every list type: on the view path or the reason it is not; viewRegistry.test.ts fails for a list that is neither), availability.ts (setting + backend + degraded kinds), testSupport.ts,
│   │                       # workerProtocol.ts (worker messages, packed refs), viewWorkerCore.ts (pure WorkerCore: view client + fetch transport inside the worker),
│   │                       # viewWorker.ts (worker entry), viewWorkerLoader.ts (inline Blob worker via ?worker&inline), viewHost.ts (main-thread end: rpc, notice forwarding, watchdog),
│   │                       # viewClientProxy.ts (ViewHandle over the worker, row mirror, per-frame apply), confirmedRefs.ts (click-time selection check for list-specific bulk actions), viewParking.ts (keeps the view of a list just left open briefly so a return reuses it), viewClientFactory.ts (level choice, watchdog degradation, fetchBulkInWorker),
│   │                       # workerTestSupport.ts (in-memory fake worker)
│   ├── features/customresources/definitions/semantics.ts, viewColumns.tsx  # CRD list sort/filter semantics and version-badge order shared with the golden generator; windowed columns
│   ├── features/workloads/cronjobs/semantics.ts, viewColumns.tsx  # Cron job list semantics (next run via cron-parser) shared with the golden generator; windowed columns
│   ├── features/customresources/instances/  # CustomResourceList (legacy and windowed branches), viewColumns.tsx (columns from the dynamic schema), renderColumnValue.tsx
│   ├── components/shared/TransportSection.tsx  # Transport tab of the PerformancePanel (bulk caps, probe, view worker level)
│   ├── lib/links/         # Kubikles links: codec.ts (format, sanitize, parse, describe), base62.ts, crc32.ts, deflate.ts (own raw deflate/inflate),
│   │                       # kinds.ts (kind, view, store type, CR view ids, actions), match.ts (context ranking by digests and uid), capture.ts (data-link DOM markers to a scope),
│   │                       # copy.ts (captured target to link), follow.ts (link to context, view, row and tab, through ports), listFocus.ts (row focus requests to the main list),
│   │                       # openers.ts (opener registry by view, tab link state, link intents), tabLink.ts (tab link targets), clipboard.ts, shortcut.ts, bus.ts (menu, palette and button requests)
│   ├── lib/shimmer.ts     # Shimmer overlay for the element a link was copied from or arrives at
│   ├── components/links/  # LinkController.tsx (shortcut, copy, follow, toasts), OpenLinkButton.tsx (wand next to Context), LinkConfirm.tsx (Connect step of link-opened shell and files tabs), LinkBoundary.tsx
│   ├── components/shared/StoreViewsSection.tsx  # Store tab of the PerformancePanel (shards, views, rates); storeViewsStats.ts holds the pure helpers
│   ├── hooks/useResourceView.tsx   # Opens/closes a view per context+type, patches scope changes, visibility, polling, load state
│   ├── hooks/useRemoteOrLegacy.tsx # Seam used by hooks/resources/index.ts: Go view when available, legacy hook otherwise
│   ├── hooks/useViewObject.ts      # useWithFullObject: fetch the full object at click time for actions that need spec; useAllViewObjects: every object of a view (node topology)
│   ├── features/*/viewColumns.tsx  # Presentation-only columns of the windowed pilot lists (pods, nodes, namespaces, cronjobs, crds, configmaps, secrets, events, priorityclasses, ingressclasses, storageclasses, validating and mutating webhook configurations, csidrivers, csinodes, persistentvolumes, clusterroles, clusterrolebindings, hpas, pdbs, resourcequotas, limitranges, leases, networkpolicies, serviceaccounts, roles, rolebindings, endpoints, endpointslices, services, ingresses); viewColumnTestSupport.ts holds the shared render helpers and the cell-read recorder of the view-column tests
│   └── utils/
│       ├── resourceRegistry.ts  # Central resource type definitions
│       ├── contextTabs.ts       # Context tab type, context colour palette (derived from the context name), close-neighbour rule
│       ├── backendVisibility.ts # Reports window visibility to the backend (desktop only)
│       ├── windowVisibility.ts  # Shared visibility source (useSyncExternalStore compatible)
│       ├── valueStore.ts        # External value store with selector subscriptions (cells read, columns stay stable)
│       ├── metricsTransform.ts  # Pure pod, node and namespace metrics transforms (legacy hooks, golden generator) and the record encoding of view cells
│       ├── platform.ts          # macOS keyboard shortcuts and Windows-specific desktop guidance
│       ├── checkedDelete.ts     # resource type to Kind table and deleteChecked: uid-carrying deletes use DeleteObjectWithUID, replaced-object error detection
│       ├── frame.ts             # Animation frame raced against a timer, for work that must not stall in an inactive window
│       ├── columnSemantics.ts   # Shape of the pure per-column sort/filter semantics modules (features/<area>/<type>/semantics.ts)
│       ├── themeColors.ts       # Theme RGB channels and readable primary button colors
│       ├── fontLoader.ts        # Lazy loading of optional UI fonts
│       ├── terminalResize.ts    # Leading + trailing throttled terminal fit
│       ├── k8s-helpers.ts       # Status helpers
│       ├── Logger.ts            # Logging utility
│       ├── aiChatBlocks.ts      # Pure reducer for AI turn blocks (text + tool cards)
│       ├── aiChatBlocks.test.ts # Unit tests for the block reducer
│       └── formatting.ts        # Date/time formatting
│
├── docs/
│   ├── ai/README.md        # THIS FILE
│   ├── architecture.md     # High-level architecture
│   ├── getting-started.md  # Setup guide
│   ├── PERFORMANCE-PLAN.md # Optimization strategies
│   └── APPLE-SILICON-OPTIMIZATIONS.md
│
└── Makefile                # dev, build, build-all, test, profile, build-pgo
```

## Key Systems

### 1. Event Coalescing (`internal/app/eventcoalescer.go`)
Batches K8s watch events within frame windows (16ms by default, backing off adaptively under load). Deduplicates rapid updates (latest wins per resource). DELETE emits immediately. Flushed batches go through an ordered asynchronous delivery queue, so a slow bridge never blocks watch loops; when the queue is full, events keep coalescing in the pending map instead of piling up. While the window is hidden (`SetWindowVisible`, reported by `frontend/src/utils/backendVisibility.ts`) both the event and log coalescers flush at a slow cadence and flush everything on return. In server mode the frontend does not report visibility, since one hidden tab must not slow updates for other viewers. Terminal output has its own coalescer (`pkg/terminal/outputcoalescer.go`).

### 2. Wails Communication
`make generate` produces the HTTP dispatcher and Wails 3 TypeScript bindings in `frontend/bindings/`. Import application methods through the `wailsjs/go/app/App` alias. The adapter routes calls to the desktop service, bulk handler or HTTP API. Keep the named exports in sync when changing the Go service.

`frontend/src/entry.ts` initializes `window.kubikles` only in the native WebView before loading React. Use `wailsjs/runtime/runtime` for window controls, events and clipboard access. Native clipboard calls use a separate desktop service so the UI learns about failures reported by the OS. The browser uses its own clipboard API.

`ContextWindows.Current` resolves the webview before the first application call. Detached windows use `ContextWindows.Call` and the generated dispatcher with a dedicated `App` selected by Wails caller identity. Each has a separate Kubernetes client, store, watches, bulk token and event destination. Start process services such as Companion only in the main window. Run `node frontend/e2e/desktop/context-windows.mjs --offscreen` on macOS to exercise two live contexts and redocking with local fixtures.

```go
// Go (internal/app/app_pods.go)
func (a *App) ListPods(namespace string) ([]v1.Pod, error)
```
```js
// JS
import { ListPods } from 'wailsjs/go/app/App';
const pods = await ListPods('default');
```

Use the shared event adapter for native and browser events. Unsubscribe the individual listener on cleanup.

```go
// Go emits
a.emitEvent("pod-event", event)
```
```js
// JS listens
import { EventsOn } from 'wailsjs/runtime/runtime';
const unsubscribe = EventsOn('pod-event', callback);
```

### 3. Resource Watcher Pattern
Watchers use reference counting. Start on first subscriber, cleanup 5s after last unsubscribe.

**List/watch handoff**: list calls take a request ID; IDs prefixed `page-list-` stream each page as a `list-page` event and the final array may then be empty. `GetListOutcome(requestId)` returns the list's resourceVersion, whether it was streamed and the loaded count. The frontend then calls `SubscribeResourceWatcherFrom` / `SubscribeCRDWatcherFrom` with that resourceVersion so the watch starts exactly after the list (no replay of existing objects as ADDED). When no outcome is available it falls back to the unanchored `Subscribe*` calls. List results have `metadata.managedFields` stripped.

**Wire format**: the typed clientset talks Kubernetes protobuf by default; set `KUBIKLES_DISABLE_PROTOBUF=1` for proxies or gateways that only pass JSON. Watch events are encoded directly to JSON rather than via an intermediate map.

### 4. Port Forwarding
Persistent configs stored in user settings. Modes: favorites, all, none. Supports pod and service forwards. HTTPS for browser.

### 5. Terminal Sessions
Platform-specific: PTY on Unix, conpty on Windows. WebSocket-based with resize support. Session IDs for lifecycle management. Output is coalesced (first bytes after idle go out immediately, bursts are batched, multi-byte runes are never split); the frontend throttles resize fits.

### 6. HTTP Protocol Management
Supports HTTP/1.1 vs HTTP/2 selection. Avoids HTTP/2 flow control bottlenecks. Connection warmup/cooldown for performance.

### 7. AI Integration (`pkg/ai/`)
Integrates AI assistants for K8s operations through providers registered in `newAIManager` (`internal/app/app_ai.go`): `anthropic-api` (API key), `openai-api` (OpenAI API key, Chat Completions via `runOpenAIToolLoop`, shares the vendor-neutral tool helpers in `tool_exec.go` with the Anthropic loop), `gemini-api` (Gemini API key, `streamGenerateContent` via `runGeminiToolLoop`, same shared helpers), `gemini-vertex` (Gemini on Google Vertex AI: the same client and `runGeminiToolLoop` with the Vertex AI base URL and an Application Default Credentials bearer token), `deepseek-api` (DeepSeek API key, the same OpenAI-compatible client and `runOpenAIToolLoop` with base URL `https://api.deepseek.com`; models in `deepSeekNoToolModels` such as `deepseek-reasoner` get no tools; token usage counts DeepSeek's `prompt_cache_hit_tokens` as cache reads), `anthropic-vertex` (Claude on Google Vertex AI with Application Default Credentials; the frontend pushes settings `ai.vertex.project` and `ai.vertex.region`, shared by both Vertex providers, through `SetVertexConfig`) and `anthropic-bedrock` share the in-process tool loop (`runAnthropicToolLoop`) and differ only in client setup and model ID mapping; the CLI providers (`claude-cli`, `codex-cli`, `gemini-cli`) run the vendor CLI once per turn, pass the conversation history in the prompt, and register the Kubikles MCP server (`kubikles --mcp-server`, which enforces the tool and command allowlists) through temporary config. `anthropic-bedrock` reads `ai.bedrock.region` and `ai.bedrock.profile` (pushed from `AIChatContext` through `SetAIBedrockConfig` before each provider check), takes credentials from the standard AWS credential chain (or `AWS_BEARER_TOKEN_BEDROCK`) and stores none. The Gemini CLI provider runs `gemini --output-format stream-json` with `GEMINI_CLI_HOME` set to a temp dir holding copies of the top-level `~/.gemini` files (login) and a settings file whose `tools.core` allowlist names only the allowed Kubikles MCP tools, so built-in shell, file and web tools are never registered; it needs Gemini CLI 0.25.0 or later. MCP server provides tools for AI interactions. Supports headless and server modes for programmatic access. API keys are stored per vendor (`anthropic`, `openai`, `gemini`, `deepseek`) in `apikey.go`: environment variable (`<VENDOR>_API_KEY`), then OS keyring service `kubikles` (entry `<vendor>-api-key`), then a 0600 file `<UserConfigDir>/kubikles/<vendor>_key`; bindings `SetAPIKey`, `GetAPIKeyStatus` (`env`, `configured`, `not_set`) and `ClearAPIKey` take the vendor ID, and Settings > AI shows the key field of the selected provider only. Settings > AI (`components/shared/config-editor/AIProviderSettings.tsx`, helpers in `aiProviderUtils.ts`) shows the `ai.model` default first, then a Provider dropdown grouped by vendor (from `GetAIProviders`, which returns each provider's `vendor` and `accessMode` from `aiProviderKind` in `app_ai.go`) and a panel with the selected provider's fields only: schema fields and groups tagged `providers` / `_meta.providers` in `configSchema.ts` are rendered by the panel, not by `ConfigSection`. The panel stores the provider default model in `ai.providerModels` (registry key → model name; first suggested model when unset) and its "Use as default for new chats" button sets `ai.model`. `openConfigEditor({ section, provider })` (`ConfigContext.tsx`, exposed as `configEditorTarget`) opens Settings at a section with a provider selected. Each chat has its own model (`AIChatContext.tsx`: `chatModel`, stored as `model` on each `ConversationHistoryItem`; a new chat or a history item without `model` uses `ai.model`), sent with every `SendAIMessage`; `AIPanel.tsx` shows it in `AIModelPicker.tsx` above the input (configured providers with their `GetAIModels` models, plus a "Not configured" list whose entries deep-link to Settings). The provider lists reload when Settings closes. `Registry` keeps registration order, so `GetFirstAvailable` falls back to the first available provider in the order `newAIManager` registers them.

**Model lists.** `Register` takes a static model list per provider; it is the fallback. Providers that implement `ModelLister` (`model_list.go`) also list models at runtime. `Registry.GetModels(ctx)` (used by `App.GetAIModels`) calls `ListModels` for each available provider in parallel with a 5-second timeout, caches a non-empty result per provider for 1 hour, and returns the static list on error, timeout or an empty result (not cached; logged without credentials). Unavailable providers get their static list without a backend call. `App.SetAPIKey`/`ClearAPIKey` (per vendor), `SetVertexConfig` and `SetAIBedrockConfig` (when the values change) call `Registry.InvalidateModels` for the affected providers. `GetAIModels` keeps each provider's list order. Model source per provider:

| Provider | Model source |
|---|---|
| `anthropic-api` | Runtime: Anthropic Models API (`GET /v1/models`), labels from `display_name`; aliases `sonnet`/`opus`/`haiku` first |
| `anthropic-bedrock` | Runtime: Bedrock `ListInferenceProfiles` for the configured region and profile, active `anthropic.claude` profiles; aliases first. Needs AWS credentials (a Bedrock API key alone cannot sign the control-plane call, so the static list is used) |
| `openai-api` | Runtime: OpenAI `GET /v1/models`, chat models only (`isOpenAIChatModel` drops embedding, audio, TTS, transcription, image, moderation, realtime, search and similar models), newest first, label = ID |
| `gemini-api` | Runtime: Gemini `models.list`, models whose `supportedGenerationMethods` contain `generateContent`, labels from `displayName` |
| `deepseek-api` | Runtime: DeepSeek `GET /models`, all models, label = ID |
| `codex-cli` | Runtime: `codex debug models --bundled` (the installed CLI's model catalog, `visibility: list` entries by priority) with `CODEX_HOME` set to an empty temp dir, so `~/.codex` is not read or written |
| `anthropic-vertex`, `gemini-vertex` | Static. The Vertex AI publisher model list (`v1beta1 publishers/*/models`) is the Model Garden catalog: it is not scoped to the configured project and location and does not show which models the project can call |
| `claude-cli`, `gemini-cli` | Static aliases. Neither CLI has a non-interactive, machine-readable model list |

### 8. Issue Detector (`pkg/issuedetector/`)
Rule-based cluster scanning engine. Built-in Go rules cover networking (NET), workloads (WRK), storage (STR), security (SEC), config (CFG), and deprecation (DEP) categories. YAML-based custom rules support 6 check types. Engine uses parallel resource caching, emits progress events during scans, and returns findings with severity/category/remediation.

### 9. Log Viewer Store (`frontend/src/components/shared/log-viewer/`)
Streamed lines are appended in place to a bounded `logBuffer` (O(batch) per append, oldest lines dropped past the cap) and published to React as immutable snapshots at most once per frame. Line ids are stable (`firstId + position`) so search and rendering survive trimming. Search is incremental over appended lines. Entering or leaving the filtered search list remounts the scroller, which stays hidden until it has measured rows; `listReady.ts` covers the pane with a loading state for that window. A hidden bottom-panel tab (`TabActiveContext`) skips rendering while streaming continues. History paging uses `pkg/k8s/podlogs_history.go` (first page, or page before a cutoff) instead of downloading the whole log. While following, `followPin` decides whether the view stays at the end: only user scrolling releases it, because the list's own at-bottom signal turns false during bursts.

### 9b. Bulk Transport (`pkg/bulk/`, `frontend/src/lib/bulk/`)
Heavy read bindings (`List*`, `Get*Yaml`, history pages, pod/node metrics; see `pkg/bulk/allowlist.go`) can travel as same-origin `GET /_kubikles/v1/call/{Method}?args=<json array>` instead of the Wails bridge or `/api/call`. Slice results arrive as NDJSON, everything else as `{"data":...}` / `{"error":...}`. Desktop mounts the handler in front of the asset middleware (`bulk.Chain` in `internal/app/desktop.go`, no gzip, no 304); server mode mounts it on the mux with gzip, a Host check (`KUBIKLES_ALLOWED_HOSTS`) and per-chunk write deadlines. Every request needs `X-Kubikles: 1` and `X-Kubikles-Token` (per-workspace token from `GetBulkInfo`). The adapter (`lib/wailsjs-adapter/go/app/App.ts`) routes allowlisted methods through `tryBulkCall` only when the in-app probe passed (server mode is optimistic) and falls back to the binding per call on any transport failure; three consecutive failures pause routing. Setting `performance.bulkTransport` (auto|off) and env `KUBIKLES_DISABLE_BULK=1` switch it off. The PerformancePanel Transport tab shows caps, counters and a Run probe button.

### 9c. Windowed Views (`pkg/rows/`, `internal/app/app_views.go`, `internal/app/viewnotifier.go`)
A migrated resource type is one whose `rows.Spec` is registered; the spec declares columns (key identical to the TS column key, cell function, sort/filter semantics), search fields and presets once. `go generate` writes `frontend/src/generated/rowSchemas.ts` from it, and a Go test fails when the committed file is stale. Parity with the legacy TS list code is bug-for-bug and proven by golden files produced by the real legacy functions (`frontend/src/test/golden`), which the Go tests must reproduce (cells, sorts, search, column filters, unique values). Intentional differences are recorded in `Spec.Notes`: on secrets the view shows the data key count instead of the key names (names need the object, `GetResourceObject`), on custom resources printer columns sort by their type instead of as text (integer and number numerically, boolean false before true, date by instant while the text shown and filtered stays as the object has it, a missing value first ascending; a test pins it), and the others below. A type whose display needs more than its sort value carries a display-only column (filter none, hidden by default, always projected through `ResourceList` `viewPinnedColumns`): endpoints and endpoint slices `readyCount`, services `externalAddresses`, ingresses `tlsCount` and `defaultBackendTarget`, storage classes `isDefault`, replica sets and jobs `controllerRef` (the controller as JSON, for the Controlled By link), jobs `completionsText`, `conditionText`, `completionTime` and `imageList`, daemon sets `imageList`; the column picker lists them in view mode only. The job list keeps a legacy quirk on purpose: its name, namespace, completions and condition columns have no sort value, so sorting by them is a no-op in both paths. The duration of a running job moves with the clock: the spec declares it a clock column (below), and the display counts to now on the client (`LiveText`). The secret size is the sum of the base64 lengths of the data values, computed in Go; a Table shard holds no data, so `Spec.NeedsFor` raises the shard to full objects only while a view projects, sorts or filters by `size` (the default view stays on the Table shard), and the store scrubs every secret value in memory to a shared zero page of the same length, so only lengths exist and no value is ever sent (the size estimate of a secrets shard counts keys, not those lengths). Until the shard holds data the size cell is null (a dash), never a wrong 0. A shard raised to full stays full until it is released (memory only; values stay scrubbed). The persistent volume claim list keeps its list id `pvcs` and `getRowSchema` resolves it to the `persistentvolumeclaims` schema. Cron jobs are migrated. The intended difference is in Next Run: the windowed list follows Kubernetes, parsing the schedule like the CronJob controller (`robfig/cron` `ParseStandard`: five fields, names, `@hourly` style macros, `@every`) and evaluating it in `spec.timeZone`, else in UTC (the controller manager's zone on almost every cluster); an unknown time zone, an invalid schedule or one with no run within about five years (robfig's own bound) shows Invalid schedule. The legacy list uses the cron-parser library in the browser's zone, which accepts and rejects different schedules, so golden parity of the Next Run cells holds only for schedules both treat alike (the fixtures use those) and Go tests cover the rest. The next run travels as an absolute instant in the display-only `nextRunAt` cell, so the client countdown is zone independent; it shows "now" once the instant passes until the next time tick delivers the new one, and uses the browser clock (in server mode possibly skewed from the server's). The CustomResourceDefinition list (list id `crds`, spec type `crds`) is migrated too: its view reads the dynamic store type `crd:apiextensions.k8s.io/v1/customresourcedefinitions` (`Spec.StoreType`), whose source trims every definition to kind, group, scope and the version flags and drops managed fields and the `last-applied-configuration` annotation (`crdTrimSource`; the version schemas and that annotation are most of a definition) and which never answers object lookups, so a definition is opened live. Helm releases and chart sources stay on the legacy path (they are not store lists); pods, nodes and the namespace metrics columns are served through overlays and deployments and stateful sets through derived columns (both below); `lib/views/viewRegistry.ts` states why. The persistent volume list keeps its list id `pvs` (saved layouts are keyed by it) and `getRowSchema` resolves it to the `persistentvolumes` schema. `lib/views/viewRegistry.ts` states per list type whether it is on the view path and why not otherwise.

A view (`ViewManager.Open`) acquires store shard leases (cluster-wide or per namespace, chosen by the `planner.go` port of `chooseNamespaceScope`, re-planned per namespace when the cluster-wide list is forbidden), subscribes to them, and keeps a sorted index of the entries passing search and column filters, updated incrementally (binary search insert/remove, in place when only cells changed). A change that alters no projected cell (heartbeat) produces no row, no version bump and no notice. Control goes over bindings; data goes over GET routes (`routes.go`, mounted through `bulk.Deps.Routes`) with `GetViewWindow` as the binding twin. `have=<version>` returns only rows that changed after it or that the client may not hold. Tiny `view-updates` notices (counts, phase, `windowChanged`, closed reason, selection-stale uids; never rows) are batched by `ViewNotifier` at the EventCoalescer cadence. Views are leased with a client token (60s idle), capped per client and globally, closed on context switch (`Reset("context")`, notice `closed: "context"`) and, in server mode, when the WebSocket disconnects. `KUBIKLES_VIEWS=0` turns the protocol off. 
The frontend side (`frontend/src/lib/views`) is behind setting `performance.viewStore` (default on, Settings > Performance). `useRemoteOrLegacy` (wired in `hooks/resources/index.ts` for every type that has a generated schema) runs the legacy hook unchanged unless the setting is on, the backend reports the type, and the kind is not on the degraded list (a kind that failed repeatedly goes there for a cool-down that doubles per repeat, and leaves it when the event channel reconnects, but only a connection-type failure is ever retried by itself, any other failure stays until the Transport tab's retry; the failure history is forgotten only after a sustained healthy period; a failure while the window is hidden or the network is down is never counted, the view is opened again on return; `availability.ts`); the inactive path is kept idle through its visibility flag. `ResourceList` takes a `source` (view handle): the table is Virtuoso by `totalCount` with skeleton rows for windows in flight, search, column filters, sort and visible columns are pushed with `view.update`, select-all and shift ranges use the refs stream (`selectAllRefs` waits for query changes still on their way and asks again if another arrives, so it answers for the current query), select dropdown values come from `view.facet`, and bulk actions receive identity items (`{metadata:{uid,name,namespace}}`); anything needing spec fetches the object through `view.getObject`. Window updates reach Virtuoso rows through its `context` (epoch). Selection invariant: the selected set is a subset of the filtered list. The backend reports uids that left it in notices (capped per notice), so the client also re-sends the selection after every patch that can change membership and after any stale notice, and the acknowledgement lists every uid that is gone. Bulk actions take their target set at click time from `ViewHandle.confirmSelection` (waits for pending patches, asks the backend, prunes what is stale) and tell the user (notification) when it cannot be answered, when everything was stale (the selection is cleared) or when some rows were skipped (`confirmedRefs.ts`, also used by the pod evict and node cordon buttons). `confirmSelection` has a deadline, sends the whole client selection (the backend replaces its tracked set), and, like select-all, rejects while a query change the backend refused waits for its retry. A parked view (`viewParking.ts`) is reused only when open without an error, and its selection is cleared when it is parked. Unmigrated types and the legacy branch are untouched.
Derived columns (`Spec.Derived`, `pkg/rows/podindex.go`, `podfeed.go`): the Pods column of deployments and stateful sets shows the pods the workload selects. The legacy lists pair them by namespace and equality of every `spec.selector.matchLabels` entry with the pod labels (matchExpressions ignored, no matchLabels selects nothing), not by owner references, so that relation is what the engine implements; an owner-chain index would give different answers for orphaned or re-labelled pods. A workload view leases the pods of its namespaces in full mode (`connectPods`, planned like any pod view, re-planned with the namespace selection), keeps a `podIndex` (inverted index namespace/label key/value to pods, pod status computed once per pod change by the port of `getEffectivePodStatus`) and re-derives only the workloads whose selector matches a changed pod before or after the change (`core.applyPods`; a resource-version-only update is not a change). A rebuild compares the index generation before and after it builds and re-derives everything when pods moved meanwhile. `Row.Pods()` is the one accessor cells read: the `pods` column is the count (the sort value, no filter, as legacy), the display-only `podRefs` column is JSON `[name, uid, status]` per pod, `readyText` and `imageList` carry the Ready and Image displays. `ViewState.overlays.pods.available` says whether the pod shards have listed (false: the list shows placeholder squares sized by `replicas`, like the legacy list while its pod list loads). Golden files carry a `derived` section per recorded pod list (cells, numeric values, sort orders by pod count) built by the legacy `deploymentPodMaps` and `getDeploymentPods`; Go tests prove it, incremental application equals a rebuild for every pair of lists, and a random history of pod and workload changes equals a brute-force recomputation from the raw pods.

Pod notifications (`pkg/rows/transitions.go`, `hooks/usePodNotifications.tsx`): a pod view opened with `notifyOn: ["pods"]` (a patchable ViewSpec field; only the pods type accepts it) reports `Transition`s in its notices: a restart of a pod visible in the filtered list (with the containers whose count rose), the disappearance of a visible pod, and every new pod. Initial list contents and rebuilds report nothing (like the hook re-seeding), restarts between two notices merge into one event measured from the first state, a pod that appeared and vanished between notices is never seen, and the pending list is capped. `usePodViewNotifications` feeds them through `eventsToNotifications`, the same function the legacy snapshot diff uses (restarts, then deletions per owner, then redeploys within the 30 second window, throttling and sound), so both paths produce the same messages; with viewStore off the legacy `usePodNotifications` runs unchanged. The topology diagram's node list comes from the node view in view mode (`useAllViewObjects`: refs stream plus the object route over the shared shard, ordered by name) instead of the legacy node hook; the bulk Cordon and Uncordon buttons of the windowed list follow the schedulable state of the selected nodes (`useSelectedNodeCordonState`: selected rows in the loaded window answer from their pinned `unschedulable` cell at once, only selected rows outside it are fetched as objects, debounced and once per uid; both buttons show only when nothing is known); its per-node pods still come from `ListPodsForNode`, which already reads a warm store shard, and its live pod events from the pod watcher (an event stream, not a list hook).

Overlays (`pkg/rows/overlay*.go`, `internal/app/app_overlays.go`): columns fed by a second source keyed by object. `Spec.Overlays` names the source (`podmetrics`, `nodemetrics`, `namespacemetrics`), the columns it feeds and the record key (`ns/name` for pods, the name for nodes and namespaces). The `OverlayPoller` and list hooks share `GetLivePodMetrics` and `GetLiveNodeMetrics`. Each response carries its resolved source label. `SetMetricsOverlayConfig` supplies the default live source and interval. A failed fetch can keep prior records while reporting unavailable. A selection or grant change invalidates old publications and clears the affected cells. A source is polled only while at least one active view subscribed to it (the hub's demand callback) and the window is visible (`SetWindowVisible`; a hidden window skips ticks and polls once on return). Each poll publishes a snapshot to the `OverlayHub`; the hub diffs it against the previous one and each view re-derives only the overlay's columns of the rows whose record changed (`core.applyOverlay`): a tick re-sorts only while the view is sorted by a volatile column, re-evaluates membership only while a column filter targets one, and re-sorts the index once instead of moving rows one by one when a large share of rows changed. Other columns keep their positions and just get new cells; the row `seq` advances only for rows whose cells changed, so delta windows stay small. `ViewState.overlays` (and the notice) carries each source's availability (`null` until it answered, `false` when metrics are unavailable): this is the `metricsAvailable` state behind the N/A cells. Per row a metrics sample travels as one display-only `metrics` string cell (the record's numbers joined with commas, "" without a sample) beside the sort cells `cpu` and `memory` (committed percentage, -1 without a sample) whose numeric filters read the usage percentage. Golden files carry per-state overlay sections (none, two ticks, unavailable, stale) built from raw backend results through the legacy transform; Go tests prove records, cells, sorts, filters and that incremental application equals a rebuild for every pair of states, and a property test interleaves object churn with ticks of every size.
View engine host ladder (`lib/views/viewClientFactory.ts`, setting `performance.viewWorker` auto|off, default auto): the engine for each view runs at level W (a Web Worker built from an inline Blob fetches, parses and applies deltas itself; the main thread keeps a mirror of only the rows near the requested range and applies worker messages once per animation frame), M (worker applies, the main thread fetches and transfers ArrayBuffers) or I (inline, the plain view client). The level comes from the bulk probe caps (`workerBlob && workerFetch` gives W, `workerBlob` only gives M, anything else I) and is fixed when a view opens. Wails bindings and events do not exist inside a worker, so control calls (open, update, facet, selection) are rpc messages the main thread answers, and the single `view-updates` / `ws:reconnected` listener forwards notices as messages. Watchdog: a worker that never acks init within 2s goes straight to I; error, messageerror, 3 missed 2s heartbeats or repeated worker fetch failures step one level down (W to M, M to I) and every view re-opens from its retained spec, range, selection and activity on the new level. A failure that coincides with the page being hidden, offline or just resumed (visibility, online, pageshow) is recorded as forgiven and the views restart on the same level; a counted failure lowers the ceiling and schedules a probe after a cool-down (doubling per failed probe, capped): a throwaway worker is started, and only when it acks is the ceiling lifted one level and the open views moved up. After a few failed probes (a probe whose level fails again before a stable period counts too) automatic probing stops until the Transport tab's retry; forgiveness of failures while hidden is limited per hidden stretch; a stable period resets the backoff. Large `Get*Yaml` / history / log page bodies parse in the worker through `fetchBulkInWorker` when the session is at level W. Refs lists above 10000 lines return as a transferred index buffer plus a string table. The PerformancePanel Transport tab shows the level, the reason and next probe time while degraded, forgiven failures, open views, notice rate, worker decode time, resident rows, watchdog events, and the lists currently on the legacy path with their reason and retry time (with a retry button).
Clock columns (`Spec.Clocks`, `core.applyClock`): columns whose value moves with the wall clock while the object does not (the duration of a running job, the time until the next run of a cron job) are re-derived on every `TimeTick` (about every 30 seconds) for the rows the source's `Live` function selects, like an overlay tick: the cells always, the position only while the view sorts by them, membership only while a column filter reads them; a view that does not project, sort or filter by a clock column does no clock work and sends no notice. The client counts the displayed text itself (`components/shared/LiveText.tsx`) between ticks.

Custom resources (`pkg/rows/spec_crd.go`): a view of type `crd:group/version/resource` has no registered spec. `ViewManager.Open` resolves the CRD (`Config.CRD`, backed by `k8s.Client.ResolveCRDView`: scope plus the printer columns of the requested version) and builds a spec with `GenericCRDSpec`. Columns are name, namespace (namespaced resources), one per printer column and age; keys use the slug rule of the legacy list (lower case, whitespace to underscore, name/age/namespace and the creationTimestamp column skipped). Kinds follow the printer type (integer and number are numeric columns, boolean selects, date is not filterable), priority above zero is hidden by default, and search fields are name, namespace, uid, labels, annotations plus one per printer column. The schema travels in `ViewOpenResult.schema` (same shape as an entry of the generated file, plus `label` and `hidden` per column) and the frontend reads it from the view snapshot (`schemaFromOpenResult`, `resolveSchema`). The store fetch mode follows the columns: no printer columns use metadata, printer columns use the server Table (cells matched by column name), and a date column forces full objects because the server prints dates as ages. Whenever full objects are used the shard keeps only metadata plus the top-level fields the JSONPaths read (`Hint.Prune`, `pruneSource`); a pruned shard never answers `Manager.Lookup`, so detail views fetch the object live. A resource the CRD lookup cannot find still opens with the base columns and the failing shard reports through `ViewState.error`. `CustomResourceList` renders from the view when `performance.viewStore` is on; its legacy branch (browser-side JSONPath, anchored subscribe) is unchanged.
Warm readers of the store (`pkg/store/reader.go`, `pkg/k8s/storeread.go`): code that is not a UI list reads shards that a view or a pin already started, and never starts one. `k8s.StoreList[T](k8s.WithStoreRead(ctx), client, contextName, type, namespace)` answers from a synced watching full-object shard (a cluster-wide shard serves a namespace, never the reverse) and reports a miss otherwise so the caller lists live. Consumers: dependency graph list getters (`deps_cache.go`), the issue detector resource cache (`fetchWarm`, secrets stay live), the read-only list tools in `pkg/tools` (used by the MCP server), namespace resource counts (`StoreCounter`, any shard mode) and the metrics `PodNodeSource` (the metrics calls keep already-open cluster-wide pod and node shards pinned for a short time while the metrics UI polls, through `Manager.PinExisting`, and never start one; with no warm shard they list live). UI lists never set `WithStoreRead`.
Identity-checked destructive actions: with windowed lists a name can outlive its object (a StatefulSet pod deleted and recreated), so every delete and evict whose caller knows the object's uid goes through a `...WithUID` binding (`DeleteObjectWithUID(kind, ns, name, uid)`, `ForceDeletePodWithUID`, `EvictPodWithUID`, `DeleteCustomResourceWithUID`, `DeleteCRDWithUID`; `internal/app/app_delete_checked.go`, `pkg/k8s/delete_checked.go`) that sends `Preconditions.UID` (eviction: in the Eviction's `DeleteOptions`). An empty or synthetic (`ns/name`) uid means no precondition, and the by-name bindings are unchanged. A 409 precondition failure comes back as `<Kind> <name> was replaced since it was selected; nothing was deleted`; `useBaseResourceActions.createDeleteHandler` and the bespoke delete handlers show it as a warning, and `useBulkActions` records the item as `skipped` and goes on. The frontend picks the kind from `utils/checkedDelete.ts` (resource type string to Kind, parity-tested against the Go table); a custom resource list must pass an explicit `deleteApiWithUid` because its plural can equal a built-in one.

Opt-in dedupe for the legacy watch path (`internal/app/app_eventdedupe.go`, setting `performance.legacyEventDedupe`, default off): a MODIFIED event whose object equals the last emitted one apart from `resourceVersion` is dropped, while the tracked resumable version still advances. Objects that change on every update are unaffected.
Kill switches and settings: env `KUBIKLES_VIEWS=0` (views off), `KUBIKLES_DISABLE_BULK=1` (bulk routes off), `KUBIKLES_DISABLE_TABLE=1` (store never uses Table or metadata sources), `KUBIKLES_STORE_MAX_BYTES` (store byte budget, 0 unlimited), `KUBIKLES_ALLOWED_HOSTS` (server-mode Host check). Settings: `performance.viewStore`, `performance.viewWorker`, `performance.bulkTransport`, `performance.legacyEventDedupe`. The PerformancePanel Store tab lists shards (phase, mode and requested mode, entries, estimated bytes, leases, degraded and lingering flags) and open views (rows, window size, version, notices and bytes per minute).
Capability notes by platform (levels observed): Chrome via server mode, 2026-11-23: probe passed, auto selected W, `viewWorker=off` selected I with identical rows. macOS WKWebView desktop and Windows WebView2: not observed yet; run the Transport tab probe on each and record the level `auto` picks here (a failing worker fetch there means M or I by default with no further work).

### 9d. Kubikles Links (`frontend/src/lib/links/`, `frontend/src/components/links/`, `pkg/k8s/identity.go`)
User guide: `docs/features/kubikles-links.md`. Format spec with golden vectors: `docs/features/kubikles-link-format.md`.
A link is text such as `KUBIKLES_LINK_PodLogs_<base62>_END`: only `[A-Za-z0-9_]`, so one double-click selects it. The label is for people; the payload is base62 of version, flags, a TLV body (raw deflate when shorter) and a CRC32, so a clipped or damaged link is detected. Unknown TLV tags are skipped; a newer version is refused with a message. `parseLink` reports `none`, `incomplete`, `corrupt` or `newer`.
Content: target (context, view or tab), cluster (context name, server digest, cluster digest, kube-system uid), view id, namespaces, sort, resource (kind, namespace, name, uid), action, container, details sub-tab. `sanitizeLink` checks every field against the rule for its kind (a pattern, a length limit or an allowlist) on encode and on decode. The context name is free display text (control and format characters removed) and object names are free within the API rules, so they hold what their owners typed; the copy notice shows them. No object content (YAML, Secret data, logs, terminal text), no search text and no column filter is ever encoded. The digests are truncated SHA-256 with a domain prefix (`linkDigest`), so no server URL or kubeconfig cluster name leaves the machine. A context name with a cloud provider shape (`arn:aws...:eks:`, `gke_`) is left out (`copy.contextForLink`).
Copy: Cmd+Shift+L (Ctrl+Shift+L elsewhere), the macOS Link menu, or the palette command. Keys typed in Monaco or a terminal, and keys while a dialog is open, are not taken. The scope comes from `data-link` markers (`capture.ts`): `row`, `list`, `tab`, `context`, `menu`, `main`; the innermost wins, and after keyboard input the focused marked element wins over the pointer. `copy.linkForTarget` builds the link from a snapshot taken at the key press; the debug cluster and an empty context are refused. A tab links its `BottomTab.linkTarget` (from `openTab`, else `tabLink.deriveTabLink`; custom resource tabs pass it explicitly) plus live state from `useTabLink` (container, pod).
Follow: the wand (`OpenLinkButton`) reads the clipboard on hover or keyboard focus where that is quiet (`clipboard.canReadClipboardQuietly`: on macOS only after a click read worked, because WKWebView shows a paste prompt) and glows for a valid link; a click always reads the clipboard again. `follow.followLink` runs with ports from `LinkController`: rank contexts (`match.ts`: a server digest on a non-weak server or a unique cluster digest is strong; weak evidence wins only with a uid match; strong first, then the current context, recent use, evidence, name; with a uid the current context is probed first and wins on a match), confirm by uid, probe, then `FindContextByClusterUID` (only contexts without exec or auth-provider plugins are probed; only strong candidates may run a plugin). Then it switches context, waits for the connection, keeps only namespaces the receiver has, asks the main `ResourceList` to focus the row (`listFocus.requestListFocus`: sort, search clear for a row link, scroll, shimmer; uid first, a name match with another uid is "recreated"), and opens tabs through openers. A new follow cancels the old one, and a context change by the user stops it. The progress toast has Cancel; the result toast offers "Open the current one" (the object was recreated) and "Go back". A follow started from "Open the current one" keeps the first place for "Go back".
Openers are the handlers a click uses, registered per view with `useLinkOpener(view, action, fn)` in the action hooks; they register only while their list is the main list (`MainListContext`). A link names only actions that the hooks of its kind register openers for (`kinds.actionsForKind`; `kinds.test.ts` checks this against the hook sources): Secret has deps only, so a link never opens a Secret editor; ConfigMap has edit (the key-value editor) and deps; Node, Namespace, Event and StorageClass have no deps; custom resources have details and edit. A tab gets the link's container through `setPendingIntent` and `useLinkIntent`; a shell or files tab opened by a link shows `LinkConfirm` and starts only after a Connect click. The pod shell and files openers take the intent when they open the tab (`takePendingIntent`) and pass it as a prop, so a tab that mounts late still waits. A link to a running shell shows a banner in the tab and never ends the session. Details-panel YAML and dependency tabs carry `resourceMeta`, so they can be linked when the kind allows the action; the custom resource YAML tab carries an explicit `linkTarget` with its view. Tabs opened from the dependency graph cannot be linked (a graph node has no API group). `App.tsx` routes custom resource views with `kinds.splitCrView` (shape only); `parseCrView` also checks each part for a link.
Feedback: the source element and the target row shimmer (`lib/shimmer.ts`, CSS `.kubikles-shimmer*` in `index.css`, below dialogs); a toast says what was copied and what was left out. The target row then keeps `.kubikles-linked-row` until the user clicks or types in the list. Only a row link moves the keyboard focus to the row (`ListFocusRequest.takeFocus`, `shimmer.focusUnlessTyping`); a tab link moves it to the opened tab, and a Connect step keeps it. A failed follow's notice stays until closed, each step is logged, only a row link may clear a search that hides its row (`ListFocusRequest.mayClearSearch`) and the notice names it, and "Go back" also restores the details sub-tabs the follow changed (a sub-tab change counts as a change). Toasts can carry several actions (`NotificationAction[]`).
Not linked: search text, column filters, the shell working directory, Helm releases, the topology view, all-pods logs tabs.

### 10. Server-Mode Fan-Out (`pkg/server/`)
`EmitEvent` encodes each event once and enqueues it on every client's bounded queue (`client.go`) without blocking; a client that falls too far behind is disconnected and re-lists on reconnect. Large `/api` responses are gzipped when the client sends `Accept-Encoding: gzip`. Static files are pre-gzipped: hashed assets are served `immutable`, `index.html` is served `no-cache`.

## Context Providers

```js
// K8sContext
const { contexts, currentContext, switchContext, namespaces,
        selectedNamespaces, setSelectedNamespaces, crds } = useK8s();

// UIContext
const { activeView, setActiveView, openTab, closeTab, bottomTabs,
        openModal, closeModal, navigateWithSearch } = useUI();

// ConfigContext
const { config, updateConfig, portForwards, savePortForward } = useConfig();

// ThemeContext
const { theme, setTheme, themes } = useTheme();

// AIChatContext
const { messages, sendMessage, isLoading } = useAIChat();

// IssueDetectorContext
const { scanning, result, rules, runScan, groupBy, setGroupBy } = useIssueDetector();
```

## Data Fetching Pattern

All resource hooks follow:
```js
export const useResource = (currentContext, selectedNamespaces, isVisible) => {
  const [items, setItems] = useState([]);

  useEffect(() => {
    if (!isVisible) return;
    const data = await ListResources(namespace);
    setItems(data);

    StartResourceWatcher(namespace);
    return EventsOn("resource-event", handleEvent);
  }, [currentContext, selectedNamespaces, isVisible]);

  return { items, loading, error };
};
```

## Feature Module Pattern

Each resource type (`features/[category]/[resource]/`):
- `[Resource]List.tsx` - List view with ResourceList component
- `use[Resource]Actions.tsx` - Edit, delete, view handlers
- `[Resource]ActionsMenu.tsx` - Context menu (optional)

## Adding New Resource

1. **Backend** (`pkg/k8s/client.go`): Add List/Get/Update/Delete methods
2. **Expose** (`internal/app/app_[domain].go`): Wrap client methods, add watcher (use existing domain file or create new)
3. **Generate**: `make generate`
4. **Types** (`types/k8s.ts`): Add K8s resource type definition if needed
5. **Hook** (`hooks/use[Resource].tsx`): Copy pattern from existing, add explicit types
6. **Feature** (`features/[category]/[resource]/`): List + Actions
7. **Register** (`utils/resourceRegistry.ts`): Add resource config
8. **Route** (`App.tsx`): Add case in renderContent
9. **Sidebar** (`Sidebar.tsx`): Add navigation item

## Critical Files Quick Reference

| Task | File(s) |
|------|---------|
| Add K8s operation | `pkg/k8s/client.go` + `internal/app/app_[domain].go` |
| Add view/feature | `App.tsx` + `Sidebar.tsx` + `features/` |
| Add context state | Relevant `context/*.tsx` |
| Add shared component | `components/shared/` |
| Add K8s resource type | `types/k8s.ts` |
| Configure resource | `utils/resourceRegistry.ts` |
| Theme customization | `internal/app/app_themes.go` + `ThemeContext.tsx` |
| Port forward logic | `internal/app/app_portforward.go` + `hooks/usePortForwards.tsx` |
| Terminal behavior | `internal/app/app_terminal.go` + `pkg/terminal/` + `Terminal.tsx` |
| Log streaming | `internal/app/app_logs.go` + `log-viewer/` |
| Helm operations | `internal/app/app_helm.go` + `pkg/helm/` |
| Dependency graph | `pkg/k8s/dependencies.go` + `DependencyGraph.tsx` |
| AI integration | `internal/app/app_ai.go` + `pkg/ai/` + `AIChatContext.tsx` |
| Issue detection | `internal/app/app_issuedetector.go` + `pkg/issuedetector/` + `hooks/useIssueDetector.tsx` |
| MCP server | `pkg/mcp/server.go` |
| Watcher infrastructure | `internal/app/app_watchermgr.go` + `internal/app/app_watchers.go` |
| Performance metrics | `internal/app/app_perfmetrics.go` |

## Build Commands

```bash
make dev              # Development with hot-reload
make build            # Current platform (with BUILD_TAGS=helm)
make build-lite       # Current platform without Helm
make build-release    # Optimized portable
make build-all        # All platforms (parallel)
make test             # Frontend tests
make generate         # Regenerate internal/app/dispatch_gen.go
make analyze-size     # Binary size analysis
make profile          # Collect PGO profile
make build-pgo        # Build with PGO
```

## Build System

### Build Tags
- `helm` (default): Includes full Helm support. Controlled by `BUILD_TAGS` Makefile variable.
- `!helm` (lite) uses the Helm CLI on the host. SDK-only operations such as chart schema preflight return `ErrOperationNotSupported`. Build with `make build-lite`.
- Pattern follows `debugcluster` / `debugcluster_stub` convention.

### Generated Dispatcher
`internal/app/dispatch_gen.go` maps method names to App methods (replaces reflect.MethodByName for DCE). Regenerate after adding/changing App methods: `make generate` or `go generate ./...`.

### Pre-compressed Assets
Frontend dist is gzip'd at build time (`scripts/compress-dist.sh`). Desktop mode decompresses via Wails middleware (`pkg/compressedassets`). Server mode serves `.gz` directly.

## Performance Notes

- Event coalescing: frame-window batches, adaptive backoff, ordered async delivery, slow cadence while hidden
- Reference-counted watchers
- List/watch handoff by resourceVersion avoids replaying the whole list as ADDED events
- Protobuf transport to the API server (JSON fallback via env var), managedFields stripped
- Paged list streaming (`list-page` events) for first paint before the full list returns
- Metrics lists shared through single-flight short-TTL caches; Prometheus and VictoriaMetrics history queries run concurrently with a bound
- ResourceList: pure sort/filter pipeline, memoised rows, store-backed metric cells, stable column definitions
- Bounded log store with frame-throttled snapshots; history paging without full log download
- Frontend build: flow, xterm and monaco are lazy chunks; bundled fonts, optional fonts loaded on demand
- Request-scoped caching in dependency graphs
- HTTP/1.1 option for parallelism
- Sequence tracking prevents stale updates
- PGO available (5-15% improvement)
- Runtime tuning (`internal/app/runtime_tuning.go`): desktop and headless builds pick GC percent and a soft memory limit differently; GOGC/GOMEMLIMIT from the environment always win
- Performance dashboard reads memory stats via runtime/metrics, avoiding stop-the-world `ReadMemStats`
- Windowed views (default on): the shared store keeps one list+watch shard per context/type/namespace, Go views sort, filter and window rows, and the WebView holds only the visible window (see Key Systems 9c)
- A watch update that changes no projected cell produces no row and no notice (per-row sequence numbers with `have` give row-level deltas)
- Same-origin GET bulk transport with NDJSON streaming and a worker host ladder (W, M, I, legacy) chosen by an in-app probe; every level falls back to the binding per call
- Metrics polling pins cluster-wide pod and node shards for a short TTL so the next poll reads memory instead of listing again; dependency graph, issue detector and MCP list tools read warm shards and never start one
- Store byte budget defaults to a share of the container memory limit (idle shards are evicted first, leased shards never)

## Supported Resources

**Workloads**: Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs
**Cluster**: Nodes, Namespaces, Events, Metrics, PriorityClasses, Webhooks
**Config**: ConfigMaps, Secrets, HPAs, PDBs, ResourceQuotas, Leases, LimitRanges
**Storage**: PVs, PVCs, StorageClasses, CSI Drivers, CSI Nodes
**Network**: Services, Ingresses, NetworkPolicies, Endpoints, EndpointSlices, IngressClasses
**Access Control**: Roles, ClusterRoles, RoleBindings, ClusterRoleBindings, ServiceAccounts
**Custom**: CRDs and custom resource instances
**Helm**: Releases and repositories

### Test Codex tool access locally

With Codex CLI installed, run the following from the repository root.
The test starts a local Responses API fixture and a mock Kubernetes endpoint.
It checks that Codex discovers the Kubikles MCP tool, calls it without interactive
approval and receives the sample pod log. It runs with an empty home directory.

```sh
test_dir=$(mktemp -d)
go build -tags headless -o "$test_dir/kubikles" .
KUBIKLES_TEST_BINARY="$test_dir/kubikles" go test ./pkg/ai -run '^TestCodexPodLogsIntegration$' -count=1
```
