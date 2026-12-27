# Structured logs in Kubikles

[Open the offline comparison](structured-logs.html) · [Existing container logs design](kubikles-review.html#logs/F)

**Recommendation** — Add **Columns** beside **Raw** in the existing log viewer. Keep the same stream, selection, history and search when switching views. Offer Columns when a small sample contains structured records. Let the operator choose when to switch and remember that choice. A startup banner or a single JSON line arriving mid-stream should never change the layout.

## What should occupy the row?

Start with **Time · Level · Message · Source** for a service that emits these fields. Respect the existing timestamp preference. For a merged stream, include the pod and container that vary. Show service once above the list when it is constant. Keep the schema version and environment in Details. An application's environment label can differ from the connected Kubernetes context.

| Field | Compact display | Full detail |
| --- | --- | --- |
| Time | Kubernetes time to milliseconds, with zone indicated once | Exact Kubernetes timestamp and separate application timestamp. Let users substitute **App time** without changing stream order or pagination. |
| Level | Colored text, readable with color disabled | Original value, including unknown and numeric levels |
| Message | Decoded text, including escaped quotes and plus signs | Complete multiline message and exception |
| Source | Shortest distinguishing suffix, e.g. `Orders.RequestHandler` and `Payments.RequestHandler` | Full logger path. Keep pod, container and internal fetch markers separate. |
| IDs and nested fields | Opt in to `correlation_id`, `trace_id`, `request.status` and other paths. Show both ends of long IDs. | Full value for copy and exact filtering. Preserve strings such as `"001"`. |

**Message gets the remaining width wherever it is placed.** The header and every row share one grid. Give metadata columns stable, adjustable widths. Use a flexible Message column with a readable minimum of about 32 characters. Keep it movable and always visible so a plain-text error still has a home. Never measure widths again on each append.

- **Compact** keeps one line with an ellipsis. **Wrap** allows up to three lines within Message. Later columns start on the first line. A long unbroken token breaks within the cell.
- **Inspect** opens a full-width pane below the list. Keep it tied to the selected event while new lines arrive. A user reading history should stay on that event. Keep the original payload a click away.
- When the chosen widths exceed the pane, scroll the header and rows together horizontally. **Stacked** is the alternative worth testing in narrow panes. It trades vertical density for a full-width message under the metadata. Keep it opt-in.

## Field discovery and memory

- Search the Fields menu by name and show coverage over the sampled records. Let users promote a field directly from Details. New keys join the menu without shifting the table. Keep selected fields in position through sparse batches. Distinguish absent values from `null`, `false`, `0` and the empty string.
- Store a versioned, ordered list of chosen field paths with visibility, explicit widths, wrap and view mode locally. Hiding a chosen field retains its position. Unknown keys start hidden. Persist only layout preferences. Avoid saving discovered values, log lines or searches.
- Start with a default per Kubernetes context, using the [tab's original context](../frontend/src/components/shared/log-viewer/LogViewer.tsx#L220). Context aliases can point to the same cluster. To share preferences across aliases, use a [verified cluster identity](../pkg/k8s/identity.go#L36) when already available. Avoid a cluster request just to render logs.
- Let a namespace and stable workload optionally override that default. Avoid replica names and rollout hashes. A workload reset returns to the context layout. Keep a separate reset for the context. The demo starts with a customized layout in **prod-eu** and a simpler one in **staging**.

## Which formats?

1. **Ship JSON objects per line first.** Recognize common aliases such as `message` and `msg`, or `level` and `severity`. Offer nested scalar paths. Keep a literal key named `request.status` distinct from nested `request` → `status`. Leave arrays and deep objects in Details. If there is no usable message, show the original payload.
2. **Try logfmt next.** Quoted key/value output can use the same fields. Require a complete parse. A sentence containing `id=42` should remain readable. Keep plain text, ANSI output, partial JSON, stack-trace continuations and unsupported formats in their original positions. Avoid guessing how to join lines from different containers.
3. **Defer free-form extraction.** Add an explicit access-log or klog parser only when representative samples justify one. Prefer a per-field **Filter to this value** action for correlation IDs before adding a query language.

## Production integration

| Existing behavior | Change to make |
| --- | --- |
| [Line parsing](../frontend/src/components/shared/log-viewer/logUtils.ts#L57) separates the Kubernetes timestamp. [LogLine](../frontend/src/components/shared/log-viewer/LogLine.tsx#L33) handles merged prefixes. | Split known prefixes once, only in merged mode, before decoding. Keep the input unchanged. Use the same derived record for the live tab and the [multi-pod snapshot](../frontend/src/features/diagnostics/MultiLogViewer.tsx). |
| The [live buffer](../frontend/src/components/shared/log-viewer/logBuffer.ts#L15) targets 50,000 lines. Explicit history loads can exceed this. | Keep the [virtual list](../frontend/src/components/shared/log-viewer/LogViewer.tsx#L1288). Cache parsing by entry identity, bound discovery by line size, depth and distinct keys, and process new batches incrementally. Reuse [column controls](../frontend/src/components/shared/ResourceListHeader.tsx#L49) without importing resource sorting. |
| [Search](../frontend/src/components/shared/log-viewer/useLogSearch.ts#L31) scans ANSI-stripped content. | Match the original and decoded text, including hidden fields. Count each event once. Reveal where a hidden or clipped match occurred. Keep regex, filter-only and before/after context behavior. |
| [Copy](../frontend/src/components/shared/log-viewer/LogViewer.tsx#L555) reconstructs text from offsets into a single content span. [Download visible logs](../frontend/src/components/shared/log-viewer/LogViewer.tsx#L755) uses the loaded buffer. | Use record, field and character offsets for selected text. Provide explicit **Copy original**. Label the existing download **Loaded logs**. Keep complete log and bundle downloads intact. A filtered table export should be a separate action. Hiding a column does not redact data. |

## Try it

Open **checkout**, turn on Wrap and inspect the timeout. Move Message past Source and back. Search for `shard-03` and promote the matching field. Append a sample and check that the new fields stay out of the header. Try a workload override, then change context and return. **Paste logs** accepts small local samples without saving their content or layout.

The demo uses fictional records and a small in-memory list. Before shipping, test a busy live stream, polling, previous logs, prepending history, trimming while inspecting, selection across recycled rows, hidden tabs and follow behavior through width changes. Verify that a row leaving the buffer cannot silently retarget the inspector to another event.
