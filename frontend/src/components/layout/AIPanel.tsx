import React, { useState, useRef, useEffect, useCallback } from 'react';
import AIPrompt from './AIPrompt';
import { useAnchoredPopup } from '~/components/shared/useAnchoredPopup';
import { XMarkIcon, PlusIcon, ClipboardDocumentIcon, CheckIcon, ClockIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useAIChat } from '~/context/AIChatContext';
import { useK8s } from '~/context';
import { useUI } from '~/context';
import { useConfig } from '~/context';
import { navLinkRegex } from './navUtils';
import { executeNavLink } from './AIMarkdown';
import MessageBubble, { ThinkingBubble } from './MessageBubble';
import AIModelPicker from './AIModelPicker';

const MIN_WIDTH = 280;
const MAX_WIDTH = 800;
const WIDTH_STORAGE_KEY = 'kubikles-ai-panel-width';

export default function AIPanel() {
    const {
        messages,
        isStreaming,
        startNewChat,
        loadConversation,
        deleteConversation,
        conversationHistory,
        conversationId,
        togglePanel,
        providerAvailable,
        providerStatus,
        chatModel,
        chatProviderId,
        setChatModel,
        aiProviders,
        aiModels,
        autoExecutedNavRef
    } = useAIChat();

    const { currentContext } = useK8s();
    const { setActiveView, navigateWithSearch, openTab, closeTab } = useUI();
    const { getConfig, openConfigEditor } = useConfig();

    const [copiedAll, setCopiedAll] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const messagesEndRef = useRef<HTMLDivElement | null>(null);
    const historyRef = useRef<HTMLDivElement | null>(null);
    const historyButton = useRef<HTMLButtonElement>(null);
    const historyMenu = useRef<HTMLDivElement>(null);
    useAnchoredPopup(showHistory, historyButton, historyMenu, { align: 'right', maxHeight: 300 });

    const defaultWidth = getConfig('ai.panelWidth') || 384;
    const [width, setWidth] = useState(() => {
        const saved = localStorage.getItem(WIDTH_STORAGE_KEY);
        return saved ? Math.min(Math.max(parseInt(saved, 10), MIN_WIDTH), MAX_WIDTH) : defaultWidth;
    });
    const isDragging = useRef(false);

    // Auto-execute nav links when an assistant message finishes streaming
    useEffect(() => {
        const lastMsg = messages[messages.length - 1];
        if (!lastMsg || lastMsg.role !== 'assistant' || lastMsg.streaming || lastMsg.isError) return;
        if (autoExecutedNavRef.current.has(lastMsg.id) || (lastMsg.context && lastMsg.context !== currentContext)) return;

        // Extract nav:// links from message content
        const links = [];
        let m;
        navLinkRegex.lastIndex = 0;
        while ((m = navLinkRegex.exec(lastMsg.content)) !== null) {
            links.push(m[2]);
        }
        if (links.length === 0) return;

        autoExecutedNavRef.current.add(lastMsg.id);
        const ctx = { setActiveView, navigateWithSearch, openTab, closeTab, currentContext };
        for (const href of links) {
            // Skip nav://yaml auto-execution — mutable editors require explicit user click
            const action = href.slice('nav://'.length).split('/')[0].split('?')[0];
            if (action === 'yaml') continue;
            executeNavLink(href, ctx);
        }
    }, [messages, setActiveView, navigateWithSearch, openTab, closeTab, currentContext, autoExecutedNavRef]);

    // Persist width
    useEffect(() => {
        localStorage.setItem(WIDTH_STORAGE_KEY, width.toString());
    }, [width]);

    // Drag resize handlers
    const handleDragStart = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        isDragging.current = true;
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';

        const onMouseMove = (e: MouseEvent) => {
            if (!isDragging.current) return;
            const newWidth = (window.innerWidth - e.clientX) / (Number(document.body.style.zoom) || 1);
            setWidth(Math.min(Math.max(newWidth, MIN_WIDTH), MAX_WIDTH));
        };

        const onMouseUp = () => {
            isDragging.current = false;
            document.body.style.userSelect = '';
            document.body.style.cursor = '';
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    }, []);

    const resizeKeys = {
        role: 'separator', tabIndex: 0, 'aria-label': 'Resize AI assistant', 'aria-orientation': 'vertical',
        'aria-valuemin': MIN_WIDTH, 'aria-valuemax': MAX_WIDTH, 'aria-valuenow': width,
        onKeyDown: (event: React.KeyboardEvent) => {
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? MIN_WIDTH : event.key === 'End' ? MAX_WIDTH : width + (event.key === 'ArrowLeft' ? 28 : -28);
            setWidth(Math.max(MIN_WIDTH,Math.min(MAX_WIDTH,next)));
        },
    } as const;

    // Auto-scroll to bottom on new messages
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages]);

    // Close history dropdown on click outside
    useEffect(() => {
        if (!showHistory) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (historyRef.current && !historyRef.current.contains(e.target as Node)) {
                setShowHistory(false);
            }
        };
        const escape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            setShowHistory(false);
            historyButton.current?.focus();
        };
        document.addEventListener('keydown', escape, true);
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('keydown', escape, true);
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [showHistory]);

    const handleCopyConversation = useCallback(() => {
        if (messages.length === 0) return;
        const text = messages.map((m: any) => {
            const label = m.role === 'user' ? '## Me' : '## AI';
            return `${label}\n\n${m.content}`;
        }).join('\n\n---\n\n');
        navigator.clipboard.writeText(text).then(() => {
            setCopiedAll(true);
            setTimeout(() => setCopiedAll(false), 1500);
        });
    }, [messages]);

    const openProviderSettings = useCallback((provider: string) => {
        openConfigEditor({ section: 'ai', provider });
    }, [openConfigEditor]);

    const modelPicker = (
        <AIModelPicker
            model={chatModel}
            providerId={chatProviderId}
            providers={aiProviders}
            models={aiModels}
            disabled={isStreaming}
            onSelectModel={setChatModel}
            onSetUpProvider={openProviderSettings}
        />
    );

    if (providerAvailable === false) {
        return (
            <div className="ai-panel flex h-full" style={{ width, minWidth: `min(${MIN_WIDTH}px, 100%)` }}>
                {/* Drag handle */}
                <div
                    className="w-1 cursor-col-resize bg-border hover:bg-primary transition-colors shrink-0"
                    {...resizeKeys} onMouseDown={handleDragStart}
                />
                <div className="flex-1 flex flex-col bg-surface h-full overflow-hidden">
                    {/* Header */}
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                        <span className="text-sm font-medium text-text">AI Assistant</span>
                        <button
                            onClick={togglePanel}
                            className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-text"
                        >
                            <XMarkIcon className="h-4 w-4" />
                        </button>
                    </div>
                    {/* Provider unavailable */}
                    <div className="flex-1 flex items-center justify-center p-4">
                        <div className="flex flex-col items-center text-center text-sm text-gray-400 space-y-3 min-w-0 max-w-full">
                            <p>{providerStatus || 'AI provider is not available.'}</p>
                            <button
                                onClick={() => openProviderSettings(chatProviderId)}
                                className="px-2.5 py-1.5 bg-primary/20 hover:bg-primary/30 text-primary rounded text-sm"
                            >
                                Open AI settings
                            </button>
                        </div>
                    </div>
                    <div className="border-t border-border px-3 py-2">
                        {modelPicker}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="ai-panel flex h-full" style={{ width, minWidth: `min(${MIN_WIDTH}px, 100%)` }}>
            {/* Drag handle */}
            <div
                className="w-1 cursor-col-resize bg-border hover:bg-primary transition-colors shrink-0"
                {...resizeKeys} onMouseDown={handleDragStart}
            />
            <div className="flex-1 flex flex-col bg-surface h-full overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                <span className="text-sm font-medium text-text">AI Assistant</span>
                <div className="flex items-center gap-1">
                    {messages.length > 0 && (
                        <button
                            onClick={handleCopyConversation}
                            className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-text"
                            title="Copy conversation"
                        >
                            {copiedAll
                                ? <CheckIcon className="h-4 w-4 text-green-400" />
                                : <ClipboardDocumentIcon className="h-4 w-4" />
                            }
                        </button>
                    )}
                    <button
                        onClick={startNewChat}
                        className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-text"
                        disabled={isStreaming} title="New chat"
                    >
                        <PlusIcon className="h-4 w-4" />
                    </button>
                    <div className="relative" ref={historyRef}>
                        <button
                            onClick={() => setShowHistory(prev => !prev)}
                            className={`p-1 rounded hover:bg-white/10 text-gray-400 hover:text-text ${showHistory ? 'bg-white/10 text-text' : ''}`}
                            ref={historyButton} aria-expanded={showHistory} disabled={isStreaming} title="Chat history"
                        >
                            <ClockIcon className="h-4 w-4" />
                        </button>
                        {showHistory && (
                            <div ref={historyMenu} className="fixed w-64 bg-surface border border-border rounded-lg shadow-lg z-50 overflow-auto overscroll-contain">
                                <div className="px-3 py-2 border-b border-border text-xs font-medium text-gray-400">
                                    Recent conversations
                                </div>
                                <div>
                                    {conversationHistory.length === 0 ? (
                                        <div className="px-3 py-4 text-xs text-gray-500 text-center">
                                            No conversation history
                                        </div>
                                    ) : (
                                        conversationHistory.map((conv: any) => (
                                            <div
                                                key={conv.id}
                                                className={`group flex items-center gap-2 px-3 py-2 hover:bg-white/5 cursor-pointer ${conv.id === conversationId ? 'bg-white/10' : ''}`}
                                            >
                                                <button
                                                    onClick={() => {
                                                        loadConversation(conv.id);
                                                        setShowHistory(false);
                                                    }}
                                                    className="flex-1 text-left min-w-0"
                                                >
                                                    <div className="text-xs text-text truncate">{conv.title}</div>
                                                    <div className="text-[10px] text-gray-500">
                                                        {new Date(conv.updatedAt).toLocaleDateString()} · {conv.messages.length} msgs
                                                    </div>
                                                </button>
                                                <button
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        deleteConversation(conv.id);
                                                    }}
                                                    className="p-1 rounded hover:bg-white/10 text-gray-500 hover:text-red-400 opacity-60 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                                                    title="Delete conversation" aria-label={`Delete conversation ${conv.title}`}
                                                >
                                                    <TrashIcon className="h-3.5 w-3.5" />
                                                </button>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                    <button
                        onClick={togglePanel}
                        className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-text"
                        title="Close"
                    >
                        <XMarkIcon className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-3 py-2 space-y-3" data-selectable-region tabIndex={-1}>
                {messages.length === 0 && (
                    <div className="text-center text-sm text-gray-500 mt-8">
                        <p>What are you investigating?</p>
                        <p className="text-xs text-gray-600 mt-1">
                            Review the destination, active view and any pinned evidence before sending.
                        </p>
                    </div>
                )}
                {messages.map((msg) => (
                    <MessageBubble key={msg.id} msg={msg} />
                ))}
                {isStreaming && !messages.some((m: any) => m.streaming) && <ThinkingBubble />}
                <div ref={messagesEndRef} />
            </div>

            <div className="shrink-0 px-3 pb-2">
                {modelPicker}
            </div>

            <AIPrompt />
            </div>
        </div>
    );
}
