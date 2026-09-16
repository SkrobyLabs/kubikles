# Disposable Companion acceptance fixtures

Use a user-owned disposable cluster only. Set `CONTEXT_A` and `CONTEXT_B` to
two explicit contexts, then inspect their names before every command. Do not
use a current-context shortcut or a production namespace.

```sh
kubectl config get-contexts "$CONTEXT_A" "$CONTEXT_B"
kubectl --context "$CONTEXT_A" get namespace companion-acceptance
kubectl --context "$CONTEXT_B" get namespace companion-acceptance
```

The namespace must be absent before setup. Create it only when the previous
commands show it absent, and apply the fixture with an explicit context and
namespace. Never adopt a pre-existing namespace.

```sh
kubectl --context "$CONTEXT_A" create namespace companion-acceptance
kubectl --context "$CONTEXT_A" --namespace companion-acceptance apply -f test/companion/workloads.yaml
kubectl --context "$CONTEXT_A" --namespace companion-acceptance wait --for=condition=Available deployment/companion-acceptance-logs deployment/companion-acceptance-pdb --timeout=120s
kubectl --context "$CONTEXT_A" --namespace companion-acceptance get pods -l app.kubernetes.io/part-of=kubikles-companion-acceptance -o custom-columns=NAME:.metadata.name,UID:.metadata.uid
kubectl --context "$CONTEXT_A" --namespace companion-acceptance get pdb companion-acceptance-pdb -o jsonpath='{.status.disruptionsAllowed}{"\n"}'
```

Record the displayed UIDs and require the exact label above before any manual
eviction. The standalone `companion-acceptance-kill` and controller-owned pods
are the only mutation targets. The single-replica PDB must show
`disruptionsAllowed=0` before recording its refusal. A limited-permission
context for 403 cases must be created only in this disposable namespace.

The optional `custom-resource.yaml` includes a cluster-scoped CRD. Apply and
delete it only in a disposable cluster, and confirm its exact label first.

```sh
kubectl --context "$CONTEXT_A" --namespace companion-acceptance delete -f test/companion/workloads.yaml
kubectl --context "$CONTEXT_A" delete namespace companion-acceptance
# Only if this run created it in a disposable cluster:
kubectl --context "$CONTEXT_A" delete -f test/companion/custom-resource.yaml
```

Do not run the cleanup commands when the namespace or CRD existed before this
run. Record each cleanup result in the acceptance evidence.
