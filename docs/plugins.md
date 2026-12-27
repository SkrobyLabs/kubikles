# Plugins

Open **More → Settings → Plugins** on desktop to see what’s installed, what’s running and which permissions are granted. Use **Add plugin** to install from a link. **Advanced** contains the local development tools.

## Find and install a plugin

1. Select **Add plugin**. Paste a public HTTPS link and choose **Continue**. If a GitHub release contains several supported files, choose the file you want to review.
2. Check the source, plugin type, compatibility and requested access. Expand **Technical details** for the full SHA-256, plugin ID, permission IDs, file and download host. **Back** returns to your link or file selection.
3. Select **Install plugin**. Kubikles saves the exact copy you reviewed and opens its settings. It starts **disabled with all permissions off**.
4. Grant the access you want and switch on **Enabled**. Check **Active now**. If a required permission is missing, the row explains what to allow.

![Add plugin accepts a single link. The example repository is illustrative.](images/plugin-add.png)

### Which link should I paste?

These URL patterns use placeholder hosts and repositories. Replace them with links from the publisher.

| Link | What Kubikles opens |
|---|---|
| `https://plugins.example.org/notes.json` | The published file. JSON editors and YAML rules need no build. Executable tools come as precompiled `.wasm` files. |
| `https://github.com/example/tools/blob/main/check.yaml` | The file at that path. A branch can change. Use a commit link for a fixed snapshot. |
| `https://github.com/example/tools` | The latest published [GitHub release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release). A repository URL ending in `.git` works too. |
| `https://github.com/example/tools/releases/tag/v1.2.0` | The files attached to that specific release. |
| `https://github.com/example/tools/releases/download/v1.2.0/name.wasm` | Only the named release asset. A `/releases/latest/download/name.wasm` link also works. |

The repository shortcut looks for published assets. Kubikles never clones the repository, runs its scripts or builds its source. If a repository has no release, paste a link to a ready-to-use file or ask the publisher for one. Kubikles accepts `.json`, `.yaml`, `.yml` and `.wasm` files up to 64 KiB each. Archives and native binaries are unsupported.

