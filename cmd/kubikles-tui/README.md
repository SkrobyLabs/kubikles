# Kubikles terminal frontend

## Try it in iTerm2

Run `./build/bin/kubikles-tui --demo` from the repository root. Press
`Ctrl+P` to search actions, or press `m` to open the menu for the selected
row. You can also right-click a row or click Menu in the top bar.

Only the active window receives keystrokes and mouse clicks. Yellow marks the
focused control. Tab and Shift+Tab cycle through fields, lists and buttons.
Press Enter to open a dropdown or accept a selection. Esc closes one layer.
Use Ctrl+U to clear an input. A dialog pauses background list refreshes.

Try `L` on a pod. Choose the container, timestamps, previous container logs
and automatic reload. Tab to Apply and press Enter. Automatic reload uses the
session refresh interval and reads a new snapshot of the last 200 lines.
In a viewer, press `/` to find text in the displayed lines and `n` or `N` to
move between matches.

Press `D` to compare two resources from the current list. Select the other
resource from the dropdown. Full YAML includes status and generated metadata.
The default comparison omits them. Changes appear in red and green.

Preferences and column visibility apply to the current session. Use
**Save current view** in the menu to store the resource type, namespace,
filter and sort under the current context. Saved views are local plain text.
Press `v` to open one or Ctrl+D in the picker to remove one after confirmation.

## Logs and workspaces

Use `l` to open logs and `F` to start or stop streaming. Scroll up to hold
the display and press End to resume. With streaming stopped, press Up at the
top for older logs. To merge logs, mark up to 12 pods in one namespace with
Space. This uses the first container of each marked pod. Esc clears marks
from the list. Live output keeps the latest 3,000 lines up to 4 MiB.

The viewer renders ANSI colours and highlights common log levels. Press
`x` for plain text or `g` for include and exclude regexes, JSON formatting
and UTC or local time. Ctrl+Y sends the filtered buffer without terminal codes
to macOS pbcopy. This can copy sensitive data beyond the visible lines.

Working tabs share one context. Ctrl+T opens another resource picker,
Ctrl+N cycles tabs, Ctrl+W closes one and T lists them. Each restores its
namespace, resource type, filter, sorting and selected resource on reload.
Changing context closes the tab set. Use G to search resource names in the
current scope, including discovered custom types. This requests metadata
across types and can return partial results.

On Pods, M charts up to 120 samples from list refreshes for the current
scope. Use the menu for issue scans and permission reports. Permission
reports require kubectl. On Releases, history, values and manifest require
helm on PATH. Values and manifests may contain credentials and Secret data.

## Optional workload changes

Live sessions start read-only. **The --allow-writes flag also enables
shells, port forwarding and resource creation, editing and deletion.**
Use the menu on supported resources. Shells and port forwards require
kubectl. Forwards bind to 127.0.0.1. Press P to manage forwards.
YAML editing uses $EDITOR (an executable path) or vi. Review the diff
before submitting. Space marks multiple rows for deletion, including
rows hidden by filters. Review all names, type DELETE and Tab to Delete.
Deletes check the UID and resource version and stop at the first error.
Earlier successful deletes are permanent.
 The `--allow-writes` flag enables
scaling Deployments, StatefulSets and ReplicaSets and restarting rollouts
for Deployments, StatefulSets and DaemonSets. These actions require patch
permission on the workload. Inspect disruption budgets and autoscalers first.
The terminal does not enforce a disruption budget when scaling.

Select a workload and open its menu. Review the action, context, namespace and
name. The confirmation opens on Cancel. Tab to Confirm to submit. Kubikles
includes the selected object's UID and resource version in the patch.
Refresh after a conflict. Demo mode simulates these dialogs without API calls.

## Try it on a Linux jumpbox

Run `uname -m`. Use the amd64 archive for x86_64 or the arm64 archive for aarch64.
Copy only the matching archive to the jumpbox. Extract it in an empty directory.
For example, on x86_64 run

```sh
tar -xzf kubikles-tui-linux-amd64.tar.gz
sha256sum -c SHA256SUMS
./kubikles-tui --keyboard --demo
```

The demo uses sample data. It makes no cluster requests and does not save preferences.
Use a terminal at least 54 columns wide and 10 rows high. For Azure Bastion
browser SSH, keep `--keyboard` enabled. This disables mouse reporting.
In iTerm2 or another compatible terminal, omit the flag to enable both mouse and keyboard.

## Connect to a cluster

```sh
./kubikles-tui --keyboard --context NAME --namespace NAME
```

