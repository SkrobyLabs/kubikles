import React from 'react';
import DataEditor, { type DataEditorProps } from './inspection/DataEditor';

export default function SecretEditor(props: DataEditorProps) {
    return <DataEditor key={JSON.stringify([props.tabContext, props.namespace, props.resourceName, props.expectedUID])}
        kind="Secret" {...props} />;
}
