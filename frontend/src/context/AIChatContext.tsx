import { usePluginPages } from '~/plugins/pages';
import React, { createContext, useContext, useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { getClientId } from '../lib/wailsjs-adapter/runtime/runtime';
import { CheckAIProvider, GetAIProviders, GetAIModels, SetAIBedrockConfig, SetVertexConfig, StartAISession, SendAIMessage, CancelAIRequest, ClearAISession, RestoreAISession, CloseAISession } from 'wailsjs/go/app/App';
import { usePluginPanels } from '~/plugins/PluginHost';
import { useK8s } from './K8sContext';
import { useUI } from './UIContext';
import { useConfig } from './ConfigContext';
import { MessageBlock, ToolEventPayload, appendText, applyToolEvent, finalizeBlocks } from '../utils/aiChatBlocks';
import type { AIProviderInfo } from '../components/shared/config-editor/aiProviderUtils';
import { type AIChatModelOption, DEFAULT_CHAT_MODEL, chatProviderId as resolveChatProviderId, qualifiedChatModel } from '../components/layout/aiChatModel';

// ===========================
// Type Definitions
// ===========================

interface AIProviderCheckResult {
    available: boolean;
    status: string;
    provider?: string;
}

interface TokenUsage {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
    costUSD?: number;
    inputCostUSD?: number;
    outputCostUSD?: number;
    cacheReadCostUSD?: number;
    cacheWriteCostUSD?: number;
}

interface AIResponseEvent {
    sessionId?: string;
    generation?: number;
    error?: string;
    chunk?: string;
    tool?: ToolEventPayload;
    usage?: TokenUsage;
    done?: boolean;
}

type MessageRole = 'user' | 'assistant';

interface ChatMessage {
    id: string;
    role: MessageRole;
    content: string;
    streaming: boolean;
    isError: boolean;
    usage?: TokenUsage;
    blocks?: MessageBlock[];
}

interface ConversationHistoryItem {
    id: string;
    title: string;
    messages: ChatMessage[];
    updatedAt: number;
    // Compound "provider/model" of the chat. Chats saved without it use ai.model.
    model?: string;
}

interface ParsedTabId {
    action: string;
    resourceType: string;
}

interface AIChatContextValue {
    isOpen: boolean;
    togglePanel: () => void;
    messages: ChatMessage[];
    sendMessage: (text: string) => void;
    /** Opens the AI panel and sends a message once the session is ready */
    openAndSend: (text: string) => void;
    isStreaming: boolean;
    cancelRequest: () => void;
    startNewChat: () => void;
    loadConversation: (convId: string) => void;
    deleteConversation: (convId: string) => void;
    conversationHistory: ConversationHistoryItem[];
    conversationId: string | null;
    providerAvailable: boolean | null;
    providerStatus: string;
    providerName: string;
    /** Model of the current chat (compound "provider/model", or a bare model name). */
    chatModel: string;
    /** Registry key of the provider that runs the chat model. */
    chatProviderId: string;
    /** Sets the model of the current chat. Does not change ai.model. */
    setChatModel: (model: string) => void;
    aiProviders: AIProviderInfo[];
    aiModels: AIChatModelOption[];
    autoExecutedNavRef: React.MutableRefObject<Set<string>>;
}

// Parse tab ID to extract resource type and action
// Format: "details-pods-<uid>", "yaml-deployments-<uid>", "logs-pods-<uid>", "deps-services-<uid>"
function parseTabId(tabId: string | undefined): ParsedTabId | null {
    if (!tabId) return null;
    const parts = tabId.split('-');
    if (parts.length < 3) return null;
    return { action: parts[0], resourceType: parts[1] };
}

// Maps view names to the most relevant MCP tools for that view.
// The AI uses this to know which tools are useful given the user's current screen.
const VIEW_TOOL_MAP: Record<string, string[]> = {
    'metrics-overview':    ['get_cluster_metrics', 'get_pod_metrics'],
    'nodes':               ['get_cluster_metrics', 'list_resources', 'describe_resource'],
    'namespaces':          ['get_namespace_summary', 'list_resources'],
    'events':              ['get_events', 'get_flow_timeline'],
    'pods':                ['get_pod_metrics', 'list_resources', 'get_pod_logs', 'describe_resource', 'get_flow_timeline', 'get_multi_pod_logs'],
    'deployments':         ['list_resources', 'describe_resource', 'get_resource_dependencies', 'get_flow_timeline', 'get_multi_pod_logs', 'diff_resources'],
    'statefulsets':        ['list_resources', 'describe_resource', 'get_resource_dependencies', 'get_flow_timeline', 'get_multi_pod_logs', 'diff_resources'],
    'daemonsets':          ['list_resources', 'describe_resource', 'get_resource_dependencies', 'get_flow_timeline', 'get_multi_pod_logs'],
    'replicasets':         ['list_resources', 'describe_resource'],
    'jobs':                ['list_resources', 'describe_resource', 'get_pod_logs', 'get_flow_timeline'],
    'cronjobs':            ['list_resources', 'describe_resource'],
    'configmaps':          ['list_resources', 'get_resource_yaml', 'diff_resources'],
    'secrets':             ['list_resources', 'get_resource_yaml', 'diff_resources'],
    'hpas':                ['list_resources', 'describe_resource'],
    'services':            ['list_resources', 'describe_resource', 'get_resource_dependencies', 'diff_resources'],
    'ingresses':           ['list_resources', 'describe_resource', 'get_resource_dependencies'],
    'pvcs':                ['list_resources', 'describe_resource', 'get_resource_dependencies'],
    'pvs':                 ['list_resources', 'describe_resource'],
    'serviceaccounts':     ['list_resources', 'describe_resource', 'check_rbac_access'],
    'roles':               ['list_resources', 'get_resource_yaml'],
    'clusterroles':        ['list_resources', 'get_resource_yaml'],
    'rolebindings':        ['list_resources', 'get_resource_yaml'],
    'clusterrolebindings': ['list_resources', 'get_resource_yaml'],
    'crds':                ['list_crds', 'list_custom_resources'],
    // Diagnostic views
    'flow-timeline':       ['get_flow_timeline', 'get_events', 'describe_resource'],
    'multi-log-viewer':    ['get_multi_pod_logs', 'get_pod_logs', 'list_resources'],
    'resource-diff':       ['diff_resources', 'get_resource_yaml', 'describe_resource'],
    'rbac-checker':        ['check_rbac_access', 'list_resources', 'describe_resource'],
};

const TAB_ACTION_TOOL_MAP: Record<string, string[]> = {
    'details': ['describe_resource', 'get_resource_dependencies', 'get_events', 'get_flow_timeline'],
    'yaml':    ['get_resource_yaml', 'diff_resources'],
    'logs':    ['get_pod_logs', 'get_multi_pod_logs'],
    'deps':    ['get_resource_dependencies'],
};

const AIChatContext = createContext<AIChatContextValue | undefined>(undefined);

const HISTORY_STORAGE_KEY = 'kubikles-ai-chat-history';
const MAX_CONVERSATIONS = 10;

// Load conversation history from localStorage
function loadConversationHistory(): ConversationHistoryItem[] {
    try {
        const data = localStorage.getItem(HISTORY_STORAGE_KEY);
        if (!data) return [];
        const parsed = JSON.parse(data) as ConversationHistoryItem[];
        // Drop legacy synthetic thought-role messages from older saved conversations
        return parsed.map(conv => ({
            ...conv,
            messages: (conv.messages || []).filter((m: any) => m.role !== 'thought'),
        }));
    } catch {
        return [];
    }
}

// Save conversation history to localStorage
function saveConversationHistory(conversations: ConversationHistoryItem[]): void {
    try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(conversations));
    } catch (e: any) {
        console.error('Failed to save conversation history:', e);
    }
}

