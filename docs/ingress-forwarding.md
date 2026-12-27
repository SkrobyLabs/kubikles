# Wildcard ingress forwarding

The macOS and Windows desktop apps can route dedicated domains to ingress
controllers in several clusters at once. See the [feature overview](features/forwarding.md)
for a short introduction. Kubikles implements the routing directly.

**Ingress Forwarding** is a bundled [plugin](plugins.md#ingress-forwarding). Its **Start forwarding** permission controls new sessions and legacy hostname refreshes. You can still stop sessions and retry cleanup when the permission is off. Finish cleanup before disabling the plugin. Saved profiles remain stopped when you re-enable it.

## Desktop workflow

Open **Network → Ingress Forwards**, or use **Manage ingress forwards** in
**Network → Ingresses**, then choose **Add ingress forward**. New profiles use
the selected kubeconfig context as their label and automatically discover the
controller service, service ports, and domain suffixes. Selecting another known
context repeats discovery without switching the app's selected cluster.
**Discover controller and domains** refreshes the suggestions. If several
controllers are available, check the suggested service and choose another
from the list if needed. This fills the namespace, service and ports together.
Choose **Edit service and ports** to inspect or override a detected service.
The fields open automatically when discovery has no matching service.
Discovery preserves manual edits and saved profiles.

Enter dedicated environment suffixes, for example `dev.example.com`.
`*.dev.example.com` is accepted as equivalent input. The suffix itself and all
descendants are covered; this is a local routing zone, not a Kubernetes wildcard
Ingress rule. Discovery uses explicit wildcard ingress hosts and shared immediate
parents of multiple distinct hostnames below the registrable domain. For example,
`a.dev.example.com` and `b.dev.example.com` suggest `dev.example.com`;
`app.example.com` and `api.example.com` do not infer all of `example.com`.
Uncovered individual hosts remain individual entries, and redundant suffixes are
removed. When one suffix covers a majority of distinct hosts (at least two),
the dialog prefills only that suffix. Otherwise it prefills all suggestions.
Select a suggestion to add or remove it. Expand the host count to check
included and uncovered names, including names from TLS rules.
Domain discovery still works when the cluster denies access to Services.
Review the prefilled suffixes before saving. Manual configuration remains
available if discovery fails or the cluster has no ingresses.

**Save forward** stores a stopped profile. Enter or Ctrl+S (Cmd+S on macOS)
from a text field also saves without starting. Use **Save and start** to do both
or choose **Start** later. A new `reports.dev.example.com` ingress requires
no refresh or local configuration update. Its ingress rule, controller, and TLS
certificate must be valid in the cluster. HTTP or HTTPS service port `0` disables
that protocol for the profile; at least one must be enabled.

The first version opens shared listeners on ports 80 and 443. Both ports must be
free, even if only one protocol is used by a profile. Before publishing DNS,
startup checks that IPv4 loopback connections reach these listeners in the
current Kubikles process. A successful bind alone cannot detect an old port
redirect. These probes send no application requests.

A controller's exposed Service port is resolved to the selected ready pod's
numeric or named targetPort. Reconnect attempts resolve the service again.
Running confirms local listener reachability and tunnel readiness; the cluster's
ingress rules, target applications, and browser DNS settings can still affect
individual requests.

The profile list defaults to all clusters. Search by label, context, service or
domain. The cluster filter also sets the initial context for a new profile.
Saving brings the profile into view and preserves filters that match it.
Overlap checks include running forwards hidden by the filter. Stop cancels that profile's tunnels
and removes its DNS/routing ownership, preserving other profiles. Remove also
deletes its saved configuration. DNS cleanup failure remains visible and can be
retried; the app must not forget resources it failed to remove.

Profiles are persisted but do not start automatically. The global manager is
usable even if the selected cluster is disconnected. Configuration and actions
use profile IDs and stored contexts, never the current context implicitly.

## Data path and ownership

```mermaid
flowchart LR
    DNS["OS domain-specific DNS routing"] --> LocalDNS["Kubikles DNS"]
    LocalDNS --> Loopback["127.0.0.1"]
    Browser["Browser / local client"] --> Router["HTTP Host / TLS SNI router"]
    Router --> A["Context A tunnel"]
    Router --> B["Context B tunnel"]
    A --> CA["Cluster A ingress"]
    B --> CB["Cluster B ingress"]
```

The portable router serves DNS over UDP and TCP. It synthesizes IPv4 loopback
answers for configured suffixes, gives no IPv6 answer, and refuses unrelated
names. HTTP uses the original Host header for each request; HTTPS inspects the
initial TLS handshake and relays encrypted bytes to the selected tunnel. No
Kubikles certificate authority or certificate replacement is involved.

Profiles own their child tunnels. Those runtime allocations are not persisted or
independently editable through ordinary port-forward APIs. The network manager
reconciles the aggregate routes of all active profiles. Concurrent lifecycle
operations must not resurrect a stopped profile or remove another profile's DNS.

The implementation has three boundaries:

- `pkg/ingressproxy`: portable domain validation, DNS and HTTP/TLS routing.
- `pkg/ingressnet`: listener lifecycle and platform resolver ownership.
- `ingressprofiles.go`: saved configuration, context-bound child tunnels,
  readiness, reconnection status, rollback, and events.

Before forwarding an HTTP request or opening a backend connection, the router
checks that the owning child tunnel is running on that port. A reconnecting or
failed tunnel rejects traffic while keeping its DNS ownership, so recovery does
not require another resolver update or administrator prompt.

The UI/API contract is shared across platforms. Generated desktop bindings,
server dispatch, and the frontend adapter must be regenerated or updated when
exposed methods change. Wildcard routing requires the macOS or Windows desktop
app because DNS must be configured on the computer running the browser.

## macOS integration

Owned files in `/etc/resolver/<suffix>` point at the running local DNS server's
port. A marker containing the user's UID identifies ownership. Files owned by
another user/application, symlinks, and unexpected concurrent modifications are
conflicts. Existing files are checked before mutation; failed transactions
attempt to restore completed changes. A per-user process lock prevents multiple
Kubikles instances from changing the same resolver configuration concurrently.

The app requests authorization using macOS's native administrator dialog only
when resolver changes are needed. The privileged operation receives a fully
quoted, self-contained command and uses a clean environment. Kubernetes clients,
credential plugins, proxying, and DNS serving remain in the user process.

macOS permits unprivileged low-port binds to wildcard addresses. The router uses
this behavior for 80/443 and rejects non-loopback peers before parsing HTTP or
TLS. It must never relay a LAN client's traffic. This choice avoids manipulating
global PF rules or installing a privileged network daemon. The underlying rule
is visible in Apple's
[IPv4 socket implementation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/netinet/in_pcb.c)
and [IPv6 socket implementation](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/netinet6/in6_pcb.c).

Normal Stop/shutdown removes owned resolver files. After a crash, the files can
remain and prevent resolution of forwarded suffixes until recovered. Restart
Kubikles and choose **Reset local DNS** while no profiles are running, or start a
profile to reconcile the owned configuration. Cleanup may request authorization.
If authorization is cancelled, retry cleanup. DNS/client caches can retain
answers briefly; the DNS service uses a short TTL.

The old hosts/PF-based ingress path and wildcard forwarding must not run at the
same time. Stop legacy forwarding before starting wildcard profiles. Resolver
cleanup for the new feature deliberately does not remove legacy hosts entries
or disable PF globally.

Before upgrading from the legacy path, stop it and allow its cleanup to finish.
An earlier crash or cancelled cleanup can leave PF redirects intercepting ports
80/443 even when those ports appear free. Reset local DNS repairs only the new
resolver files; migrating or repairing legacy PF rules is not automated in this
version. Inspect the existing rules before changing them, particularly on a
machine with VPN or other firewall configuration.

### Diagnosing a browser connection failure

While the profile is running, compare the system DNS path with a request forced
to the local listener. Replace the example hostname with an ingress hostname
covered by the profile:

```sh
ingress_host=app.dev.example.com
dscacheutil -q host -a name "$ingress_host"
lsof -nP -iTCP:443 -sTCP:LISTEN
curl --noproxy '*' -ksS -o /dev/null -w 'HTTP %{http_code}, remote %{remote_ip}:%{remote_port}\n' --connect-timeout 5 --max-time 10 "https://$ingress_host"
curl --noproxy '*' -ksS -o /dev/null -w 'HTTP %{http_code}, remote %{remote_ip}:%{remote_port}\n' --connect-timeout 5 --max-time 10 --resolve "$ingress_host:443:127.0.0.1" "https://$ingress_host"
```

These requests bypass configured HTTP proxies and skip certificate verification
for diagnosis. A successful response does not establish certificate validity.
If only the forced request works, inspect DNS resolution and competing resolver
settings. If both work but the browser fails, inspect its DNS/proxy configuration
and cached connections. If the forced request is refused despite Kubikles
listening on 443, inspect legacy PF redirects or other local network rules.
If TCP connects but TLS fails, investigate the controller tunnel and TLS/SNI
handling instead. Reset local DNS does not repair PF rules or browser settings.

## Boundaries to preserve

- Explicit suffixes route all matching names, not just current ingress resources.
  Namespace discovery filters are not access restrictions.
- Active profiles cannot claim equal or overlapping suffixes. The first version
  rejects ambiguity instead of defining override precedence.
- HTTPS requires readable SNI. Encrypted ClientHello, missing SNI, QUIC/HTTP/3,
  and non-HTTP protocols are outside this initial forwarding path.
- Cluster certificates must have disjoint hostname coverage for reliable shared-IP
  HTTP/2 routing. Browsers can reuse a TLS connection across names covered by the
  same certificate; the SNI router cannot inspect encrypted request authorities.
  See [RFC 9113 connection reuse](https://www.rfc-editor.org/rfc/rfc9113.html#section-9.1.1).
  Per-cluster loopback destinations are a future alternative for overlapping
  certificate deployments.
- Applications forcing their own DNS/DoH resolver can bypass OS split DNS.
  Test with the actual browser as well as the system resolver.
- DNS/VPN policies or another listener can conflict. Report the exact conflict;
  do not replace other applications' configuration.
- Child listeners are recreated by client-go during reconnects. Readiness checks
  close the sustained gap while reconnecting, but listener teardown precedes its
  status notification. Retaining local listeners across reconnects, or dialing
  Kubernetes streams directly, is a follow-up for eliminating that brief port
  ownership race completely.

## Windows integration

Start Kubikles normally. Windows PowerShell and its built-in DnsClient module
are required. The app binds **127.0.0.1** on UDP/TCP 53 and TCP 80/443. If a
local DNS service or web server already owns a port, resolve that conflict
before starting. LAN access and a Windows Firewall exception are unnecessary.

For each suffix, Kubikles requests a local [Name Resolution Policy Table rule](https://learn.microsoft.com/en-us/windows-server/networking/dns/name-resolution-policy-table)
for both the exact name and its descendants. These rules affect the entire PC.
The app checks local rules and [effective policy](https://learn.microsoft.com/en-us/powershell/module/dnsclient/get-dnsclientnrptpolicy)
for conflicts, including VPN rules. Windows domain Group Policy can override
local rules. If a new rule fails to take effect, setup rolls back the changes.
Ask your administrator about conflicting managed policy before retrying.

DNS changes prompt for administrator approval. Managed PCs can also require
approval to read the existing policy. An embedded PowerShell
transaction repeats the checks after approval, [adds rules](https://learn.microsoft.com/en-us/powershell/module/dnsclient/add-dnsclientnrptrule)
with the initiating account's SID and [removes rules](https://learn.microsoft.com/en-us/powershell/module/dnsclient/remove-dnsclientnrptrule)
by their returned IDs after rechecking ownership, namespaces and server.
Rules with [DNSSEC, DirectAccess or IPsec settings](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/dnsclientpsprov/dnsclientnrptrule)
enabled outside Kubikles need administrator review before cleanup. A
machine-wide lock prevents two app instances from claiming the same DNS
listener. Kubernetes authentication and traffic stay in the desktop process.

If you cancel approval while stopping, choose **Retry cleanup**. After a crash,
reopen Kubikles with the same Windows account and use **Reset local DNS** while
all forwards are stopped. Starting a profile also reconciles stale owned rules.
If a rule was modified outside Kubikles, review it with your administrator.

### Diagnosing Windows DNS and port conflicts

Run these read-only checks in PowerShell with a covered host. Use the Windows
DNS client and the actual browser, since a query to a specific DNS server
can bypass policy. For IPv4, expect `127.0.0.1` for both the suffix and a
matching ingress hostname. A valid cluster certificate is still required.

```powershell
Get-NetTCPConnection -State Listen -LocalPort 53,80,443 | Select-Object LocalAddress,LocalPort,OwningProcess
Get-NetUDPEndpoint -LocalPort 53 | Select-Object LocalAddress,LocalPort,OwningProcess
Get-DnsClientNrptRule | Select-Object Name,DisplayName,Namespace,NameServers,Comment
Get-DnsClientNrptPolicy -Effective | Select-Object Namespace,NameServers
Resolve-DnsName dev.example.com -Type A -DnsOnly
Resolve-DnsName app.dev.example.com -Type A -DnsOnly
curl.exe --noproxy "*" --connect-timeout 5 --max-time 10 https://app.dev.example.com/
```

The Windows build job exercises the resolver against in-memory DnsClient
cmdlets. For a live integration test, use an isolated, disposable Windows host
with no existing Kubikles rules and free ports. In an elevated PowerShell
session, the following test temporarily creates a random `.test` rule, checks
system resolution of its apex and a nested host, then checks removal.

```powershell
$env:KUBIKLES_TEST_WINDOWS_NRPT = '1'
try { go test -count=1 -run '^TestWindowsSystemDNS$' ./pkg/ingressnet }
finally { Remove-Item Env:KUBIKLES_TEST_WINDOWS_NRPT }
```

## Linux follow-up

Detect the resolver actually used by applications. The presence of a binary or
installed package is insufficient.

| Active resolver | Intended integration |
| --- | --- |
| systemd-resolved 258+ | Owned runtime DNS delegate files under `/run/systemd/dns-delegate.d/`, scoped to the selected domains and not the default DNS route. |
| Older systemd-resolved | Domain routing on an owned eligible virtual/dummy interface; verify interface state and DNS-server reachability. Do not attach DNS configuration to `lo`, which resolved rejects. |
| NetworkManager already using dnsmasq | Owned conditional-forwarding configuration, with explicit reload and ownership tracking. Account for loopback-answer rebinding protection. |
| Other/plain resolv.conf arrangements | A separately designed adapter or documented setup requirement. Do not silently replace the system resolver. |

Use high ports for the user DNS/proxy processes when possible. Exposing 80/443
requires a scoped helper, socket activation, or precisely owned redirect rules.
Avoid granting broad capabilities to the entire GUI, loading a global firewall
ruleset, or resetting another application's interface DNS.

For resolved, capability-gate DNS delegates and custom-port support. Older
per-link implementations must own their interface before using `RevertLink`.
For dnsmasq, ordinary SIGHUP does not reread its full configuration; use the
appropriate NetworkManager reload and account for its brief DNS interruption.
Retain the same rollback and cleanup-pending behavior as macOS.

Primary references:
[systemd DNS delegates](https://www.freedesktop.org/software/systemd/man/258/systemd.dns-delegate.html),
[resolvectl route-only domains and custom ports](https://www.freedesktop.org/software/systemd/man/latest/resolvectl.html),
[NetworkManager DNS backends](https://networkmanager.dev/docs/api/latest/NetworkManager.conf.html),
[dnsmasq configuration](https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html).

## Validation

Automated tests should cover suffix boundaries and conflicts, DNS over UDP/TCP,
real TLS passthrough, original HTTP Host preservation, active-connection cleanup,
two-profile isolation, context independence, cancellation during startup,
targetPort resolution, persistence, failed DNS transactions, and local listener
probes that reject both connection refusal and diversion to another process.

Before release, run on macOS and Windows with real clusters.

1. Start two profiles with separate domain/certificate coverage. Access HTTP and
   HTTPS in both clusters; verify the certificate remains the cluster's.
2. Add a matching ingress after starting. Access its hostname without refreshing
   Kubikles. Exercise WebSockets and HTTP/2 with the actual browser.
3. Switch to an unrelated disconnected context. Stop/remove either profile from
   the global manager and verify the other still works.
4. Replace an ingress-controller pod and verify recovery and accurate status.
5. Cancel the administrator dialog during setup/cleanup. Check rollback,
   retained error state, and successful retry.
6. Force-quit and recover with Reset local DNS. Verify unrelated resolver files
   and system networking remain unchanged.
7. Test occupied ports, an existing foreign resolver, a second app instance,
   VPN/browser DNS interactions, and rejection of a connection from another
   machine on the LAN.

Cross-compilation and mock tests cannot verify native elevation, system DNS or
browser behavior. On Windows, also test a cancelled UAC prompt, a managed VPN
policy, an occupied UDP or TCP port 53, and a second signed-in Windows account.