Use a permanent public link without credentials or query parameters. The desktop downloads over HTTPS without your Git credentials or browser session. For a private source, download the file yourself and use [Advanced](#advanced-imports). A GitHub request limit can also be handled by waiting or using a direct file link.

### Try an offline example

In **Add plugin → Offline examples**, search for a task such as `handoff` or a permission such as `Read workload labels`. Choose **Review & install**. The latest included version is selected by default. Use **Version** to try an earlier one.

| Operational task | Plugin | How to use it |
|---|---|---|
| Prepare a handoff | Incident Notes | Open **Diagnostics → Incident Notes**. **Save drafts** keeps notes on this device, separate from Scratch Pad. Version 1.1.0 adds JSON and Markdown and an optional **Copy** button. |
| Find workloads without an owner | Team Ownership | Grant **Read workload labels** and enable **Issue Detector**. Run a workload scan in **Diagnostics → Issue Detector**. Deployments with a missing or empty `team` label produce a warning. Changing the active rules clears earlier results. |
| Normalize service names | Resource Name | Grant **Run WebAssembly**. Open **Diagnostics → Resource Name**, enter `checkoutWorker` and select **Run**. Version 1.1.0 returns `checkout-worker`. The tool receives only the text you submit. |

### Check provenance and permissions

For a GitHub release, check the repository, tag and asset name. When GitHub supplies a SHA-256, Kubikles compares it with the download and rejects a mismatch. For a direct file or a release without a published checksum, Kubikles records a locally computed SHA-256. A checksum identifies the bytes. Kubikles does not authenticate the publisher or verify a publisher signature. Only install files from sources you trust.

The offline **Kubikles catalog** comes with the desktop app. Kubikles verifies those files against its included index. A download keeps its own source even when its plugin ID matches an offline example.

Select a plugin name to see its source, the effect of disabling it and the scope of each [permission](#permissions). Disabling a plugin keeps its settings. You can edit permissions while it is off. Changes save automatically. **Live** changes apply immediately. **On restart** shows the saved choice separately from the current state until the next launch.

![Plugin settings show current activity and permissions with Add plugin and Advanced at the top.](images/plugin-settings.png)

Use **⌘F** or **Ctrl+F** in Settings to search by task, permission, plugin ID, source, version or checksum. **Esc** closes a review without installing. In the switch column use **↑** and **↓** to move and **Space** to toggle.

## Update, pin or roll back

- **From URL** — Expand the installed plugin and select **Check for update**. A file link checks that same URL. A GitHub release checks the latest published release in that repository, even if you originally selected a specific tag. Kubikles looks for the same asset name, or checks the only candidate if there is just one. If a file was renamed and several candidates exist, use **Add plugin** to pick it. The plugin ID, source and contribution type must still match.
- **Offline examples** — New versions arrive with Kubikles. **Updates** appears when an included release is available or a saved copy needs attention. Use **Review update** to compare versions, notes and permissions.
- **Pin version** — Hold the installed version across restarts. This blocks URL checks, changes and rollback until you **Unpin**. The installed copy continues to work offline.
- **Roll back to…** — Review and restore the previous copy from this device. Confirm with **Roll back**. For an offline example, **Change version…** can also offer other versions from the included index.

Kubikles never checks plugin URLs in the background. Review the old and new versions and any permission changes before applying an update. **Updating or rolling back closes the active tool, disables the replacement and clears all grants.** Review its access and enable it again. Saved drafts stay on this device. Built-in features update with the app. File and local Git imports have a [manual update path](#advanced-imports).

![An example GitHub update adds a clipboard permission to Incident Notes.](images/plugin-update.png)

To rehearse an update offline, install **Incident Notes 1.0.0** and grant **Save drafts**. Pin it and open **Updates**. Unpin, review the new **Copy to clipboard** permission and install 1.1.0. Expand the plugin and roll back to 1.0.0. The clipboard option disappears and **Save drafts** is off.

### Retention and recovery

Kubikles keeps the installed release and the immediately preceding release on this device. Older versions may still be available in the shipped index. If a version leaves the index, **Saved release** means Kubikles checked its bytes against the local installation record. **Remove… → Remove plugin** clears both saved releases, the pin and the grants. Saved drafts remain available to an editor with the same ID after you grant access again.

If the saved copy fails verification, it stays inactive. After editing files, use **Advanced → Rescan**. Open **Updates** to inspect the expected checksum. Check that a replacement is available before selecting **Remove record… → Clear version history**. Install a fresh copy with **Add plugin**. Kubikles moves changed files aside for inspection.

## Advanced imports

Use **Advanced** for development, local testing and private or offline files. These sources share the same permission review and disabled initial state. Manual imports keep their original source. To switch sources, remove the current installation and review the new one.

- **Choose a file** to import a JSON editor, YAML workload check or WebAssembly tool. Review the filename and fingerprint. Editing the original file leaves the installed copy unchanged.
- **Local Git checkout** requires Git and a tracked file in a local working tree. Review the repository, path and full commit. Kubikles reads the selected file from `HEAD`. Staged edits, unstaged edits and later commits leave the reviewed snapshot unchanged. The installed copy works without the checkout. To follow another commit, remove the installed copy and review the new one. Kubikles never clones a remote URL, pulls updates or runs repository build scripts.
- **Open folder** opens `kubikles/plugins/` under the operating system’s user configuration directory, beside `plugins.json`. Place a file here and select **Rescan**, or restart Kubikles. The hidden `.catalog-` files belong to the version manager.

To update an import in place, replace its installed file and **Rescan**. A different fingerprint, even after a whitespace edit, resets activation, permissions and recorded origin. If two manual files declare the same ID, Kubikles skips both. URL and catalog installations reserve their IDs and skip conflicting imports. Keep one source and rescan.

Removing an import renames the installed file with a `.removed` suffix and clears permissions. Remove that suffix and **Rescan** to bring it back disabled. The original file or Git checkout stays untouched.

### Write your own

Start with [Incident Notes](../examples/plugins/incident-notes.json), [Team Ownership](../examples/plugins/team-ownership.yaml) or [Resource Name](../examples/plugins/resource-name.wat) and give it a unique ID. Kubikles provides the editor, the label checker and the text tool interface. Only the WebAssembly format can supply executable logic. Native executables and shell plugins are unsupported.

- **JSON editor** — Use a lowercase ID starting with a letter, followed by letters, digits or hyphens, up to 64 characters total. An optional `name` and `description` appear in Settings. The inclusive `api.min` and `api.max` range must include version 1. The contribution must be `text-editor`. Choose one or more languages from `plaintext`, `json`, `yaml`, `xml`, `sql`, `shell`, `markdown`, `javascript` and `go`. The first is the default. List the requested permissions in `permissions`, using `storage.draft`, `clipboard.write` or an empty array.
- **YAML workload check** — Use one `workloads` rule with severity `info`, `warning` or `critical`. The ID may also use uppercase letters. Set `check.type` to `fieldNotEmpty` and `check.field` to `.metadata.labels.<key>`. A key can include a domain prefix such as `example.org/team`. The single entry in `requires` must match `check.resource`, one of `pods`, `deployments`, `statefulsets` or `daemonsets`. A message can use `{{.Namespace}}` and `{{.Name}}`. For other kinds of checks see [custom Issue Detector rules](custom-issue-rules.md).

Use UTF-8 for JSON and YAML. Each plugin can be up to 64 KiB. The desktop supports 64 installations in total, counting downloads, catalog installs and top-level `.json`, `.yaml`, `.yml` and `.wasm` imports. Manual discovery ignores hidden files and subdirectories and rejects symbolic links. An invalid file leaves unrelated plugins available. If a folder scan exceeds the limit, manual plugins stay inactive until you fix the folder and rescan.

### Publish a plugin

Try the standalone [Pod missing an application label](../examples/plugins/external/pod-app-label.yaml) rule. It lives outside the embedded catalog. Put the file on a public HTTPS host or attach it to a GitHub release and paste the link into **Add plugin**. To try the file locally, use **Advanced → Choose a file**. Grant **Read workload labels**, enable the plugin and run **Diagnostics → Issue Detector**. Pods without a nonempty `app.kubernetes.io/name` label produce an informational finding.

Publish the JSON or YAML file directly. For an executable tool, compile the module on your machine or in your build pipeline and publish the resulting `.wasm`. Attach one or more files to a public GitHub release or serve individual files at stable HTTPS URLs. A catalog entry is optional.

Keep the plugin ID, contribution type and filename stable. Use a new release tag for each change. Share the repository link for the latest release, a tagged link for a specific release, or a direct asset link to skip file selection. Test the link through **Add plugin** and verify the source and permissions before enabling it.

### Build a WebAssembly text tool

The [Resource Name source](../examples/plugins/resource-name.wat) contains both the algorithm and the manifest. To rebuild it from the repository root with WABT, run

```sh
wat2wasm --enable-annotations examples/plugins/resource-name.wat -o examples/plugins/resource-name.wasm
```

Distribute the resulting `.wasm` file by itself. The [desktop runtime](../internal/pluginwasm/runtime.go) implements this contract.

- Embed exactly one `kubikles.plugin` custom section containing UTF-8 JSON. Use the same ID and API rules as the JSON editor. The contribution must be `{"kind":"wasm-tool","permissions":["wasm.execute"]}`.
- Use WebAssembly 1 with no imports, tables or start section. Export a single 64 KiB page as `memory` and a function `run(i32) -> i32`. Keep each section to 256 entries and each function to 256 locals or fewer.
- The host writes UTF-8 input at offset zero and passes its byte count to `run`. Write UTF-8 output at offset zero and return its byte count. Both limits are 16 KiB.
- Inspection and activation never run the tool. Each manual invocation gets a fresh interpreter with a 250 ms timeout. The host exposes no WASI, files, network, Kubernetes client or desktop methods. Only one tool can run at a time. Revoking access or disabling the tool cancels the current run.

![Resource Name running on text submitted in Diagnostics.](images/plugin-resource-name.png)

### Add a release to the desktop catalog

Test a development copy through **Advanced** first. The [catalog index](../examples/plugins/catalog.json) is the source of release identity for desktop builds. The [loader](../internal/app/local_plugin_catalog.go) checks the bytes before advertising a release. The [version manager](../internal/app/local_plugin_releases.go) handles review, pinning and the switch between versions.

1. Give each plugin a stable `local:` ID, name, operational category and short summary. Keep the contribution type and ID stable across versions.
2. Put the artifact under [releases](../examples/plugins/releases/) with a new `major.minor.patch` version. Keep previously published versions immutable. Include the artifact in [the embedded files](../examples/plugins/catalog.go).
3. Add the version, relative file path, lowercase SHA-256 in `revision` and operator-facing release notes to `releases`. Include any change to requested access in the notes. Kubikles derives the permission list and compatibility from the actual artifact.
4. Run `go test ./internal/app -run LocalPluginCatalog`. Try an update with an active older release, the pinned case and a rollback. Check that a new release starts disabled even if the old one had grants.

To check the 1.1.0 executable from the repository root, use WABT and compare the result with the shipped file.

```sh
wat2wasm --enable-annotations examples/plugins/releases/resource-name-1.1.0.wat -o /tmp/resource-name-1.1.0.wasm
cmp /tmp/resource-name-1.1.0.wasm examples/plugins/releases/resource-name-1.1.0.wasm
shasum -a 256 examples/plugins/releases/resource-name-1.1.0.wasm
```

## Bundled plugins

| Feature | ID | Applies | What happens when disabled |
|---|---|---|---|
| Pod Files | `pod-files` | Live | The Files action and pod details shortcut disappear. All file tabs, including pinned tabs, and the delete confirmation close. Logs and shell access stay available. |
| Ingress Forwarding | `ingress-forwarding` | Live | Stop all forwards and finish cleanup first. The management page and controls on Ingresses disappear. Profiles and ordinary port forwards stay in place. |
| Prometheus | `prometheus` | Live | Prometheus discovery and queries stop. Explicit selections remain visible in [Metrics Settings](features/metrics.md). |
| VictoriaMetrics | `victoriametrics` | Live | Queries to single-node and cluster Services stop. Saved Service and tenant selections stay available for reactivation. |
| Flow Timeline | `flow-timeline` | Live | The timeline and its shortcut in pod details disappear. |
| Multi-Pod Logs | `multi-log-viewer` | Live | The combined log page closes. Individual pod log tabs keep working. |
| Resource Diff | `resource-diff` | Live | Resource and dependency menus lose comparison actions. The selected source clears. |
| RBAC Checker | `rbac-checker` | Live | The checker and the shortcut next to a pod’s service account disappear. |
| Issue Detector | `issue-detector` | Live | The scan is cancelled, progress updates stop and results clear. Local rule files stay on disk. |
| Scratch Pad | `scratchpad` | Live | The page closes. A saved draft and language return when you reopen it. |
| Embedded Browser | `embedded-browser` | Live | Stop the browser first. When idle, the page disappears without starting or removing a pod. |
| Certificate Viewer | `cert-viewer` | Live | Inspection disappears from open Secret and ConfigMap editors. Unsaved edits stay in place. |
| Helm | `helm` | Live | Releases, Chart Sources, release tabs (including pinned ones) and Helm confirmations close. Calls already underway can finish. |
| AI Assistant | `ai` | On restart | Chat, provider settings and AI actions disappear. The separate `kubikles --mcp-server` command remains available. |
| Companion | `companion` | On restart | The desktop stops offering phone pairing and the Companion service. |

Turning off the current page opens Pods. Re-enabling restores custom menu positions and labels without moving you away from your current view. A shared link to an inactive page stops before switching clusters.

### Pod Files

Choose **Workloads → Pods → ⋯ → Files** or **Browse Files** in pod details. Select the container if prompted. Kubikles uses Kubernetes exec. Shared Files links wait for **Connect**, and a link to disabled Pod Files stops before changing context.

For read-only browsing with the container’s own tools, turn off **Change files** and **Add a helper container**. Turn off **Download files** separately to prevent desktop downloads.

If the helper permission is on and tools are missing, even a directory listing can add an ephemeral `busybox:stable` container. It runs for up to an hour. A banner identifies the helper when it is in use. Only mounted volumes are shared with the selected container. Other paths belong to the helper. Revoking access refreshes the listing with the selected container’s own tools and leaves any existing helper in the pod.

Desktop uploads and downloads use native dialogs. Drop files into the active file browser to upload them to the open folder. Browser clients can list entries, create folders and delete entries subject to server policy. Local transfers require the desktop app.

### Ingress Forwarding

Open **Network → Ingresses → Manage ingress forwards** or **Network → Ingress Forwards**. See the [forwarding guide](ingress-forwarding.md) for discovery, supported platforms and DNS changes. Turning off **Start forwarding** blocks new starts and legacy hostname refreshes. You can still manage saved profiles, stop traffic and repair local DNS.

To disable the plugin, stop sessions across all clusters. If cleanup fails, use **Retry cleanup** or **Retry hosts cleanup** in Ingress Forwards. The page remains available even when the selected cluster is offline. A failed disable leaves the saved switch unchanged. Re-enabling restores the profiles without starting any traffic.

### Diagnostics

All seven tools are enabled by default and switch independently. The default Diagnostics section disappears when its last tool is disabled. A page loads its UI on first use. Turning a tool back on makes it available without automatically running it.

- **Issue Detector** keeps results while you visit other pages in the same cluster. Disabling it or switching clusters clears those results. See [custom rules](custom-issue-rules.md) for rule locations and reloading.
- **Embedded Browser** starts a pod only when you select **Start Browser**. Leaving the page keeps the session alive. Return to **Embedded Browser → Stop Browser** before disabling the plugin. If pod removal fails, use **Retry Stop**. A rejected disable leaves the preference unchanged.
- Each new browser pod gets a unique `kubikles-browser-` name. Text transfer and cleanup use the original cluster and check the pod UID. A new session leaves existing pods alone. After an abnormal exit, check for leftover pods with the label `kubikles.io/component=embedded-browser` in the original namespace.

### Helm

The lite build needs the `helm` executable on the host. After installing it, switch Helm off and back on to check availability again.

## Permissions

Bundled permissions start enabled except **Discover services** for VictoriaMetrics. Installed plugins start with permissions off. The desktop saves changes immediately.

| Permission | Scope |
|---|---|
| `metrics.discover` | Finds matching Services and operator resources in the active cluster. When off, you can still test a known Service manually. |
| `metrics.query` | Tests and reads live and historical metrics through the Kubernetes Service proxy. Revoking it cancels the provider’s requests and clears affected views. The Kubernetes Metrics API remains independent. |
| `storage.draft` | Each editor can read and save its own draft and language on this device. Turning this off opens a separate temporary draft. Switching back restores the saved one. Leaving the page discards temporary text. |
| `clipboard.write` | The editor’s **Copy** button can write the current text to the clipboard. Ordinary editor shortcuts remain available. |
| `workload.labels` | Issue Detector can check the declared label on the selected workload type during a scan. Revoking access removes the rule from the scanner. |
| `wasm.execute` | Allows the installed version of a WebAssembly tool to process the text you submit with **Run**. Leaving its page discards input and output. |
| `timeline.logs` | Flow Timeline can request pod error logs. Revoking this hides log entries from existing results and keeps event analysis available. |
| `browser.sendText` | Enables the **Clipboard → Send to Browser** command. Revoking this clears unsent text. The remote browser’s own clipboard and keyboard controls are separate. |
| `helm.releases.write` | Allows Helm upgrade, rollback, uninstall and forced status changes. The Go bridge checks each call. Inspection, previews, chart sources and registry management remain available. |
| `pod.files.download` | Save a file, folder archive or multi-file archive on the desktop. |
| `pod.files.write` | Create folders and delete files or directories in the pod. On desktop, upload files and folders. |
| `pod.files.helper` | Check for file tools and use or add an ephemeral helper for the selected container. |
| `ingress.forward.start` | Start legacy or wildcard forwarding and refresh legacy hostnames. This may open ports, create tunnels and change local DNS or hosts entries. |

The Go bridge checks activation before starting plugin operations. Requests already in progress can finish unless the plugin supports cancellation. These controls apply to the named features. Shared Kubernetes views, AI and MCP tools, shell commands and Kubernetes RBAC remain independent.

## Server and desktop policy

Server operators configure bundled plugins at startup. Browser clients can inspect settings. Only the desktop can manage local files, use Companion or save plugin changes. The server skips local plugin discovery.

Set `KUBIKLES_DISABLE_PLUGINS=ai,helm` or `KUBIKLES_DISABLE_PLUGINS=all` to override saved choices without changing them. If the preferences file is unreadable, plugins stay inactive until you repair it and restart.

Local IDs use the prefix `local:` followed by the lowercase file ID. For example, `KUBIKLES_DISABLE_PLUGINS=local:incident-notes,local:usr-team-001,local:resource-name` disables all three examples. Local preferences include a revision fingerprint. Manage them through Settings.

Kubikles stores preferences in `kubikles/plugins.json` under the operating system's user configuration directory. For example, this configuration disables AI and denies Helm release changes.

```json
{
  "disabled": ["ai"],
  "permissions": {
    "helm": { "helm.releases.write": false }
  }
}
```

## How to add a bundled plugin

The [Go catalog](../internal/app/plugins.go) owns IDs, optional permission defaults, availability and service lifetime. The [UI catalog](../frontend/src/plugins/catalog.ts) binds each bundled ID to a trusted module or a data-only manifest. Both ship with the application. [Local file validation](../internal/app/local_plugin_manifest.go) is independent of file selection. Any future source should pass its bytes through the same review, compatibility check and permission controls.

### Prefer a manifest when an existing renderer fits

The [manifest validator](../frontend/src/plugins/manifest.tsx) accepts a stable ID, an inclusive API range and one contribution. The catalog fixes the permitted contribution kind. The UI checks the ID and the bridge API version against its own support and the declared range before loading the renderer. The current wire version is 1. An invalid or incompatible entry gets an error in Settings and contributes no UI.

- [Scratch Pad](../frontend/src/plugins/scratchpad/manifest.json) selects a text editor and an ordered subset of known languages. Each optional capability requires both a request in the manifest and a grant from the host. The host derives storage keys from the registered ID.
- [Certificate Viewer](../frontend/src/plugins/cert-viewer/manifest.json) selects a certificate display. The host extracts complete PEM certificate blocks and excludes adjacent private keys, unrelated text and binary entries.

These bundled manifests contain no executable code. They cannot supply URLs, import paths, regular expressions, storage keys or bridge methods. Adding a new renderer requires a reviewed host change. Trusted Go and React code runs with application privileges. The UI error boundaries contain rendering failures. The desktop interprets [external WebAssembly tools](#build-a-webassembly-text-tool) separately from the UI.

### Use a trusted module for custom behavior

- Register a startup hook for a service whose listeners or sessions must stay fixed for the process lifetime. App-wide React providers and configuration sections also require startup activation.
- A plugin without a startup hook can switch live. Use a short `switchLive` callback for a replaceable client. The host serializes it with preference updates. Borrow clients under the lock and release the lock before doing work, as in [Helm](../internal/app/app_helm.go).
- For a self-contained diagnostic tool, register the page in [diagnostics.tsx](../frontend/src/plugins/diagnostics.tsx) and bind it in the UI catalog. The host checks ownership before rendering a page. Use `usePluginPages().available(id)` for its shortcuts.
- If a feature needs state across page changes, set `keepPagesMounted` and use `isVisible` to render the visible content only. [Issue Detector](../frontend/src/plugins/issue-detector.tsx) keeps its provider inside the page. The first visit mounts it and disabling unmounts it.
- Use a nonblocking `canDisable` check if hiding the controls could strand a running session. [Embedded Browser](../internal/app/app_embeddedbrowser.go) checks before a preference is written. Its session lock also covers the activation check at startup.
- Keep page metadata in the menu registry while disabled. Mark dependent tabs and confirmations with `pluginId` so disabling closes them across contexts.
- A trusted module can contribute a [pod file tab](../frontend/src/plugins/pod-files.ts) or [ingress controls and a cross-cluster page](../frontend/src/plugins/ingress-forwarding.ts). Only mark pages `offlinePages` if they can still work without the selected cluster. Keep feature hooks inside the contribution so disabling unmounts its listeners.
- Enforce privileged operations at the bridge and reflect denials in the UI. Test direct calls, saved preferences, inactive pages and malformed manifests. Run `npm run test:plugins:e2e` in `frontend` with Playwright Chromium installed to exercise the UI against a simulated desktop bridge. To exercise the compressed production assets with the same bridge, first run `npm run build`, then `KUBIKLES_E2E_BUILT=1 npm run test:plugins:e2e`. This uses the local Go asset handler and does not connect to a cluster.
