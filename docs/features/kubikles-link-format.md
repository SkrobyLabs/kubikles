# Kubikles link format, version 1

Status: frozen. Every link already shared depends on this document. Change it only by adding
fields under the rules in "Forward compatibility". The reference code is
`frontend/src/lib/links/codec.ts` (frame, body, field rules) with `base62.ts`, `deflate.ts`,
`crc32.ts` and `kinds.ts` (views, kinds, actions).

## Visible form

```
KUBIKLES_LINK_<label>_<payload>_END
```

- `label`: 1-40 characters `[A-Za-z0-9]`. A hint for people (`PodLogs`, `Deployments`,
  `CertificateList`, `Context`). Decoders ignore it. Writers never put `KUBIKLES` into it.
- `payload`: 8-6000 characters of base62.
- Only `[A-Za-z0-9_]`, so one double-click selects the whole link. `_END` shows when a link was cut.

Label grammar (writer): `Context` for a context link; `<Kind><Action>` for a tab link, with the
Kind trimmed so that the action word stays (`ValidatingWebhookConfiguratiDependencies`); the view
label in PascalCase for a view link (`PVCs`, `MetricsOverview`, `CertificateList`).

## Base62 and framing

Alphabet: `0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz` (digit values 0-61).

The frame bytes are one unsigned big-endian integer, written in base 62, most significant digit
first. A leading zero byte has no digit. So the first frame byte (the version) is never 0, and
the payload never starts with the digit `0`. A decoder refuses a payload that starts with `0`.
Each frame has exactly one payload.

## Frame

```
[version: 1 byte][flags: 1 byte][stored body: n bytes][CRC-32: 4 bytes, big-endian]
```

Invariant for every version: the version byte is first and the CRC-32 (big-endian) is last.

Decoding order:

1. Version. `0`: damaged. Greater than `1`: newer (refuse, ask for an update).
2. Flags. A bit other than bit 0: newer.
3. CRC-32 over version, flags and stored body. Mismatch: damaged.
4. Body (inflate first when flag bit 0 is set), then the field rules.

Flags: bit 0 (`0x01`) means the stored body is raw DEFLATE (RFC 1951). Other bits are reserved.
The writer compresses only when the result is shorter than the raw body. The writer emits one
final block with fixed Huffman codes. The reader accepts stored, fixed and dynamic blocks
(puff.c rules: an incomplete code is allowed only for one code of length 1) and refuses bytes
after the final block.

CRC-32: IEEE 802.3 (polynomial `0xEDB88320` reflected, initial and final value `0xFFFFFFFF`,
the zlib `crc32`). It covers the stored bytes: the compressed bytes when the body is compressed.
It detects damage. It is not a signature.

## Body

A sequence of fields: `[tag: 1 byte][length: varint][value: length bytes]`.

- Varint: unsigned LEB128, at most 2 bytes (values 0-16383), minimal form only.
- Tags appear in strictly ascending order, each at most once. Tag `0` is invalid.
- Tags `0x01`-`0x7F` are optional: a reader skips an unknown one.
- Tags `0x80`-`0xFF` are critical: a reader that does not know one refuses the link as newer.
- Strings are UTF-8, at least 1 byte.

| Tag | Field | Value |
|---|---|---|
| `0x01` | context | string: context name of the sender |
| `0x04` | cluster UID | 16 bytes: kube-system namespace UID (UUID bytes) |
| `0x05` | serverKey | 12 bytes (see "Cluster keys") |
| `0x06` | clusterKey | 12 bytes (see "Cluster keys") |
| `0x0B` | view | string: view id |
| `0x0F` | target | 1 byte, enum (required) |
| `0x10` | namespaces | one or more `[varint length][UTF-8 name]`, filling the field exactly |
| `0x11` | sort | 1 byte direction enum, then the key (UTF-8, at least 1 byte) |
| `0x15` | object namespace | string |
| `0x16` | object name | string |
| `0x17` | object UID | 16 bytes (UUID bytes) |
| `0x1F` | container | string |
| `0x20` | details sub-tab | string |
| `0x21` | action | 1 byte, enum |

