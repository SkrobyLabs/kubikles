# Kubikles Links

## What it does

A Kubikles link is a line of text that points at a place in Kubikles: a context, a list view, a
row in a list, or a tab (details, YAML, logs, shell, files, dependencies). Send it in chat or a
ticket. A colleague copies it, clicks the wand next to "Context", and their Kubikles goes to the
same place in the same cluster.

A link looks like `KUBIKLES_LINK_PodLogs_3fK9...Qz_END`. It has only letters, digits and `_`, so
a double-click selects all of it, and chat tools do not turn it into a URL or change it.

## Copy a link

- Point at something and press Cmd+Shift+L (Ctrl+Shift+L on Windows and Linux). The element
  shimmers and a notice says what the link holds.
- What you point at decides the link: a row links that object in its list, a list links the
  view with its sort, a bottom tab links that tab, the context selector links the context, a
  sidebar item links that view. Anywhere else, the link is the current view.
- After keyboard navigation (Tab, arrow keys), the focused element counts, not the pointer.
- The shortcut does nothing while a dialog is open, or while you type in an editor or a terminal.
- Other ways: the command palette ("Copy Kubikles Link"), and on macOS the Link menu.

## Open a link

- Copy the link, then hover the wand next to "Context". It glows when the clipboard holds a
  link, and its tooltip says where the link goes. A cross shows a damaged or incomplete link.
- Click the wand. Kubikles reads the clipboard again at the click, so it opens what the
  clipboard holds then.
- Other ways: the command palette ("Open Kubikles Link from Clipboard"), and on macOS the Link
  menu.
- A notice shows the progress and has a Cancel button. When the link is open, the notice can
  take you back to where you were ("Go back").
- A link to a shell or a file browser opens the tab but does not connect. Click Connect in the
  tab to start it. A link cannot start a shell in a container by itself.

## How Kubikles finds the cluster

Context names differ from person to person, so a link names the cluster by its identity:

- a digest of the API server URL,
- a digest of the kubeconfig cluster name,
- the UID of the `kube-system` namespace (the cluster ID).

The digests are one-way: the link does not hold the server URL or the cluster name. The receiver
computes the same digests for its own contexts and compares them. The cluster ID confirms the
match. A context whose cluster ID differs is never used.

- Strong evidence: the same server digest for a public address, or the same cluster name when
  a cloud provider makes that name unique (an EKS cluster ARN, a GKE `gke_...` name).
- Weak evidence: a private or local address (RFC 1918, loopback), any other cluster name, the
  context name. These can fit many clusters, so such a match opens the link only when the
  cluster ID confirms it.
- When no context matches, Kubikles asks the other contexts for their cluster ID. It does not
  start a login for this: contexts that log in through a plugin (exec or auth-provider) are not
  asked.
- The link holds the context name of the sender too, for the notices. A context name that holds
  a cloud account or project (`arn:aws:eks:...`, `gke_...`) is left out.

## What a link never holds

- Object content: no YAML, no Secret data, no ConfigMap values, no logs, no terminal text.
- The server URL, the kubeconfig cluster name, user names, tokens or certificates.
- Search text and column filters (they can hold anything you typed).

Every field is checked against the rule for its kind on write and on read. A field that fails is
left out, and the copy notice names it. The format is specified in
[kubikles-link-format.md](kubikles-link-format.md).

## Notable constraints

- The cluster ID needs read access to the `kube-system` namespace. Without it the link has no
  cluster ID, and only a strong match (see above) opens it. A cluster on a private address whose
  users cannot read `kube-system` cannot be found from a link.
- Not linked: the shell working directory, Helm releases, the topology view, all-pods logs tabs,
  and the debug cluster of development builds.
- Timeouts: 45 seconds to connect to the context, 45 seconds to find the row in the list,
  10 seconds for the view to offer the action, 2 minutes in all.
- macOS 26 and later can show a system alert when Kubikles reads text that another app copied.
  So that a hover never causes the alert, the wand reads the clipboard on hover only after a
  click read worked once.
- Linux: Kubikles writes both the clipboard and the primary selection. The system does not report
  a failed write, so a failed copy can look like a copy that worked.
- Server mode (Kubikles in a browser):
  - The browser allows clipboard access only on HTTPS or localhost. Over plain HTTP the wand cannot
    read the clipboard: paste the link into the Kubikles window (Cmd+V or Ctrl+V) instead.
  - Hover checks need the clipboard-read permission. Without it, a click reads the clipboard.
  - Opening a link switches the context for every browser that is connected to the same server.
  - In an iframe, the parent page must allow clipboard access (`allow="clipboard-read;
    clipboard-write"`).

[Code entry point](../../frontend/src/components/links/LinkController.tsx)
