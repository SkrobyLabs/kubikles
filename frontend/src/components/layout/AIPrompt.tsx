import React, { useEffect, useRef, useState } from 'react';
import { StopIcon } from '@heroicons/react/24/outline';
import { useAIChat } from '~/context/AIChatContext';
import { useK8s } from '~/context';
import { requestOpenLocal } from '~/lib/links/bus';
import { viewForKind } from '~/lib/links/kinds';
import { observationKey, useEvidence } from './Evidence';
import {
    excerptFrom, excerptName, maskPrompt, questionWithEvidence, sameRequest, type AIRequestPreview, type Excerpt,
} from './aiReview';
import './aiPrompt.css';

function Source({ row, label }: { row:Excerpt; label:string }) {
    const {context,namespace,kind,name,uid} = row;
    const view = viewForKind(kind);
    if (!view || !name || !uid) return <span>{label}</span>;
    return <button type="button" className="inspection-link" title={'Open ' + excerptName(row)} onClick={() => requestOpenLocal({
        target:'tab', cluster:{context}, view, namespaces:namespace ? [namespace] : undefined,
        resource:{kind,namespace,name,uid}, action:'details',
    })}>{label}</button>;
}

export default function AIPrompt() {
    const { currentContext } = useK8s();
    const { items } = useEvidence();
    const { isStreaming, cancelRequest, messages, draft, setDraft, previewMessage, sendMessage, sessionReady,
        sessionError, retrySession, providerName } = useAIChat();
    const input = useRef<HTMLTextAreaElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const [rows,setRows] = useState<Map<string,Excerpt>>(new Map());
    const [cited,setCited] = useState<{ message: string; items: Excerpt[] }>();
    const [review,setReview] = useState<AIRequestPreview>();
    const [error,setError] = useState('');
    const available = items.filter(item => item.context === currentContext);
    const selected = available.flatMap(item => rows.get(observationKey(item)) ?? []);
    const included = selected.filter(row => row.lines.some(line => line.trim()));
    const masked = maskPrompt(draft);
    const base = previewMessage(masked);
    const active = !!review && sameRequest(base, review) && sessionReady;
    const request = previewMessage(questionWithEvidence(draft, included));
    const disabled = !sessionReady || !draft.trim() || isStreaming;
    const otherContext = messages.some(msg => msg.context && msg.context !== currentContext);

    useEffect(() => { input.current?.focus(); }, []);
    useEffect(() => {
        const el = input.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = Math.min(el.scrollHeight,120) + 'px';
    }, [draft]);
    useEffect(() => {
        if (!review) return;
        const el = dialog.current!;
        el.showModal();
        return () => el.close();
    }, [review]);
    useEffect(() => {
        setRows(new Map());
        setCited(undefined);
        setReview(undefined);
    }, [base.session, currentContext]);

    function removeLine(row:Excerpt, line:number) {
        const next = new Map(rows);
        for (const [key,value] of rows) if (value === row) {
            const lines = value.lines.filter((_,i) => i !== line);
            if (lines.some(line => line.trim())) next.set(key,{ ...value,lines });
            else next.delete(key);
        }
        setRows(next);
    }
    function check() {
        if (disabled) return;
        setError('');
        setReview(base);
    }
    function submit() {
        if (!active || disabled || !sendMessage(request)) {
            setError('The chat or destination changed. Return to your draft and check it again.');
            return;
        }
        setCited({message:request.text, items:included});
        setRows(new Map());
        setDraft('');
        setReview(undefined);
    }

    return <section className="ai-composer">
        <div className="ai-destination">
            <strong>{providerName || base.model}</strong>
            <span>{[base.context,base.namespaces.join(', ') || 'All namespaces'].join(' / ')}</span>
        </div>
        {base.view && <p title={base.view} className="truncate text-xs">{base.view}</p>}
        {sessionError && <p className="inspection-message warning" role="alert">{sessionError}{' '}
            {!sessionReady && <button className="inspection-link" onClick={retrySession}>Retry</button>}</p>}
        {cited && cited.items.length > 0 && messages.some(msg => msg.role === 'user' && msg.content === cited.message) &&
            <div className="ai-destination">Last sources {cited.items.map((row,i) =>
                <Source key={i} row={row} label={'E'+(i+1)+' · '+row.name}/>)}</div>}
        {!!available.length && <details className="ai-excerpts">
            <summary className="inspection-summary">Pinned evidence · {included.length} attached</summary>
            {available.map((item,i) => {
                const id = observationKey(item);
                const row = rows.get(id) || excerptFrom(item);
                return <div key={i}>
                    <label><input type="checkbox" checked={rows.has(id)} disabled={isStreaming} onChange={e => {
                        const next = new Map(rows);
                        if (e.target.checked) next.set(id,row);
                        else next.delete(id);
                        setRows(next);
                    }}/> {maskPrompt(excerptName(row))}</label>
                    <pre>{row.lines.join('\n')}</pre>
                </div>;
            })}
            <p>Each preview uses up to 100 lines and 8,192 characters.</p>
        </details>}
        {!!included.length && <div className="ai-destination">{included.map((row,i) => <Source key={i} row={row}
            label={'E'+(i+1)+' · '+row.name+' · '+row.lines.length+' lines'}/>)}</div>}
        <div className="flex items-end gap-2">
            <textarea ref={input} aria-label="Ask about Kubernetes" value={draft} onChange={e => setDraft(e.target.value)}
                onKeyDown={e => {
                    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    check();
                }}
                placeholder="Ask about Kubernetes…" rows={1} disabled={isStreaming} autoComplete="off"
                autoCorrect="off" autoCapitalize="off" spellCheck={false}/>
            {isStreaming ? <button className="workspace-control" onClick={cancelRequest} title="Stop"><StopIcon className="w-4 h-4"/> Stop</button>
                : <button className="workspace-control primary" disabled={disabled} onClick={check}>Review</button>}
        </div>
        {review && <dialog className="workspace-dialog ai-review" aria-label="Review prompt" ref={dialog}
            onCancel={event => {event.preventDefault(); setReview(undefined);}}>
            <header><h2>Review prompt</h2><span>{review.model}</span></header>
            <div className="draft-target"><strong>{review.context} / {review.namespaces.join(', ') || 'All namespaces'}</strong>
                <span>{review.view}</span></div>
            <div className="overflow-auto p-4 space-y-3">
                {!active && <p className="inspection-warning" role="alert">The destination or active view changed. Review again before sending.</p>}
                {otherContext && <p className="inspection-warning">This chat includes another cluster. Start a new chat to leave that history out.</p>}
                <p className="inspection-message">Check the text for sensitive information. Automatic masking can miss values.
                    Sent messages are saved in local chat history. The provider can also receive earlier turns and results from enabled tools.</p>
                <section><h3>Question {masked !== draft && '· masking applied'}</h3><pre>{review.text}</pre></section>
                {included.map((row,i) => <section key={i}>
                    <h3>{'E'+(i+1)} · {maskPrompt(excerptName(row))}</h3>
                    {row.lines.map((line,j) => <div className="ai-review-line" key={j}>
                        <pre>{line || ' '}</pre>
                        <button aria-label={`Remove E${i+1} line ${j+1}`} onClick={() => removeLine(row,j)}>Remove</button>
                    </div>)}
                </section>)}
                <details><summary className="inspection-summary">Tool access · {review.tools.length} enabled</summary>
                    <pre>{review.tools.join('\n') || 'None enabled in Kubikles'}</pre>
                    {review.commands.length > 0 && <><h3>Allowed command prefixes</h3><pre>{review.commands.join('\n')}</pre></>}
                </details>
                {active && <details><summary className="inspection-summary">Outgoing message and system instructions</summary>
                    <pre>{request.message}</pre><pre>{request.system}</pre></details>}
                {error && <p className="inspection-warning" role="alert">{error}</p>}
            </div>
            <footer><button onClick={() => setReview(undefined)}>Back to draft</button>
                <button className="workspace-primary" disabled={!active || disabled} onClick={submit}>Send</button></footer>
        </dialog>}
    </section>;
}
