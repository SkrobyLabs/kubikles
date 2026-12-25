# Kubikles Companion v1: ticket delivery order

**Delivery status:** All eight tickets are approved. WQ-2 delivers the disabled
foundation and shared contract in this commit. WQ-3 through WQ-9 await user
kickoff after WQ-2 review; their user journeys are not implemented here.
**Epic integration branch:** `task/companion`
**Product scope:** [Companion v1 PRD](companion-v1-prd.md)
**Planning baseline:** `237ad7881369e9c78c6c1702fffa41e5e0735177`

Read this index alongside each ticket. It resolves story keys to queue IDs and
records the coordinator's review clarifications. The linked queue plans contain
the implementation steps, file references, acceptance criteria, tests, delivery
route and commit milestones.

## Delivery order

| Order | Story | Ticket | Queue priority | Direct prerequisites |
| --- | --- | --- | --- | --- |
| 1 | FND | WQ-2 — Companion foundation and shared delivery contracts | 500 | None |
| 2 | SEC | WQ-4 — Secure companion service and session lifecycle | 501 | WQ-2 |
| 3 | LINK | WQ-3 — Desktop Link phone setup and session controls | 502 | WQ-4 |
| 4 | READ | WQ-5 — Context-isolated resource browsing API | 503 | WQ-4 |
| 5 | BROWSE | WQ-6 — Mobile pairing, navigation and resource details | 504 | WQ-3, WQ-5 |
| 6 | LOG | WQ-7 — Session-scoped pod logs on mobile | 505 | WQ-6 |
| 7 | ACT | WQ-8 — Identity-bound Evict/Kill confirmation and execution | 506 | WQ-6 |
| 8 | VERIFY | WQ-9 — Companion epic integration and real-phone acceptance | 507 | WQ-3, WQ-5, WQ-6, WQ-7, WQ-8 |

Priorities 500–507 encode the requested delivery order at normal importance.
Queue IDs reflect creation order; parallel planning is why WQ-4 precedes WQ-3 in
delivery.

Every ticket starts from the latest `task/companion` after its prerequisites have
actually been integrated. Its generated `queue/...` branch is an isolated working
branch; completed work lands back on `task/companion`. The queue CLI does not
enforce dependency edges or the integration destination, so the delivery
coordinator must check both before starting and integrating work. Unrelated
existing queue items remain separate; select these tickets by their explicit IDs.

The dependency stages are:

1. FND.
2. SEC.
3. LINK and READ.
4. BROWSE.
5. LOG and ACT.
6. VERIFY.

The table gives a deterministic linear delivery order. LINK/READ and LOG/ACT have
no dependency edge within their respective stage. Parallel implementation still
needs normal merge coordination: LOG and ACT both extend shared route/type files
and the pod detail view.

## Requirement coverage

FND establishes the shared contract and inert build entry. VERIFY checks all
criteria end to end; the feature owners are:

| PRD requirement | User outcome | Delivery owners |
| --- | --- | --- |
| COMP-01 | QR / connection URL pairing | WQ-4, WQ-3, WQ-6 |
| COMP-02 | Phone layout and reconnect behavior | WQ-4, WQ-6, WQ-7 |
| COMP-03 | Collapsible menu, search and resource lists | WQ-5, WQ-6 |
| COMP-04 | Full-screen details and Back navigation | WQ-5, WQ-6, WQ-7 |
| COMP-05 | Desktop session revocation | WQ-4, WQ-3, WQ-6, WQ-7 |
| COMP-06 | Phone logout | WQ-4, WQ-6, WQ-7 |
| COMP-07 | Pod details and logs | WQ-5, WQ-6, WQ-7 |
| COMP-08 | Evict / Kill pods | WQ-8 |

The operating boundaries have explicit owners: SEC/LINK handle desktop lifetime
and session access; READ/BROWSE handle independent context selection; SEC plus each
route owner enforce authenticated delivery; BROWSE/LOG/ACT handle suspension,
logout and stale work. VERIFY includes all 36 PRD checkboxes and the five operating
boundaries in its acceptance matrix.

## Reviewed clarifications

