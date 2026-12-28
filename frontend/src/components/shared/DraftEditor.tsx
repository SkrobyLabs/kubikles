import { useCallback, useRef } from 'react';
import Editor, { type EditorProps, type OnMount } from '@monaco-editor/react';

type DraftProps = Omit<EditorProps, 'value' | 'onChange'> & {
    value: string;
    onChange: (value: string) => void;
};

/** Keep the editable Monaco model and the draft reviewed by the user in sync. */
export default function DraftEditor({ value, onChange, onMount, ...props }: DraftProps) {
    const draft = useRef({ value, onChange, onMount });
    draft.current = { value, onChange, onMount };
    // The wrapper re-subscribes on each new callback. A stable callback can
    // still read the current validation and edit guards through the ref.
    const update = useCallback((text?: string) => draft.current.onChange(text ?? ''), []);
    const attach = useCallback<OnMount>((instance, monaco) => {
        // The model is editable before the React wrapper attaches onChange.
        // Adopt a first edit made in that interval, including on mode switches.
        const model = instance.getModel();
        if (model && model.getVersionId() > 1 && !instance.getRawOptions().readOnly) {
            const text = model.getValue();
            if (text !== draft.current.value) update(text);
        }
        draft.current.onMount?.(instance, monaco);
    }, [update]);
    return <Editor {...props} value={value} onChange={update} onMount={attach} />;
}
