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
to the system clipboard. This can copy sensitive data beyond the visible lines.

Use Ctrl+T to duplicate a tab and open the resource picker. Esc closes the
picker and keeps the duplicate. Press C to choose a context in that tab.
Ctrl+N cycles tabs, Ctrl+W closes one, and T or the tab counter in the top
bar opens the switcher. Each tab keeps its client, namespace, resource type,
selection, sort, filter and metrics samples. Only the active tab polls.
Switching tabs reloads its resource list. Started forwards stay connected.

Use G to search names in the current scope across built-in resources and
discovered custom types. The search requests metadata and can return
partial results. Press Y to try Classic, Light or Contrast for the session.

## Metrics and diagnostics

- M on Pods charts up to 120 samples collected during list refreshes.
- U shows CPU, memory and pod counts for nodes reporting to metrics-server.
  Capacity is allocatable to workloads. Requested resources come from pod
  requests. This snapshot requires cluster-wide node and pod access.
- H on a pod discovers Prometheus and charts per-container CPU and memory
  over the last hour. Each column shows a peak. A question mark indicates
  a missing sample. Use r to reload either U or H.
- E on a supported resource shows the last hour of related events, newest
  first, up to 300 entries. Results depend on access to related resources.
- A checks the current identity using a Kubernetes SelfSubjectAccessReview.
  Enter a verb and resource, optionally including a subresource such as
  pods/log. Leave namespace blank for cluster scope. This check does not
  perform the requested operation. The menu also offers issue scans and
  a namespace permissions report via kubectl.

## Helm releases

On Releases, use m to view history, values, manifests or compare the
manifests of two numbered revisions. These reports require helm on PATH
and may display secrets. With --allow-writes, rollback accepts a revision
and upgrade accepts a trusted repo/chart or oci:// reference with an exact
version. Upgrades reuse current values. Both operations can run chart
hooks. Check the context and target, type the release name and Tab to the
action button. The CLI checks the latest revision immediately before the
operation. This check is not an atomic lock. Wait for completion before
quitting and check release status after an error.

## Local forwards

Use --allow-writes and kubectl. Open m on a Pod or Service and select
Port forward. For Ingresses choose a backend Service directly (bypasses
ingress rules and TLS termination) or enter the controller as
namespace/service:port to retain ingress routing. Use the original host
header and TLS server name when contacting the controller. The TUI does
not modify DNS or the hosts file. All listeners bind to 127.0.0.1.

Save stores the target and ports under the local user configuration
directory. Reconnect retries a disconnected process with backoff up to
30 seconds. P lists active forwards across contexts and saved entries for
the current context. Enter starts or stops the selected forward. Ctrl+D
on a stopped entry asks to forget it. Exiting stops all forwards. To
start saved entries for the initial context on launch use both
--allow-writes and --restore-forwards.

## Optional workload changes

Live sessions start read-only. **The --allow-writes flag also enables
shells, port forwarding, Helm changes and resource creation, editing and deletion.**
Use the menu on supported resources. Shells and port forwards require
kubectl. Forwards bind to 127.0.0.1. Press P to manage forwards.
YAML editing uses `EDITOR`, then `VISUAL`. Arguments and quotes are supported,
for example `EDITOR="code --wait"`. Shell variables in the value are not expanded.
The default is Notepad on Windows or vi elsewhere. Choose an editor that
waits until the file is closed. Review the diff
before submitting. If an edit is invalid or the API server rejects it, choose
Edit again to reopen the editor with your text. Esc discards it. Space marks multiple rows for deletion, including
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

In YAML or Details, press uppercase C to copy the entire displayed
snapshot, including off-screen lines. Drag to select text, or press v to
start at the first visible row or search match and extend with j/k, arrows
or Page Up/Down. Press c or Ctrl+Y to copy and Esc to clear the range.
With no selection, c and Ctrl+Y copy the whole view. Visual line wraps
never insert newlines. Secret YAML is limited to the safe metadata shown.

Pod Details pairs health with placement when space permits. Usage bars
compare the current sample with the pod limit or, when limits are
incomplete, the request. Missing samples are labelled. Deployments,
StatefulSets, ReplicaSets, DaemonSets, Jobs, CronJobs, Services, Ingresses
and Nodes have dedicated summaries. Follow a StatefulSet’s service or a
CronJob’s active jobs directly from Details.

Click the `>` beside an underlined reference to jump to its resource list.
Use `[` and `]` to choose a reference, Enter to follow and Esc to return.
Double-clicking the value itself keeps it available for copying.
Environment colours distinguish literal values (green), ConfigMaps
(cyan) and masked Secret references (yellow).

Select a pod and press Enter. In Details, Containers, Environment and
Volumes, double-click a value or use Up/Down or j/k to select it. Press
Ctrl+Y or c, click Copy in the shortcut bar, or right-click a value and
choose Copy value. Ctrl+C also copies while a value is selected. This copies the whole field, preserving embedded line breaks
and whitespace without labels or display wrapping. Secret references
stay masked. Literal environment values may be sensitive.

Use the arrow keys or click a tab to inspect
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
Esc returns to the graph. Click once to select a block and again to inspect it.
Press g or right-click a linked block and choose Go to resource to open
its list with that resource selected. The root block returns to its list.
If several custom resources share the same kind, the graph cannot infer
the correct API group and leaves the block unlinked.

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
| Ctrl+Q | Quit. Asks first if a change is in progress or a YAML edit is not applied |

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

## Windows and clipboard support

Run `cmd/kubikles-tui/package-windows.sh` from the repository root with
a POSIX shell to build both Windows architectures under `build/bin/tui`.
The portable executables do not require Go on the target machine.
Choose arm64 on Windows on Arm or amd64 on Intel and AMD machines.

In Windows Terminal, start with `.\kubikles-tui-windows-arm64.exe --demo`.
Try the menus, resize the window, inspect pod-03, and copy a value to
Notepad. Add `--keyboard` if the terminal intercepts mouse input.
Omit `--demo` to use the local kubeconfig. Some terminal profiles intercept
shortcuts, so the menu also exposes commands.

Clipboard support uses macOS `pbcopy`, Windows PowerShell in STA mode,
or Linux `wl-copy` (Wayland), `xclip` or `xsel` (X11).

Over SSH, or on Linux without one of these tools, copy uses the OSC 52
terminal sequence to reach the clipboard of your own machine. The limit is
1 MiB, and some terminals accept less. The terminal must permit it. In iTerm2,
enable **Applications in terminal may access clipboard**. Terminals do not
report the result, so paste once to check. In tmux 3.2 or later, Kubikles
sends the text through tmux. With SSH X11 forwarding, `xclip` or `xsel`
still applies.

## Portable releases

Choose `Kubikles-tui-<platform>-<arch>.zip` for macos, linux or windows and
amd64 (x64) or arm64. Extract the archive and run `./kubikles-tui --demo`
or `.\kubikles-tui.exe --demo` in PowerShell. Compare the binary's SHA-256
with SHA256SUMS to check extraction. Run without `--demo` to use kubeconfig.

To build all six archives locally, run `sh cmd/kubikles-tui/package-release.sh`
from the repository root. Output goes to `build/bin/tui/release/`.