There is no kind field: the kind of an object is the kind of the view.

Reserved tag numbers. No field ever uses them again:

| Tag | Was |
|---|---|
| `0x02` | kubeconfig cluster entry name (removed) |
| `0x03` | API server URL (removed) |
| `0x0A` | target with 0-based values (now `0x0F`) |
| `0x0C` | namespaces with a count prefix (now `0x10`) |
| `0x0D` | search text (removed, never reused) |
| `0x0E` | sort with a 0-based direction (now `0x11`) |
| `0x14` | object kind (removed: the view gives it) |
| `0x1E` | action with 0-based values (now `0x21`) |

## Enum values

Value `0` is never used (damaged). An unknown non-zero value comes from a newer Kubikles (newer).

| Field | Values |
|---|---|
| target | `1` context, `2` view, `3` tab |
| action | `1` details, `2` edit, `3` deps, `4` logs, `5` shell, `6` files |
| sort direction | `1` asc, `2` desc |

## Canonical form

A decoder refuses as damaged: a leading `0` digit; a non-minimal varint; a varint longer than
2 bytes; tag `0`; a repeated or out-of-order tag; a truncated field; a fixed field of the wrong
length (UIDs 16 bytes, keys 12 bytes, enums 1 byte, sort at least 2 bytes); an empty string or
list; invalid UTF-8; bytes after the final DEFLATE block; a body without a target.

## Field rules

The writer and the reader apply the same rules (`sanitizeLink`). A value that fails is dropped.

- Display text (context name): Unicode categories Cc, Cf, Cs, Zl and Zp are removed, then the
  text is trimmed; 1-253 code points.
- Object name: the rule the API applies to the kind. Role, ClusterRole, RoleBinding and
  ClusterRoleBinding: 1-253 code points; no whitespace, `/`, `%` or Cc/Cf/Cs/Zl/Zp characters;
  not `.` or `..`. Every other kind, custom resources too: a DNS-1123 subdomain (dot-separated
  DNS labels, 1-253 characters).
- Namespace and container: DNS-1123 label `^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`. The namespace
  selection may also hold `*` (all namespaces). At most 64 names; one invalid name drops the list.
- UIDs: UUID, lower case. Keys: 24 lower-case hex characters.
- Sort key: `^[A-Za-z0-9_.-]{1,64}$`.
- View: an allowed built-in view (`kinds.ts`: the list views of the built-in kinds, and
  `metrics-overview`, `metrics-settings`, `portforwards`, `helmreleases`, `helmrepos`,
  `issue-detector`, `scratchpad`), or `cr:<group>:<version>:<plural>:<Kind>:<true|false>` with
  group a DNS-1123 subdomain (labels 1-63, total 1-253), version and plural DNS-1123 labels, Kind
  `^[A-Za-z][A-Za-z0-9]{0,62}$`. Views that need parameters (diagnostic views, the embedded
  browser) are refused.
- Object: only in a view with a kind. A namespaced view requires the object namespace; a
  cluster-scoped view drops it.
- Namespaces: only for target view and a namespaced view. Sort: only for target view.
- Action: the tabs Kubikles can open for the kind. Details, edit and deps for most built-in
  kinds; logs for Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob; shell for
  Pod and Node; files for Pod. Exceptions: Secret has deps only (a link never opens an editor,
  which shows the values); ConfigMap has edit and deps; IngressClass and
  CustomResourceDefinition have edit only; Node, Namespace, Event and StorageClass have no deps.
  A custom resource view has details and edit.
- Container: only for a Pod with logs, shell or files. Details sub-tab: only for details, from
  the allowlist of the kind (the `TAB_*` ids of the details panels).
- A tab without an object or an allowed action becomes a view link. A view link without a view
  becomes a context link.

## Size limits

- The parser reads the first 64 KiB of the clipboard and decodes at most 16 complete candidates.
- Payload: 8-6000 characters, checked before decoding. 6000 characters hold a frame of at most 4466
  bytes.