// Generate a title from the first user message
function generateTitle(messages: ChatMessage[]): string {
    const firstUserMsg = messages.find((m: any) => m.role === 'user');
    if (!firstUserMsg) return 'New conversation';
    const text = firstUserMsg.content;
    return text.length > 50 ? text.slice(0, 50) + '…' : text;
}

export const useAIChat = (): AIChatContextValue => {
    const context = useContext(AIChatContext);
    if (!context) {
        throw new Error('useAIChat must be used within an AIChatProvider');
    }
    return context;
};

let messageCounter = 0;

interface AIChatProviderProps {
    children: React.ReactNode;
}

export const AIChatProvider: React.FC<AIChatProviderProps> = ({ children }) => {
    const { currentContext, selectedNamespaces } = useK8s();
    const { activeView, bottomTabs, activeTabId } = useUI();
    const { getConfig, showConfigEditor } = useConfig();

    const { open, show, toggle } = usePluginPanels();
    const isOpen = open === 'ai';
    const togglePanel = useCallback(() => toggle('ai'), [toggle]);
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [isStreaming, setIsStreaming] = useState<boolean>(false);
    // Result of CheckAIProvider: the backend's active provider (used for bare model names)
    const [activeAvailable, setActiveAvailable] = useState<boolean | null>(null); // null = checking, true/false
    const [activeStatus, setActiveStatus] = useState<string>('');
    const [activeName, setActiveName] = useState<string>('');
    const [aiProviders, setAIProviders] = useState<AIProviderInfo[]>([]);
    const [aiModels, setAIModels] = useState<AIChatModelOption[]>([]);
    // Model of the current chat; null until the chat picks or sends one, so a new chat follows ai.model
    const [chatModelState, setChatModelState] = useState<string | null>(null);
    const [sessionId, setSessionId] = useState<string | null>(null);
    const [conversationId, setConversationId] = useState<string | null>(null);
    const [conversationHistory, setConversationHistory] = useState<ConversationHistoryItem[]>(() => loadConversationHistory());

    const streamingMessageRef = useRef<string | null>(null);
    const autoExecutedNavRef = useRef<Set<string>>(new Set<any>());
    const generationRef = useRef<number>(0);
    const currentUsageRef = useRef<TokenUsage | null>(null); // track latest token usage
    const pendingMessageRef = useRef<{ text: string; context: typeof currentContext } | null>(null); // queued message for openAndSend
    const sessionIdRef = useRef<string | null>(sessionId);
    sessionIdRef.current = sessionId;

    // Load the providers and their models for the chat picker
    const refreshProviders = useCallback(() => {
        GetAIProviders()
            .then((result: AIProviderInfo[]) => setAIProviders(result || []))
            .catch((err: any) => console.error('Failed to load AI providers:', err));
    }, []);
    const modelsLoadedRef = useRef<boolean>(false);
    const refreshModels = useCallback(() => {
        modelsLoadedRef.current = true;
        GetAIModels()
            .then((result: AIChatModelOption[]) => setAIModels(result || []))
            .catch((err: any) => console.error('Failed to load AI models:', err));
    }, []);

    // Apply both cloud settings before checking availability. Debounce later
    // edits because provider checks may trigger credential discovery.
    const vertexProject: string = getConfig('ai.vertex.project') ?? '';
    const vertexRegion: string = getConfig('ai.vertex.region') ?? '';
    const bedrockRegion: string = getConfig('ai.bedrock.region') ?? '';
    const bedrockProfile: string = getConfig('ai.bedrock.profile') ?? '';
    const cloudSyncedRef = useRef<boolean>(false);
    useEffect(() => {
        let cancelled = false;
        const sync = () => {
            cloudSyncedRef.current = true;
            Promise.all([
                SetVertexConfig(vertexProject, vertexRegion),
                SetAIBedrockConfig(bedrockRegion, bedrockProfile),
            ])
                .catch((err: any) => console.error('Failed to set cloud provider settings:', err))
                .then(() => CheckAIProvider())
                .then((result: AIProviderCheckResult) => {
                    if (cancelled) return;
                    setActiveAvailable(result.available);
                    setActiveStatus(result.status);
                    setActiveName(result.provider || '');
                }).catch(() => {
                    if (cancelled) return;
                    setActiveAvailable(false);
                    setActiveStatus('Failed to check AI provider');
                })
                .then(() => { if (!cancelled) refreshProviders(); });
        };
        if (!cloudSyncedRef.current) {
            sync();
            return () => { cancelled = true; };
        }
        const timer = setTimeout(sync, 600);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [vertexProject, vertexRegion, bedrockRegion, bedrockProfile, refreshProviders]);

    // Provider of the current chat and whether it is available. A provider missing from the
    // GetAIProviders list (or a bare model name) falls back to the CheckAIProvider result.
    const defaultModel: string = getConfig('ai.model') || DEFAULT_CHAT_MODEL;
    const chatModel = chatModelState ?? defaultModel;
    const chatProviderId = resolveChatProviderId(chatModel, aiProviders, activeName);
    const chatProviderInfo = chatModel.indexOf('/') > 0 ? aiProviders.find(p => p.id === chatProviderId) : undefined;
    const providerAvailable: boolean | null = chatProviderInfo ? chatProviderInfo.available : activeAvailable;
    const providerStatus: string = chatProviderInfo ? chatProviderInfo.status : activeStatus;
    const providerName: string = chatProviderInfo ? chatProviderInfo.name : activeName;

    const setChatModel = useCallback((model: string) => {
        if (model) setChatModelState(model);
    }, []);

    // Model lists can query the vendors, so load them the first time the panel opens
    useEffect(() => {
        if (isOpen && !modelsLoadedRef.current) refreshModels();
    }, [isOpen, refreshModels]);

    // Reload the lists when Settings closes, so a newly configured provider shows as configured
    const configEditorWasOpenRef = useRef<boolean>(showConfigEditor);
    useEffect(() => {
        const wasOpen = configEditorWasOpenRef.current;
        configEditorWasOpenRef.current = showConfigEditor;
        if (wasOpen && !showConfigEditor) {
            CheckAIProvider()
                .then((result: AIProviderCheckResult) => {
                    setActiveAvailable(result.available);
                    setActiveStatus(result.status);
                    setActiveName(result.provider || '');
                })
                .catch(() => {});
            refreshProviders();
            if (modelsLoadedRef.current) refreshModels();
        }
    }, [showConfigEditor, refreshProviders, refreshModels]);

    // Start session when panel opens
    useEffect(() => {
        if (isOpen && !sessionId && providerAvailable) {
            // Pass clientId for server mode session cleanup on disconnect
            const clientId = getClientId() || '';
            StartAISession(clientId).then((id: string) => {
                if (id) setSessionId(id);
            }).catch((err: any) => console.error('Failed to start AI session:', err));
        }
    }, [isOpen, sessionId, providerAvailable]);

    // Listen for AI response events — registered once, uses refs to avoid stale closures
    useEffect(() => {
        const handler = (event: AIResponseEvent) => {
            if (!event || event.sessionId !== sessionIdRef.current) return;
            // Discard events from a previous (stale) generation
            if (event.generation && event.generation < generationRef.current) return;

            if (event.error) {
                setMessages(prev => {
                    // If streaming, mark the streaming message as error
                    if (streamingMessageRef.current) {
                        const msgId = streamingMessageRef.current;
                        streamingMessageRef.current = null;
                        const marker = '\n\n[Error: ' + event.error + ']';
                        return prev.map((m: any) =>
                            m.id === msgId
                                ? { ...m, content: m.content + marker, streaming: false, isError: true, blocks: m.blocks ? appendText(finalizeBlocks(m.blocks, 'error'), marker) : m.blocks }
                                : m
                        );
                    }
                    // Otherwise add a new error message
                    return [...prev, {
                        id: `msg-${++messageCounter}`,
                        role: 'assistant',
                        content: 'Error: ' + event.error,
                        streaming: false,
                        isError: true
                    }];
                });
                if (event.done) {
                    setIsStreaming(false);
                    streamingMessageRef.current = null;
                }
                return;
            }

            // Tool lifecycle event — fold into the streaming assistant bubble's blocks.
            // A single AIResponseEvent carries either a tool or a chunk, never both.
            if (event.tool) {
                const tool = event.tool;
                setMessages(prev => {
                    if (streamingMessageRef.current) {
                        const msgId = streamingMessageRef.current;
                        return prev.map((m: any) =>
                            m.id === msgId
                                ? { ...m, blocks: applyToolEvent(m.blocks ?? [], tool) }
                                : m
                        );
                    }
                    // No streaming message yet — create an empty assistant bubble first.
                    const newId = `msg-${++messageCounter}`;
                    streamingMessageRef.current = newId;
                    const newMsg: ChatMessage = {
                        id: newId, role: 'assistant', content: '',
                        streaming: true, isError: false, blocks: applyToolEvent([], tool),
                    };
                    return [...prev, newMsg];
                });
            }

            if (event.chunk) {
                const chunk: string = event.chunk;

                // Track usage for attaching to final message
                if (event.usage) {
                    currentUsageRef.current = event.usage;
                }

                setMessages(prev => {
                    if (streamingMessageRef.current) {
                        // Append to the single streaming assistant message
                        const msgId = streamingMessageRef.current;
                        return prev.map((m: any) =>
                            m.id === msgId
                                ? { ...m, content: m.content + chunk, blocks: appendText(m.blocks ?? [{ type: 'text', content: m.content }], chunk) }
                                : m
                        );
                    }
                    // Create a new assistant message
                    const newId = `msg-${++messageCounter}`;
                    streamingMessageRef.current = newId;
                    const newMsg: ChatMessage = {
                        id: newId, role: 'assistant', content: chunk,
                        streaming: true, isError: false, blocks: [{ type: 'text', content: chunk }],
                    };
                    return [...prev, newMsg];
                });
            }

            if (event.done) {
                // Update final usage
                if (event.usage) {
                    currentUsageRef.current = event.usage;
                }
                // Finalize streaming message and attach final usage
                if (streamingMessageRef.current) {
                    const msgId = streamingMessageRef.current;
                    const finalUsage = event.usage || currentUsageRef.current || undefined;
                    setMessages(prev => prev.map((m: any) =>
                        m.id === msgId
                            ? { ...m, streaming: false, usage: finalUsage, blocks: m.blocks ? finalizeBlocks(m.blocks) : m.blocks }
                            : m
                    ));
                }
                streamingMessageRef.current = null;
                setIsStreaming(false);
            }
        };

        const cancel = EventsOn('ai:response', handler);
        return () => cancel();
    }, []); // eslint-disable-line react-hooks/exhaustive-deps — uses sessionIdRef to avoid re-registering

    // Clean up session on unmount
    useEffect(() => {
        return () => {
            if (sessionId) {
                CloseAISession(sessionId).catch(() => {});
            }
        };
    }, [sessionId]);

    // Auto-save current conversation to history when messages change
    useEffect(() => {
        // Only save if there are user messages
        const hasUserMessages = messages.some((m: any) => m.role === 'user');
        if (!hasUserMessages) return;

        // Don't save while streaming
        if (isStreaming) return;

        setConversationHistory(prev => {
            const id = conversationId || `conv-${Date.now()}`;
            if (!conversationId) {
                setConversationId(id);
            }

            const updatedConv: ConversationHistoryItem = {
                id,
                title: generateTitle(messages),
                // Persist text-only: drop the transient tool-call blocks, keep flattened content
                messages: messages.map(({ blocks, ...m }) => m),
                updatedAt: Date.now(),
                model: chatModel,
            };

            // Update existing or add new
            const existingIdx = prev.findIndex((c: any) => c.id === id);
            let updated: ConversationHistoryItem[];
            if (existingIdx >= 0) {
                updated = [...prev];
                updated[existingIdx] = updatedConv;
            } else {
                updated = [updatedConv, ...prev];
            }

            // Keep only last MAX_CONVERSATIONS
            if (updated.length > MAX_CONVERSATIONS) {
                updated = updated.slice(0, MAX_CONVERSATIONS);
            }

            saveConversationHistory(updated);
            return updated;
        });
    }, [messages, isStreaming, conversationId, chatModel]);

    // Build system prompt with K8s context info
    const { pages } = usePluginPages();
    const buildSystemPrompt = useCallback(() => {
        const parts = [
            'You are a Kubernetes assistant integrated into Kubikles, a desktop Kubernetes client.',
            'Provide concise, practical answers about Kubernetes resources, troubleshooting, and best practices.',
            'The user may reference resources they are currently viewing. Use the context provided with each message to understand what they are looking at.',
            'You have tools to query this cluster directly — use them immediately to answer questions with real data instead of suggesting kubectl commands. All provided tools are pre-approved by the user; call them directly without asking first. Do not say "Would you like me to fetch…" or "Shall I check…" — just call the tool and present the results.',
            'When a message includes a relevant tools hint, prefer those tools for the current view.',
            'If a tool is disabled in Kubikles, mention the tool name in backticks (e.g. `get_cluster_metrics` or `mcp__kubikles__get_cluster_metrics`) so the user can enable it via the inline toggle that appears automatically. Do not ask for permission in prose — the user cannot grant approval that way. Just reference the tool name in backticks and the UI will show an enable button. For running shell commands (kubectl, helm, etc.), the tool to use is `run_command` — never suggest `Bash` for kubectl/helm commands.',
            'IMPORTANT: Never modify, delete, or update cluster resources without explicitly asking the user first and receiving confirmation. Read-only operations (get, list, describe) are always safe and pre-approved. For any mutating action (edit, delete, scale, patch, apply, restart), present the options and wait for the user to choose.',
            'You can create navigation links that are automatically executed when your response completes. Use markdown links with the nav:// scheme:' +
                '\n- Navigate to a list view: [Show pods](nav://view/pods)' +
                '\n- Search in a view: [Find nginx pods](nav://view/pods?search=nginx)' +
                '\n- Open YAML editor: [Edit YAML](nav://yaml/deployment/my-app/default)' +
                '\n- Open pod logs: [View logs](nav://logs/my-pod/default)' +
                '\n- Open resource details: [View details](nav://details/deployment/my-app/default)' +
                '\nValid view names: pods, deployments, statefulsets, daemonsets, replicasets, jobs, cronjobs, configmaps, secrets, services, ingresses, nodes, namespaces, events, pvcs, pvs, storageclasses, hpas, pdbs, networkpolicies, serviceaccounts, roles, clusterroles, rolebindings, clusterrolebindings' +
                [...pages.keys()].map(id => ', ' + id).join('') + '.' +
                '\nFor yaml/logs/details, use lowercase resource type (pod, deployment, configmap, etc.). Namespace is optional for cluster-scoped resources.' +
                '\nThese links are auto-executed so only include them for actions the user explicitly requested. The links also render as clickable buttons for re-use.' +
                '\n\nYou can also discover and navigate Custom Resource Definitions (CRDs) like Traefik IngressRoutes, cert-manager Certificates, etc.:' +
                '\n- Use the list_crds tool to discover what CRDs exist in the cluster' +
                '\n- Use list_custom_resources to list instances of a CRD (requires group, version, resource from list_crds)' +
                '\n- Use get_custom_resource_yaml to inspect a specific custom resource instance' +
                '\n- Navigate to a CRD list view: [Show IngressRoutes](nav://view/cr:traefik.io:v1alpha1:ingressroutes:IngressRoute:true)' +
                '\n  Format: nav://view/cr:GROUP:VERSION:PLURAL:KIND:NAMESPACED (NAMESPACED is true/false based on CRD scope)' +
                '\n- Search within a CRD view: [Find route](nav://view/cr:traefik.io:v1alpha1:ingressroutes:IngressRoute:true?search=my-route)' +
                '\n- Open CRD YAML: [Edit Kafka YAML](nav://yaml/cr:kafka.strimzi.io:v1beta2:kafkas:Kafka/my-kafka/my-namespace)' +
                '\n- Open CRD details: [View Kafka](nav://details/cr:kafka.strimzi.io:v1beta2:kafkas:Kafka/my-kafka/my-namespace)' +
                '\n  Format for CRD yaml/details: nav://yaml/cr:GROUP:VERSION:RESOURCE:KIND/NAME/NAMESPACE' +
                '\n  Use the CRD metadata from list_crds (group, version, plural name, kind) to construct these links.',
        ];
        // Add safety clause when dangerous CLI tools are enabled
        const dangerousTools = ['Bash', 'Write', 'Edit'];
        const allowedToolsForSafety = (getConfig('ai.allowedTools') as string[] | undefined) || [];
        parts.push("Enabled tools: " + (allowedToolsForSafety.join(", ") || "none") +
            ". Match short names to the registered Kubikles MCP tools, including any provider prefix. If an enabled tool fails, report the actual error. Do not ask the user to enable it again.");
        const hasDangerousTools = dangerousTools.some((t: any) => allowedToolsForSafety.includes(t));
        if (hasDangerousTools) {
            const enabled = dangerousTools.filter((t: any) => allowedToolsForSafety.includes(t)).join(', ');
            parts.push(
                `SAFETY: The following powerful tools are enabled: ${enabled}. ` +
                'Before executing any file modification or shell command, describe exactly what you intend to do and wait for the user to confirm. ' +
                'Never run destructive commands (rm, kubectl delete, DROP, etc.) without explicit user approval.'
            );
        }
        if (allowedToolsForSafety.includes('run_command')) {
            parts.push(
                'The `run_command` tool is enabled. When the user asks to run a kubectl or helm command, call run_command immediately with the full command string — do not describe the command in prose or ask for approval. ' +
                'The tool enforces a server-side allowlist of safe command prefixes; disallowed commands are automatically rejected. ' +
                'If run_command rejects a command because its prefix is not in the allowlist, mention the command prefix in backticks (e.g. `kubectl logs` or `helm status`) so the user can enable it via the inline toggle. ' +
                'Always use run_command instead of Bash for kubectl/helm commands.'
            );
        } else {
            parts.push(
                'To run kubectl or helm commands directly, the `run_command` tool is needed but not yet enabled. ' +
                'If the user asks to run a shell command, mention `run_command` in backticks so they can enable it. Do not suggest `Bash` for kubectl/helm commands.'
            );
        }
        if (currentContext) {
            parts.push(`The user is connected to K8s context: "${currentContext}".`);
        }
        if (selectedNamespaces?.length > 0) {
            parts.push(`Selected namespaces: ${selectedNamespaces.join(', ')}.`);
        }
        return parts.join(' ');
    }, [currentContext, selectedNamespaces, getConfig, pages]);

    // Build context string describing what the user is currently looking at
    const buildMessageContext = useCallback(() => {
        const lines = [];
        if (activeView) {
            lines.push(`Resource list view: ${activeView}`);
        }
        // Describe the active bottom panel tab using structured resourceMeta when available
        const activeTab = bottomTabs.find((t: any) => t.id === activeTabId);
        let tabAction = null;
        if (activeTab) {
            const meta = activeTab.resourceMeta;
            const parsed = parseTabId(activeTab.id);
            tabAction = parsed?.action || null;
            if (meta) {
                // Build a rich context line from structured resource metadata
                const actionMap: Record<string, string> = { details: 'viewing details of', yaml: 'editing YAML of', logs: 'viewing logs of', deps: 'viewing dependencies of', terminal: 'shell into', files: 'browsing files of' };
                const action = parsed?.action || activeTab.actionLabel?.toLowerCase() || 'viewing';
                const actionDesc = actionMap[action] || `viewing ${action} of`;
                const nsPart = meta.namespace ? ` in namespace "${meta.namespace}"` : ' (cluster-scoped)';
                lines.push(`Open tab: ${actionDesc} ${meta.kind} "${meta.name}"${nsPart}`);
            } else if (parsed) {
                const actionMap2: Record<string, string> = { details: 'viewing details of', yaml: 'editing YAML of', logs: 'viewing logs of', deps: 'viewing dependencies of' };
                const actionDesc = actionMap2[parsed.action] || `viewing ${parsed.action} of`;
                lines.push(`Open tab: ${actionDesc} ${parsed.resourceType} "${activeTab.title}"`);
            } else {
                lines.push(`Open tab: "${activeTab.title}"`);
            }
        }

        // Compute relevant tools from view + tab
        const toolSet = new Set<any>();
        const viewKey = activeView?.startsWith('cr:') ? 'cr:' : activeView;
        const viewTools = viewKey === 'cr:'
            ? ['list_custom_resources', 'get_custom_resource_yaml']
            : VIEW_TOOL_MAP[viewKey];
        if (viewTools) viewTools.forEach((t: any) => toolSet.add(t));
        if (tabAction && TAB_ACTION_TOOL_MAP[tabAction]) {
            TAB_ACTION_TOOL_MAP[tabAction].forEach((t: any) => toolSet.add(t));
        }
        // Kind-specific metrics tools for detail tabs
        if (activeTab?.resourceMeta?.kind) {
            const kind = activeTab.resourceMeta.kind.toLowerCase();
            if (['pod'].includes(kind)) toolSet.add('get_pod_metrics');
            if (['node'].includes(kind)) toolSet.add('get_cluster_metrics');
            if (['deployment', 'statefulset', 'daemonset'].includes(kind)) toolSet.add('get_pod_metrics');
            if (['namespace'].includes(kind)) toolSet.add('get_namespace_summary');
        }
        const enabled = new Set<string>(getConfig('ai.allowedTools') || []);
        const relevant = [...toolSet].filter(name => enabled.has(name) || enabled.has(`mcp__kubikles__${name}`));
        if (relevant.length > 0) {
            lines.push(`Relevant tools for this view: ${relevant.join(', ')}`);
        }

        return lines.length > 0 ? lines.join('. ') : '';
    }, [activeView, bottomTabs, activeTabId, getConfig]);

    const sendMessage = useCallback((text: string) => {
        if (!text.trim() || !sessionId || isStreaming) return;

        // Add user message
        const userMsg: ChatMessage = {
            id: `msg-${++messageCounter}`,
            role: 'user',
            content: text.trim(),
            streaming: false,
            isError: false
        };
        setMessages(prev => [...prev, userMsg]);
        generationRef.current++;
        currentUsageRef.current = null;

        // Send the compound "provider/model": the backend switches its active provider on every
        // compound model, so a bare name would run on whichever provider another chat used last.
        // The chat keeps this model even if ai.model changes later.
        const model = qualifiedChatModel(chatModel, chatProviderId);
        if (chatModelState !== model) setChatModelState(model);
        const systemPrompt = buildSystemPrompt();

        // Prepend current UI context to the message sent to the provider
        // so the AI knows what the user is looking at right now
        const ctx = buildMessageContext();
        const fullMessage = ctx
            ? `[Context: ${ctx}]\n\n${text.trim()}`
            : text.trim();

        // Build fully-qualified tool names from config
        // CLI built-in tools (Bash, WebSearch, etc.) pass through as-is
        // Short names without __ get the mcp__kubikles__ prefix
        const cliBuiltinTools = new Set(['Bash', 'WebSearch', 'Read', 'Write', 'Edit', 'Glob', 'Grep']);
        const allowedTools = ((getConfig('ai.allowedTools') as string[] | undefined) || [])
            .map((t: any) => t.includes('__') || cliBuiltinTools.has(t) ? t : `mcp__kubikles__${t}`);

        // Read command allowlist for run_command tool
        const allowedCommands = (getConfig('ai.commandAllowlist') as string[] | undefined) || [];

        const timeoutSeconds = ((getConfig('ai.requestTimeout') as number | undefined) || 10) * 60;

        const cliOptionKey: Record<string, string> = {
            'codex-cli': 'ai.codexEffort',
            'claude-cli': 'ai.claudeEffort',
            'gemini-cli': 'ai.geminiApprovalMode',
        };
        const optionKey = cliOptionKey[chatProviderId];
        const cliOption = optionKey ? getConfig(optionKey) || 'default' : '';
        SendAIMessage(sessionId, fullMessage, systemPrompt, model, allowedTools, allowedCommands, timeoutSeconds, cliOption)
            .then((success: boolean) => {
                if (success) {
                    setIsStreaming(true);
                }
                // If not successful, error event will be emitted by backend
            })
            .catch((err: any) => {
                console.error('Failed to send AI message:', err);
            });
    }, [sessionId, isStreaming, buildSystemPrompt, buildMessageContext, getConfig, chatModel, chatModelState, chatProviderId]);

    // A delayed session must never send a finding from a previous cluster.
    useEffect(() => {
        const pending = pendingMessageRef.current;
        if (!pending) return;
        if (pending.context !== currentContext || !isOpen) {
            pendingMessageRef.current = null;
        } else if (sessionId) {
            pendingMessageRef.current = null;
            sendMessage(pending.text);
        }
    }, [currentContext, isOpen, sessionId, sendMessage]);

    const openAndSend = useCallback((text: string) => {
        if (!text.trim() || isStreaming) return;
        show('ai');
        if (sessionId) sendMessage(text);
        else pendingMessageRef.current = { text, context: currentContext };
    }, [sessionId, show, currentContext, sendMessage, isStreaming]);

    const cancelRequest = useCallback(() => {
        if (sessionId) {
            CancelAIRequest(sessionId).catch(() => {});
            setIsStreaming(false);
            if (streamingMessageRef.current) {
                const msgId = streamingMessageRef.current;
                setMessages(prev => prev.map((m: any) =>
                    m.id === msgId ? { ...m, streaming: false, content: m.content + '\n\n[Cancelled]', blocks: m.blocks ? appendText(finalizeBlocks(m.blocks, 'error'), '\n\n[Cancelled]') : m.blocks } : m
                ));
                streamingMessageRef.current = null;
            }
        }
    }, [sessionId]);

    // Reset UI state for a new/loaded conversation
    const resetChatState = useCallback(() => {
        setMessages([]);
        setIsStreaming(false);
        streamingMessageRef.current = null;
        generationRef.current = 0;
        autoExecutedNavRef.current.clear();
        setConversationId(null);
        // A new chat starts with ai.model
        setChatModelState(null);
    }, []);

    // Start a new chat (current conversation is auto-saved by the effect)
    const startNewChat = useCallback(() => {
        if (sessionId) {
            // Clear backend session and get new ID
            ClearAISession(sessionId).then((newId: string) => {
                resetChatState();
                if (newId) setSessionId(newId);
            }).catch(() => {
                resetChatState();
            });
        } else {
            resetChatState();
        }
    }, [sessionId, resetChatState]);

    // Load a conversation from history
    const loadConversation = useCallback((convId: string) => {
        const conv = conversationHistory.find((c: any) => c.id === convId);
        if (!conv) return;

        // Reset message counter to avoid ID collisions
        const maxMsgId = conv.messages.reduce((max: any, m: any) => {
            const num = parseInt(m.id?.replace('msg-', '') || '0', 10);
            return num > max ? num : max;
        }, 0);
        messageCounter = Math.max(messageCounter, maxMsgId);

        // Helper to load the conversation state (defensively drop legacy thought entries)
        const loadState = () => {
            setMessages(conv.messages.filter((m: any) => m.role !== 'thought'));
            setConversationId(convId);
            // Chats saved without a model use ai.model
            setChatModelState(conv.model || null);
            setIsStreaming(false);
            streamingMessageRef.current = null;
            generationRef.current = 0;
            autoExecutedNavRef.current.clear();
        };

        const transcript = conv.messages
            .filter(m => !m.isError && !m.streaming && (m.role === 'user' || m.role === 'assistant'))
            .map(({ role, content }) => ({ role, content }));
        const current = sessionId ? Promise.resolve(sessionId) : StartAISession(getClientId() || '');
        current.then((id: string) => id && RestoreAISession(id, transcript)).then((newId: string) => {
            if (!newId) return;
            setSessionId(newId);
            loadState();
        }).catch((err: unknown) => console.error('Failed to restore AI conversation', err));
    }, [sessionId, conversationHistory]);

    // Delete a conversation from history
    const deleteConversation = useCallback((convId: string) => {
        setConversationHistory(prev => {
            const updated = prev.filter((c: any) => c.id !== convId);
            saveConversationHistory(updated);
            return updated;
        });
        // If deleting current conversation, start fresh
        if (convId === conversationId) {
            resetChatState();
        }
    }, [conversationId, resetChatState]);

    const value = useMemo(() => ({
        isOpen,
        togglePanel,
        messages,
        sendMessage,
        openAndSend,
        isStreaming,
        cancelRequest,
        startNewChat,
        loadConversation,
        deleteConversation,
        conversationHistory,
        conversationId,
        providerAvailable,
        providerStatus,
        providerName,
        chatModel,
        chatProviderId,
        setChatModel,
        aiProviders,
        aiModels,
        autoExecutedNavRef
    }), [isOpen, togglePanel, messages, sendMessage, openAndSend, isStreaming, cancelRequest, startNewChat, loadConversation, deleteConversation, conversationHistory, conversationId, providerAvailable, providerStatus, providerName, chatModel, chatProviderId, setChatModel, aiProviders, aiModels]);

    return (
        <AIChatContext.Provider value={value}>
            {children}
        </AIChatContext.Provider>
    );
};
