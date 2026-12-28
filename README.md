<!--
Screenshots: a 1440x900 window at 2x scale, on a demo cluster. This block stays outside the
solution-docs markers, so a docs run keeps it. The demo workload is docs/images/demo-workload.yaml.
-->
<p align="center">
  <img src="docs/images/pods-and-logs.png" alt="Kubikles showing the pods of two namespaces with live CPU and memory, and the streaming logs of one pod" width="100%">
</p>

<table>
  <tr>
    <td width="50%"><a href="docs/images/dependency-graph.png"><img src="docs/images/dependency-graph.png" alt="Dependency graph of a deployment: replica set, pods, service, ingress and config map"></a><br><a href="docs/features/dependency-graph.md">Dependency graph</a>: what a resource owns, selects and uses</td>
    <td width="50%"><a href="docs/images/metrics-overview.png"><img src="docs/images/metrics-overview.png" alt="Metrics overview with cluster usage, reservations and per-node figures"></a><br><a href="docs/features/metrics.md">Metrics overview</a>: cluster and node usage</td>
  </tr>
  <tr>
    <td width="50%"><a href="docs/images/issue-detector.png"><img src="docs/images/issue-detector.png" alt="Issue detector findings grouped by severity, with a crash-looping pod expanded"></a><br><a href="docs/features/issue-detector.md">Issue detector</a>: rule-based findings, each with a fix</td>
    <td width="50%"><a href="docs/images/pod-shell.png"><img src="docs/images/pod-shell.png" alt="Interactive shell in a Postgres pod running a SQL query"></a><br><a href="docs/features/workload-access.md">Pod shell</a>: an interactive terminal in any container</td>
  </tr>
  <tr>
    <td width="50%"><a href="docs/images/helm-releases.png"><img src="docs/images/helm-releases.png" alt="Helm releases with the revision history and a rollback action"></a><br><a href="docs/features/helm.md">Helm</a>: releases, history and rollback</td>
    <td width="50%"><a href="docs/images/kubikles-link.png"><img src="docs/images/kubikles-link.png" alt="A copied Kubikles link to the details tab of a deployment"></a><br><a href="docs/features/kubikles-links.md">Kubikles links</a>: share a view, row or tab with one shortcut</td>
  </tr>
</table>

[Explore what Kubikles can do](docs/capabilities.md) · Browse workflows by task, check availability and find the source for each view.

<!-- solution-docs:begin readme -->
# Kubikles™

A lightweight, high-performance desktop Kubernetes client. Kubikles gives you a
fast native window onto one or many clusters — browse and edit resources in real
time, tail logs, exec into pods, forward ports, visualise how resources depend on
one another, scan for problems, and ask an AI assistant about what it finds.

Open-source, by [SkrobyLabs](https://kubikles.app).

## Why this exists

Kubikles brings the resource, its logs, and the actions you can take into one window. It uses the operating system’s webview on the desktop and can serve the same interface to a browser. See the [overview](docs/overview.md) for its scope and access boundaries.

## Key features

- **[Real-time resource browsing](docs/features/resource-browsing.md)** — watch, filter, and edit workloads, config, storage, network, and RBAC resources live.
- **[Workload access](docs/features/workload-access.md)** — stream logs, open interactive shells, and browse/transfer files in pods.
- **[Non-streaming access](docs/features/non-streaming-access.md)** — use bounded polling through proxies that do not support Kubernetes watches or streaming logs.
- **[Port & ingress forwarding](docs/features/forwarding.md)** — persistent, browser-friendly forwards to pods, services, and ingresses.
- **[Dependency & topology graphs](docs/features/dependency-graph.md)** — visualise how a resource relates to the things around it.
- **[Metrics & monitoring](docs/features/metrics.md)** — live CPU and memory from the Kubernetes Metrics API, Prometheus or VictoriaMetrics, with a separate choice for history.
- **[Diagnostics & comparison](docs/features/diagnostics.md)** — flow timeline, resource diff, and an RBAC access checker.
- **[Issue detector](docs/features/issue-detector.md)** — rule-based cluster scanning with built-in and custom YAML rules.
- **[AI assistant](docs/features/ai-assistant.md)** — a configurable assistant with cluster inspection tools and allowlisted shell commands.
- **[Helm management](docs/features/helm.md)** — releases, repositories, and OCI charts through the embedded SDK or a local Helm CLI.

Also included: X.509 certificate inspection, an in-cluster embedded browser
(noVNC), customisable hot-reloadable themes, and a multi-language scratchpad.

## Documentation

| I want to... | Read this |
|--------------|-----------|
| Understand what this solves and its scope | [Overview](docs/overview.md) |
| Understand the architecture | [Architecture](docs/architecture.md) |
| Install plugins from HTTPS or GitHub releases, review permissions and provenance, pin versions and roll back updates | [Plugins](docs/plugins.md) |
| Find a feature guide | [Documentation index](docs/README.md) |
| Check which custom resources support maintenance actions | [Operator actions](docs/operator-actions.md) |
| Understand why key choices were made | [Decisions](docs/decisions.md) |
| Set up and run the app locally | [Getting Started](docs/getting-started.md) |
| Run it headless / in a browser / in-cluster | [Server Mode](docs/server-mode.md) |
| Install Linux runtime dependencies | [Linux Support](docs/linux.md) |
| Write custom issue-detector rules | [Custom Rules](docs/custom-issue-rules.md) |
| Work on the code as an AI assistant | [AI Reference](docs/ai/README.md) |
| Contribute changes | [Contributing](CONTRIBUTING.md) |

## License

Kubikles™ is a trademark of SkrobyLabs. The source code is licensed under the MIT
License. See [LICENSE](LICENSE) and [TRADEMARKS.md](TRADEMARKS.md) for details.

_Generated by solution-docs against commit `cf65d9b9` on 2026-12-27._
<!-- solution-docs:end readme -->
