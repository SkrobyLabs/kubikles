<!-- solution-docs:begin feature-metrics -->
# Metrics & Monitoring

Use **Metrics → Overview** to see current CPU and memory usage alongside requests, commitments and capacity. Open **Metrics** on a pod, controller, namespace or node to see when its usage changed. The **Diagnostics** tab on a node adds memory pressure, allocation, contributors and lifecycle events. Kubikles reads retained samples from the cluster’s monitoring system and keeps no separate time-series database.

## Read the meters

| View | Default reading | Denominator |
| --- | --- | --- |
| Nodes and node topology | Measured usage | Resources allocatable to workloads on that node |
| Pods | Commitment | Total capacity of the pod’s node |
| Namespaces | Combined pod commitments | Allocatable resources on reporting nodes |
| Overview, live consumption | Measured usage in cores or bytes | Node rows use allocatable resources. Pod rows use total node capacity. |

In **Settings → Appearance → CPU and memory display**, choose **Bar and percentage** (default), **Current value** or **Bar with value below** for resource lists and node topology. Short values always show measured usage, such as `721m` for millicores, `1.8c` for cores or `2.54GB` for memory in decimal units. In the combined view, the percentage still uses the basis above. The Overview distribution chart keeps its separate usage column.

The first band shows usage. A lighter band extends it to the requested amount, and a solid end mark shows any further commitment. Hover over a reading or focus it with the keyboard to see amounts, percentages, the capacity basis and the source when available. Press **Esc** to dismiss the breakdown. An asterisk marks a commitment that exceeds the denominator. The displayed usage on a node can still be low. In **Pods**, sorting CPU or memory ranks commitment. Numeric filters compare measured usage.

For each pod, Kubikles takes the larger of usage and the effective request separately for CPU and memory. Each node’s committed amount is the sum of its pods’ commitments or measured node usage, whichever is larger. Requests provide a fallback when individual usage is unavailable. Open a node and expand **Committed** to check the calculation. In **Resident pods**, choose **CPU** or **Memory** and **Requests** or **Usage** to see which pods contribute most.

## Choose sources for a context

**Metrics → Settings** shows the current Kubernetes context, the live source and the history source. Each selection is independent. You can keep the Kubernetes Metrics API for live numbers while using Prometheus or VictoriaMetrics for history.

![Example context with the Kubernetes Metrics API for live data and VictoriaMetrics tenant 0 for history.](../images/metrics-sources.png)

| Selection | How Auto decides |
|---|---|
| Live CPU and memory | Tries the Kubernetes Metrics API first. If it cannot provide data, Auto looks for a verified provider with fresh CPU and memory samples. An instant-only source can qualify. |
| History | Looks for a provider that supports range queries and has CPU and memory series. A cluster with only the Kubernetes Metrics API can still show live usage. |

Auto rechecks the previous source when available. If the choice is ambiguous, select **Live only**, **History only** or **Live and history** beside a verified Service and choose **Use for this context**. **Use Auto** clears that choice. An explicit choice takes precedence over the default live source. If it fails, the selection and the reason stay visible. Kubikles asks for confirmation before reusing a context name that now points to a different cluster.

## Connect a monitoring Service

1. Review the provider permissions. Prometheus discovery starts on. Choose **Enable VictoriaMetrics discovery** if you want Kubikles to look for VictoriaMetrics Services. **Rescan** refreshes the inventory and checks the results.
2. To use a known Service without listing everything, choose **Enter Service manually**. Select the provider and enter its namespace, Service name and port.
3. For a VictoriaMetrics cluster, use the query Service (`vmselect`) and enter the numeric tenant account ID. Enter `0` only when that is your account. Kubikles never guesses the tenant. Single-node VictoriaMetrics needs no tenant.
4. Review the route and choose **Test**. Check the instant and range results, sample time and any warnings before choosing **Use for this context**. A successful test alone leaves the existing selections intact.

The [bundled provider permissions](../plugins.md#permissions) control discovery and queries separately. Changing a grant affects that plugin across contexts. Browser users see the server’s choices. On desktop, **Open Prometheus UI via port-forward** is a separate action that opens a browser. Discovery and chart requests do not start forwards.

## When values are missing

- **Access denied** can mean the operator lacks Service listing or proxy permissions. A known Service can work without a list grant. A disabled provider or query permission is shown separately.
- **Unreachable** means the Kubernetes API cannot reach the Service. Check its port, ready endpoints and permitted network path. Ready pods alone do not establish connectivity from the API server.
- **Missing or stale samples** mean the endpoint may answer a test without providing current usage. Check the collection interval, workload series and time range. A missing measurement is different from a measured zero. Node totals based only on containers can omit host processes.
- **Range unavailable** means an endpoint may still serve live data. Check retention and range access, or choose another history source.

[Metrics code entry point](../../frontend/src/features/cluster/metrics/)

_Generated by solution-docs against commit `cf65d9b9` on 2026-12-27._
<!-- solution-docs:end feature-metrics -->

## Compare historical readings

1. Open a resource and select **Metrics**. Choose a time range. Pod history keeps the individual containers visible below the combined readings when more than one is reported.
2. Leave **Both** selected to compare CPU and memory. The charts use the same UTC axis even when samples arrive at different intervals. Use the time slider or the previous and next buttons to inspect a timestamp. A missing reading stays empty. Pin the sample to revisit it during the investigation.
3. Point at a chart to see its values and nearby events. Toggle the available guides, such as requests or limits, from the legend. Drag across several samples to zoom the history panels together.
4. Check **Network** for receive and transmit rates. Select **Packets** to include reported drops. A dash means there is no sample at that instant. Use the arrow keys, Home or End on the plot to move between times. The same keys work with running pods, capacity, restarts and namespace pod counts where available.

See the [metrics inventory](../capabilities.md#metrics) for source links and the other monitoring views.