These clarifications preserve the PRD's scope and take precedence over older
source pointers or helper wording. Include them in FND's architecture deliverable
and carry them into the later implementation tickets.

- **Initial context is captured at successful pairing.** Creating an invitation
  does not capture it. SEC receives the existing desktop Kubernetes client, samples
  its current context once during pairing, and stores that session's initial
  selection. Subsequent phone requests always identify their own context. WQ-2
  was revised to align with the PRD and the SEC/LINK interfaces.
- **The actual Vite configuration is `frontend/vite.config.js`.** References to
  `frontend/vite.config.ts` in older source pointers are filename errors, not a
  request to introduce another configuration file.
- **Trusted HTTPS is user-provisioned for v1.** LINK configures a direct TLS
  listener, advertised origin, and local certificate/key paths. The certificate
  must already be trusted by the phone. The plan adds no VPN, relay, certificate
  authority or HTTP fallback.
- **Live Follow is continuous.** LOG applies the 1 MiB total limit to fetched
  history, not the lifetime of a follow stream. Follow remains bounded through
  line/frame limits, retained buffers and slow-consumer handling.
- **Log identity checks have a platform limit.** Kubernetes pod logs are addressed
  by namespace/name and have no atomic UID precondition. LOG checks UID around
  opening the stream and again on restarts, rejects observed replacements, and
  does not claim stronger server guarantees.
- **Evictions make one HTTP attempt.** ACT uses the same policy/v1 eviction
  subresource with explicit `MaxRetries(0)`. This supersedes the foundation's
  literal reference to calling the `EvictV1` convenience helper, whose client-go
  transport may retry. Existing Evict/Kill semantics and disruption-budget handling
  remain unchanged; Force Delete is excluded.
- **UID protects pod replacement; reviewed resourceVersion has an upstream
  exception.** ACT checks the reviewed resourceVersion immediately before dispatch
  and supplies both UID and resourceVersion deletion preconditions. Some Kubernetes
  unhealthy-pod/PDB paths replace the supplied resourceVersion; the plans do not
  promise universal atomic protection against changes to the same pod object.
  VERIFY must exercise ready and unhealthy PDB paths on its actual cluster
  version, as required by ACT, and record the observed behavior. The pinned primary
  source references are in WQ-8.
- **Physical-device evidence remains required.** VERIFY distinguishes Go service
  integration tests, simulated Chromium/WebKit browser tests, and actual iPhone
  Safari/Android Chrome acceptance. Missing device, certificate or disposable
  cluster access remains outstanding evidence. A simulated pass cannot close a
  physical acceptance requirement.

The coordinator reviewed every plan for PRD coverage, ownership, dependency order,
branch targeting and cross-story interfaces. The context-timing conflict was
corrected in the foundation; the remaining implementation clarifications above
are resolved and bounded. This was coordinator review under work-think, without
an independent adversary-review round.

## Approval and later delivery

All eight tickets are approved. WQ-2 is the first implementation and delivers
only the architecture, shared wire shapes, and disabled companion build entry.
After review, start WQ-4, then use the dependency stages above to kick off WQ-3
through WQ-9. Approval alone does not satisfy a dependency; retrieve the current
local plan with `wq get WQ-N` before starting it.

The PRD, this index and queue artifacts must remain available when creating
isolated worktrees. The current PRD was uncommitted at planning time, so each
planning run captured it as `product-contract.md`; preserve that input when
preparing delivery packets. Queue links are local workspace artifacts.

## Planning provenance

Lifecycle packets were captured during planning, one per story. They contain the
request/PRD, assignments, plan versions and queue registration evidence. Use the
stable queue IDs above with `wq get WQ-N` to locate current local plan details;
do not rely on mutable workspace paths from this document.

Derived helper metrics at handoff: eight isolated Astra/low initial planning
sessions and one Terra/high revision; four capacity-rejected launches were
retried; zero independent review rounds under plain work-think. No run exceeded
its session budget. Token, cost and compaction telemetry was not exposed and is
not estimated here.

The coordinator performed branch/queue checks, lifecycle bookkeeping, plan
registration, cross-story review, dependency validation, coverage checks and
delivery-index formatting. Application tests were not run during this planning
task; the tickets specify the checks required during delivery.