Kubikles uses KUBECONFIG or ~/.kube/config on the machine where it runs.
The default context is the current context. Live sessions remember the namespace per context. New contexts start
on All and fall back to default if listing all pods is forbidden.
Explicit --namespace and --all-namespaces override the saved scope at launch.
Use a trusted kubeconfig. Its credential plugins must be installed on the jumpbox.
The executable does not include your credentials or require a local Kubikles server.

The resource views require list permission on their respective resources.
Pods, Deployments, StatefulSets, DaemonSets, Jobs and Services use the selected namespace.
Nodes and Namespaces are cluster-wide. Press n to enter a namespace directly
if you cannot list namespaces. Logs require get permission for pods/log.
Lists refresh every 30 seconds. Use `--refresh 60s` to change the interval or
`--refresh 0` to disable polling. An open inspector keeps its snapshot.
Use `--all-namespaces` to start across namespaces. Switching context only
changes this terminal session.

## Inspection

Select a pod and press Enter. Use the arrow keys or click a tab to inspect
containers, environment variables, volumes, events, YAML, logs or dependencies.
The Containers tab includes init containers, native sidecars, probes, resource
requests and limits, and the previous termination reason. CPU and memory
require access to the metrics API. Missing samples appear as a dash.
In the demo, inspect pod-05 for a crash loop after an out-of-memory termination.

Press d for a top-down dependency graph. Arrows show the direction of
each relationship, including links to shared resources. Cyan lines highlight
the selected block's connections. The row below the graph names relationships.
Use Left and Right to move across a row, Up for the parent and Down for its
first child. Use j/k or the wheel to visit every visible block in sequence.
Space folds a branch, h/l pan horizontally and t switches to the compact tree.
Enter follows a linked block or loads the next batch on a summary block.
Esc returns to the graph. Click once to select a block and again to follow it.

The graph uses the desktop resolver for supported resource kinds. It can
require additional get and list permissions. The compact tree shows each
node once and omits extra connections. The reference selector below the
viewer also lets you follow a dependency.

The sidebar includes workload, storage, networking, configuration, RBAC and
admission resources. Kubikles discovers CRDs when the context opens. Expand an
API group or type a unique kind prefix after `:`. Use the full plural.group name
if more than one group defines the same kind. A CRD favourite follows its
group and plural across versions. The API server supplies table columns.
Press Enter to inspect spec, status and the published schema.

Secrets use metadata-only requests and show only their name and namespace.
Secret references in the environment tab stay masked. Literal environment
variables, annotations, ConfigMaps, YAML and logs can contain sensitive data.
The Releases view shows the latest revision and status from Helm Secret labels.
It requires Secret list access and supports the default Helm storage driver.

## Controls

| Key | Action |
| --- | --- |
| m / F2 | Open the action menu |
| Ctrl+P | Search actions |
| , | Open session preferences |
| b | Choose visible columns using Space, then Enter |
| D | Compare two resource snapshots |
| L | Configure pod logs |
| v | Open a saved view |
| Tab | Switch between sidebar and list |
| Arrows or j/k | Move selection, use left/right to collapse or expand groups |
| Enter | Open an item. On a namespace, switch to its Pods |
| Esc | Go back, cancel input or clear a filter |
| / | Filter names and status, then press Enter |
| : | Jump to a resource type, e.g. dep, svc, ns or po |
| n / N / a | Enter a namespace, choose from a list or toggle all namespaces |
| C | Select a context |
| s / S | Cycle the sort column or reverse its order |
| + / - | Widen or narrow the sidebar |
| r / p | Reload or pause and resume list refresh |
| R | Discover custom resources again |
| d | Open dependency blocks |
| Left / Right | Change inspector tabs |
| [ / ] / Enter | Select the previous or next reference and follow it |
| f | Toggle a favourite resource type |
| y | Show YAML from the list snapshot |
| l | Read the last 200 lines of pod logs |
| c | Cycle through regular and init containers in the log viewer |
| Page Up / Page Down, Home / End | Scroll by page or jump to either end |
| ? | Show help from the main screen |
| q | Quit from the main screen or inspector |

With mouse reporting, click a sidebar item to open it or its left edge to star it.
Click a row to select it and click the selected row to open it. Use the wheel
to scroll. Click a column heading to sort or reverse the order. Click the viewer title to return.

The TUI keeps its own favourites across contexts under the user configuration
directory in kubikles/tui-favourites. It does not sync with the desktop app.

## Build from the repository root

```sh
go build -o build/bin/kubikles-tui ./cmd/kubikles-tui
build/bin/kubikles-tui --demo
sh cmd/kubikles-tui/package-linux.sh
```
