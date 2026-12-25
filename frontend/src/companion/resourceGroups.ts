import { DEFAULT_MENU_SECTIONS } from '../constants/menuSections'
import type { ResourceKind } from './types'

// Match group + plural, so a CRD named "pods" never becomes a built-in workload.
const builtinGroups: Record<string, string[]> = {
  '': ['nodes', 'namespaces', 'events', 'pods', 'configmaps', 'secrets', 'resourcequotas', 'limitranges', 'services', 'endpoints', 'persistentvolumeclaims', 'persistentvolumes', 'serviceaccounts'],
  apps: ['deployments', 'statefulsets', 'daemonsets', 'replicasets'],
  batch: ['jobs', 'cronjobs'],
  'scheduling.k8s.io': ['priorityclasses'],
  autoscaling: ['horizontalpodautoscalers'],
  policy: ['poddisruptionbudgets'],
  'coordination.k8s.io': ['leases'],
  'discovery.k8s.io': ['endpointslices'],
  'networking.k8s.io': ['ingresses', 'ingressclasses', 'networkpolicies'],
  'storage.k8s.io': ['storageclasses', 'csidrivers', 'csinodes'],
  'rbac.authorization.k8s.io': ['roles', 'clusterroles', 'rolebindings', 'clusterrolebindings'],
  'admissionregistration.k8s.io': ['validatingwebhookconfigurations', 'mutatingwebhookconfigurations'],
  'apiextensions.k8s.io': ['customresourcedefinitions'],
}
const aliases: Record<string, string> = {
  horizontalpodautoscalers: 'hpas', poddisruptionbudgets: 'pdbs', persistentvolumeclaims: 'pvcs', persistentvolumes: 'pvs',
  validatingwebhookconfigurations: 'validatingwebhooks', mutatingwebhookconfigurations: 'mutatingwebhooks', customresourcedefinitions: 'crds',
}
export const kindKey = (kind: ResourceKind) => `${kind.group}/${kind.version}/${kind.resource}`

export function groupResourceKinds(kinds: ResourceKind[]) {
  const itemID = (kind: ResourceKind) => builtinGroups[kind.group]?.includes(kind.resource) ? aliases[kind.resource] || kind.resource : undefined
  const builtin: ResourceKind[] = []
  const custom = new Map<string, ResourceKind[]>()
  for (const kind of kinds) {
    if (itemID(kind)) builtin.push(kind)
    else {
      const group = custom.get(kind.group)
      if (group) group.push(kind)
      else custom.set(kind.group, [kind])
    }
  }
  return DEFAULT_MENU_SECTIONS.map(section => {
    const items = builtin.filter(kind => section.items.includes(itemID(kind)!))
      .sort((a, b) => section.items.indexOf(itemID(a)!) - section.items.indexOf(itemID(b)!) || kindKey(a).localeCompare(kindKey(b)))
    const apiGroups = section.id === 'custom-resources' ? [...custom.keys()].sort().map(group => ({
      group, items: custom.get(group)!.sort((a, b) => a.label.localeCompare(b.label) || kindKey(a).localeCompare(kindKey(b))),
    })) : []
    return { id: section.id, title: section.title, items, apiGroups }
  }).filter(section => section.items.length || section.apiGroups.length)
}
