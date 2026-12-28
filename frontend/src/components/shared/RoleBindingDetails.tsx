import { BindingScope } from './inspection/AccessPanels';
import React from 'react';
import { PencilSquareIcon, ShareIcon, UserIcon, UserGroupIcon, CubeIcon } from '@heroicons/react/24/outline';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { formatAge } from '~/utils/formatting';
import { ObjectTitle, DetailSection, DetailRow, LabelsDisplay, AnnotationsDisplay } from './DetailComponents';
import { LazyYamlEditor as YamlEditor, LazyDependencyGraph as DependencyGraph } from '../lazy';

function SubjectIcon({ kind }: { kind: string }) {
    switch (kind) {
        case 'User':
            return <UserIcon className="w-4 h-4 text-blue-400" />;
        case 'Group':
            return <UserGroupIcon className="w-4 h-4 text-purple-400" />;
        case 'ServiceAccount':
            return <CubeIcon className="w-4 h-4 text-green-400" />;
        default:
            return <UserIcon className="w-4 h-4 text-gray-400" />;
    }
}

export default function RoleBindingDetails({ roleBinding, tabContext = '' }: any) {
    const { currentContext } = useK8s();
    const { openTab, closeTab } = useUI();

    const metadata = roleBinding?.metadata || {};
    const subjects = roleBinding?.subjects || [];
    const roleRef = roleBinding?.roleRef || {};

    const isStale = tabContext && tabContext !== currentContext;
    const resourceContext = tabContext || currentContext;
    const name = metadata.name;
    const namespace = metadata.namespace;

    const handleEditYaml = () => {
        const tabId = `${resourceContext}-yaml-rolebinding-${namespace}/${name}`;
        openTab({
            id: tabId,
            resourceMeta: { kind: 'RoleBinding', name, namespace },
            context: resourceContext,
            title: `${name}`,
            actionLabel: 'Edit',
            content: (
                <YamlEditor
                    resourceType="rolebinding"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                    tabContext={resourceContext}
                />
            )
        });
    };

    const handleShowDependencies = () => {
        const tabId = `${resourceContext}-deps-rolebinding-${namespace}/${name}`;
        openTab({
            id: tabId,
            actionLabel: 'Deps',
            resourceMeta: { kind: 'RoleBinding', name, namespace },
            context: resourceContext,
            title: `${name}`,
            content: (
                <DependencyGraph
                    tabContext={resourceContext}
                    resourceType="rolebinding"
                    namespace={namespace}
                    resourceName={name}
                    onClose={() => closeTab(tabId)}
                />
            )
        });
    };

    return (
        <div className="object-details flex flex-col h-full bg-background">
            {/* Header Bar */}
            <div className="object-heading">
                <div className="object-heading-content">
                    <ObjectTitle kind="RoleBinding" name={name} namespace={namespace} />
                    <span className="px-2 py-0.5 text-xs rounded bg-blue-500/10 text-blue-400 border border-blue-500/30">
                        {subjects.length} subject{subjects.length !== 1 ? 's' : ''}
                    </span>
                    {/* Action Icons */}
                    <div className="object-actions">
                        <button
                            onClick={handleEditYaml}
                            className={`p-1.5 rounded transition-colors ${isStale ? 'text-gray-600 cursor-not-allowed' : 'text-gray-400 hover:text-white hover:bg-white/10'}`}
                            title="Edit YAML"
                            disabled={!!isStale}
                        >
                            <PencilSquareIcon className="w-4 h-4" />
                        </button>
                        <button
                            onClick={handleShowDependencies}
                            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded transition-colors"
                            title="Dependencies"
                        >
                            <ShareIcon className="w-4 h-4" />
                        </button>
                    </div>
                </div>
            </div>

            {/* Content Area */}
            <div className="min-h-0 flex-1 overflow-auto p-4">
                {!isStale && <BindingScope binding={roleBinding} />}
                {/* Details */}
                <DetailSection title="Details">
                    <DetailRow label="Name" value={name} />
                    <DetailRow label="Namespace" value={namespace} />
                    <DetailRow label="Created">
                        <span title={metadata.creationTimestamp}>
                            {formatAge(metadata.creationTimestamp)} ago
                        </span>
                    </DetailRow>
                </DetailSection>

                {/* Role Reference */}
                <DetailSection title="Role Reference">
                    <DetailRow label="Kind" value={roleRef.kind} />
                    <DetailRow label="Name" value={roleRef.name} />
                    <DetailRow label="API Group" value={roleRef.apiGroup || 'rbac.authorization.k8s.io'} />
                </DetailSection>

                {/* Subjects */}
                <DetailSection title={`Subjects (${subjects.length})`}>
                    {subjects.length === 0 ? (
                        <span className="text-gray-500">No subjects defined</span>
                    ) : (
                        <div className="space-y-2">
                            {subjects.map((subject: any, idx: number) => (
                                <div key={idx} className="flex items-center gap-3 bg-background-dark rounded border border-border p-3">
                                    <SubjectIcon kind={subject.kind} />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="text-sm text-gray-200 font-medium">{subject.name}</span>
                                            <span className="px-1.5 py-0.5 text-xs rounded bg-gray-500/10 text-gray-400 border border-gray-500/30">
                                                {subject.kind}
                                            </span>
                                        </div>
                                        {subject.namespace && (
                                            <div className="text-xs text-gray-500 mt-0.5">
                                                Namespace: {subject.namespace}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </DetailSection>

                {/* Labels */}
                <DetailSection title="Labels">
                    <LabelsDisplay labels={metadata.labels} />
                </DetailSection>

                {/* Annotations */}
                <DetailSection title="Annotations">
                    <AnnotationsDisplay annotations={metadata.annotations} />
                </DetailSection>
            </div>
        </div>
    );
}