- The largest body without namespaces (every field at its limit) is 2243 bytes, a payload of
  3021 characters: a RoleBinding row link with a name of 253 four-byte code points. 64
  namespaces of 63 characters add 4099 bytes; with typical other fields the link still fits.
  When a link would exceed 6000 characters, the writer drops the namespace selection and reports
  it.
- Inflated body: at most 8192 bytes (the largest valid body is 6342 bytes).

## Cluster keys

serverKey and clusterKey are salted SHA-256 digests, truncated to 12 bytes, of the API server
URL and of the kubeconfig cluster entry name. The Go backend computes them. The salt ships in the
open-source client. The keys hide the values from a casual reader of a link. Anyone who can guess
a value can compute its key and confirm the guess. They are not secret.

## A link never contains

Object content (YAML, Secret data, ConfigMap data, logs, terminal text), search text, the API
server URL, the kubeconfig cluster entry name, the kubeconfig credentials (user names, tokens,
certificates), or any field not listed in this document. The context name and object names are
free text within their rules: they hold what their owners typed. The copy side shows the sender
every readable field (`describeLink`) and the fields it dropped (`linkDrops`).

## Clipboard parsing

The parser finds the word `KUBIKLES` (characters from the noise set may separate its letters).
In a bounded window after each marker (up to the next marker) it removes Cc and Cf characters,
`>` quote prefixes at line starts, `-` before a line break, `\` before `_`, and whitespace. Then
it matches the visible form. It returns the first candidate that decodes. Without one it reports
newer, then damaged (`_END` is present), then cut off (`_END` is missing).

## Golden vectors

All use context `prod-eu`. Keys `5c1e9a07d2b84f63a90e1d7c` / `e04b7f2a91c65d38b2f0a7e4`, cluster
UID `3f2c1d4e-5b6a-4c7d-8e9f-0a1b2c3d4e5f`, object UID `a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d`.

| Link | Meaning |
|---|---|
| `KUBIKLES_LINK_Context_WAcbX4evrfbS17n7cxTgT9a_END` | context |
| `KUBIKLES_LINK_Deployments_GQqaNl0Ux3mXHVnWuwhMFDZg15s75IxEezZOpQFv41uAoy5fxmBP5PIshUpguhJzdo8casuz4tLSsrf4XXfQjiYdA_END` | view `deployments`, namespaces `shop`, `payments`, sort `age` desc, row `shop/checkout-api` |
| `KUBIKLES_LINK_PodLogs_4WAFNyDB1htOaydarGMHCUcwDe2hCqFjeEAWwXdnPMK1e5VSqwlxfCGKQeAhIfWr5WvNo0JyCnHdKioTMpar16wgt7We_END` | tab: logs of Pod `shop/checkout-api-7d9f8b6c5-x2kqp`, container `checkout-api` |
| `KUBIKLES_LINK_PodDetails_1Ecp66qHTmKEcgsY1PJrXk3muYZGGMYU95nGrSZA0LPNimFy9K2TsalBT71vO6SyJs0dHqtcmMTE8m08CUabu4DEyGfYJ0q_END` | tab: details of the same Pod, sub-tab `events` |
| `KUBIKLES_LINK_CertificateList_xl8fjRDYLk2DSPSvY35dvT8AvTZKGcCJeX1dqECzWDrOsoFa1dMlwf1SCO2HtsCKzVDy8dg43kDfECDO7KOs4Z_END` | view `cr:cert-manager.io:v1:certificates:Certificate:true`, namespaces `*` |
| `KUBIKLES_LINK_NodeShell_IAZ8WdqosfjgGhq2N2FdSpLnvtPlZ8ud1tfC4bV0LFlD3dB7bOtLcANbElQ4s8EjUklf415az5MXzBTHiAzH2ManXs99bLhFpfjj1v57qDjXOFzLD8kbiKACJ2uCk3XdpoaBmpAw_END` | tab: shell of Node `worker-3` with object UID; keys and cluster UID |

`frontend/src/lib/links/codec.test.ts` decodes each string to its object and encodes each object
back to the same string.
