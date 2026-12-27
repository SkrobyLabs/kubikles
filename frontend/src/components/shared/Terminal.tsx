import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { EventsOn } from 'wailsjs/runtime/runtime';
import { getClientId } from '~/lib/wailsjs-adapter/runtime/runtime';
import { useK8s, useTheme } from '~/context';
import { useTabActive } from './log-viewer/TabActiveContext';
import { CheckShellTarget, StartTerminalSession, SendTerminalInput, ResizeTerminal, CloseTerminalSession } from 'wailsjs/go/app/App';
import { createDedupedSizeSender, createFitScheduler } from '~/utils/terminalResize';
import 'xterm/css/xterm.css';

// Get theme colors from CSS variables
const terminalFont = () => getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace';
const getThemeColors = () => {
    const root = document.documentElement;
    const getVar = (name: string, fallback: string) => getComputedStyle(root).getPropertyValue(name).trim() || fallback;
    return {
        background: getVar('--color-background', '#1e1e1e'),
        foreground: getVar('--color-text', '#cccccc'),
        cursor: getVar('--color-primary', '#007acc'),
        cursorAccent: getVar('--color-background', '#1e1e1e'),
        selectionBackground: getVar('--color-primary', '#007acc') + '40',
    };
};

type Props = {
    namespace: string; pod: string; podUID: string; container: string; context: string;
    command?: string; onEnd?: (error?: string) => void; onDisconnect: () => void;
};

const Terminal = ({ namespace, pod, podUID, container, context, command, onEnd, onDisconnect }: Props) => {
    const terminalRef = useRef<HTMLDivElement>(null);
    const xtermRef = useRef<XTerm | null>(null);
    const sessionIdRef = useRef<string | null>(null);
    const fitAddonRef = useRef<any>(null);
    const webglAddonRef = useRef<any>(null);
    const { currentContext, connectionError, isConnecting } = useK8s();
    const active = useTabActive();
    const { currentTheme, monoFont } = useTheme();
    const [verified, setVerified] = useState(false);
    useEffect(() => {
        const term = xtermRef.current;
        if (!term) return;
        term.options.theme = getThemeColors();
        term.options.fontFamily = terminalFont();
        void document.fonts.ready.then(() => {
            if (term === xtermRef.current && terminalRef.current?.clientWidth) fitAddonRef.current?.fit();
        });
    }, [currentTheme, monoFont]);
    const stale = currentContext !== context || !!connectionError || isConnecting;
    const [status, setStatus] = useState<'Starting' | 'Connected' | 'Exited' | 'Failed'>('Starting');
    const [blocked, setBlocked] = useState('');
    const [checking, setChecking] = useState(false);
    const generation = useRef(0);
    const enabled = useRef(false);
    const end = useRef(onEnd);
    end.current = onEnd;
    const connected = status === 'Connected';
    const canInput = active && connected && verified && !stale && !blocked && !checking;

    useLayoutEffect(() => {
        enabled.current = canInput;
        if (xtermRef.current) xtermRef.current.options.disableStdin = !canInput;
        if (canInput) xtermRef.current?.focus();
    }, [canInput]);

    // A retained shell never changes context. Block input across connection
    // changes and check the actual pod when a hidden tab becomes visible again.
    async function verify(resume = false) {
        const version = ++generation.current;
        if (resume) setChecking(true);
        try {
            const state = await CheckShellTarget(context, namespace, pod, podUID, container);
            if (version !== generation.current) return;
            setVerified(state === 'Running');
            if (state !== 'Running') setBlocked('Container is ' + (state || 'unavailable'));
            else if (resume) setBlocked('');
        } catch (error) {
            if (version === generation.current) setBlocked(String(error));
        } finally {
            if (version === generation.current && resume) setChecking(false);
        }
    }
    useLayoutEffect(() => {
        if (stale) setBlocked('Context or connection changed');
        if (!active || !connected || stale) {
            setVerified(false);
            setChecking(false);
            return;
        }
        let disposed = false;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async (immediate = false) => {
            if (disposed) return;
            if (!blocked) await verify(immediate);
            if (!disposed) timer = setTimeout(() => void poll(), 10000);
        };
        if (!blocked) void poll(true);
        return () => { disposed = true; clearTimeout(timer); generation.current++; };
    }, [active, stale, connected, blocked, context, namespace, pod, podUID, container]);

    useEffect(() => {
        let disposed = false;
        // Initialize xterm with theme colors
        const themeColors = getThemeColors();
        const term = new XTerm({
            cursorBlink: true,
            disableStdin: true,
            theme: themeColors,
            fontSize: 14,
            fontFamily: terminalFont(),
        });

        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        fitAddonRef.current = fitAddon;

        term.open(terminalRef.current!);

        // WebKit caps live WebGL contexts, so hidden keepAlive terminals release
        // theirs (DOM renderer is used meanwhile) and re-attach on show.
        const attachWebgl = () => {
            if (webglAddonRef.current) return;
            try {
                const webglAddon = new WebglAddon();
                (webglAddon as any).onContextLost(() => {
                    console.warn('WebGL context lost, falling back to default renderer');
                    webglAddon.dispose();
                    if (webglAddonRef.current === webglAddon) webglAddonRef.current = null;
                });
                term.loadAddon(webglAddon);
                webglAddonRef.current = webglAddon;
            } catch (e: any) {
                console.warn('WebGL addon failed to load, using default renderer:', (e as any).message);
            }
        };
        const detachWebgl = () => {
            if (!webglAddonRef.current) return;
            try { webglAddonRef.current.dispose(); } catch { /* already lost */ }
            webglAddonRef.current = null;
        };
        attachWebgl();

        // Zero-size container means a hidden (display:none) keepAlive tab.
        const isShown = () => !!terminalRef.current && terminalRef.current.clientWidth > 0 && terminalRef.current.clientHeight > 0;

        // Resize path: observers/window events only request a fit (debounced);
        // size changes reach the backend solely through term.onResize, deduped.
        const sizeSender = createDedupedSizeSender((cols, rows) => {
            if (sessionIdRef.current) ResizeTerminal(sessionIdRef.current, cols, rows);
        });
        const fitScheduler = createFitScheduler(() => {
            try {
                fitAddon.fit();
            } catch (e: any) {
                console.error('Terminal fit failed', e);
            }
        }, isShown, 100);
        let wasShown = isShown();
        const syncGeometry = () => {
            const shown = isShown();
            if (!shown) {
                if (wasShown) detachWebgl();
                wasShown = false;
                return;
            }
            if (!wasShown) {
                attachWebgl();
                wasShown = true;
                try { term.refresh(0, term.rows - 1); } catch { /* disposed */ }
            }
            fitScheduler.request();
        };
        const timers: ReturnType<typeof setTimeout>[] = [];
        // Slight delay to ensure container has dimensions
        timers.push(setTimeout(syncGeometry, 100));

        xtermRef.current = term;

        // Start terminal session via Wails
        // Pass clientId for server mode session cleanup on disconnect
        const clientId = getClientId() || '';
        queueMicrotask(() => {
            if (disposed) return;
            if (!podUID || stale) {
                setStatus('Failed');
                setBlocked('Target identity unavailable. Reopen from the list.');
                end.current?.('Target identity unavailable');
                return;
            }
            StartTerminalSession({ namespace, pod, podUID, container, context, command: command ?? '', clientId })
            .then((sessionId: any) => {
                if (disposed) { void CloseTerminalSession(sessionId); return; }
                sessionIdRef.current = sessionId;
                setStatus('Connected');
                term.write('\r\n\x1b[32mConnected to terminal...\x1b[0m\r\n');

                // Send initial resize after connection
                sizeSender.reset();
                timers.push(setTimeout(() => {
                    if (isShown()) sizeSender.send(term.cols, term.rows);
                }, 150));
            })
            .catch((err: any) => {
                if (disposed) return;
                setStatus('Failed');
                end.current?.(String(err));
                term.write(`\r\n\x1b[31mFailed to start terminal: ${err}\x1b[0m\r\n`);
            });
        });

        // Listen for terminal output events
        const handleTerminalOutput = (event: any) => {
            if (!sessionIdRef.current || event.sessionId !== sessionIdRef.current) return;

            if (event.done) {
                term.write('\r\n\x1b[33mProcess exited. Terminal disconnected.\x1b[0m\r\n');
                sessionIdRef.current = null;
                setStatus('Exited');
                end.current?.();
                return;
            }

            if (event.error) {
                setBlocked('Stream interrupted');
                term.write(`\r\n\x1b[31mError: ${event.error}\x1b[0m\r\n`);
                return;
            }

            if (event.data) {
                term.write(event.data);
            }
        };

        const cancelTerminalOutput = EventsOn('terminal:output', handleTerminalOutput);

        // Let the browser handle Ctrl+C (copy when selected) and Ctrl+V (paste) on Windows/Linux
        term.attachCustomKeyEventHandler((e) => {
            if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
                // Ctrl+C with selection → copy; without selection → SIGINT (let xterm handle)
                if (e.key === 'c' && term.hasSelection()) return false;
                // Ctrl+V → paste
                if (e.key === 'v') return false;
            }
            return true;
        });

        // Send input to terminal
        term.onData((data) => {
            if (sessionIdRef.current && enabled.current && isShown()) {
                SendTerminalInput(sessionIdRef.current, data).catch((err: unknown) => {
                    if (!disposed) setBlocked(String(err));
                });
            }
        });

        window.addEventListener('resize', syncGeometry);
        term.onResize(({ cols, rows }) => sizeSender.send(cols, rows));

        const resizeObserver = new ResizeObserver(syncGeometry);
        const intersectionObserver = new IntersectionObserver(syncGeometry);
        if (terminalRef.current) {
            resizeObserver.observe(terminalRef.current);
            intersectionObserver.observe(terminalRef.current);
        }

        // Cleanup
        return () => {
            disposed = true;
            enabled.current = false;
            xtermRef.current = null;
            window.removeEventListener('resize', syncGeometry);
            resizeObserver.disconnect();
            intersectionObserver.disconnect();
            fitScheduler.cancel();
            timers.forEach(clearTimeout);
            cancelTerminalOutput();

            // Close the terminal session
            if (sessionIdRef.current) {
                CloseTerminalSession(sessionIdRef.current);
                sessionIdRef.current = null;
            }

            // Dispose WebGL addon before terminal
            detachWebgl();
            term.dispose();

        };
    }, [namespace, pod, podUID, container, context, command]);

    return (
        <div className="h-full w-full bg-background overflow-hidden relative flex flex-col">
            <div className="session-target">
                <span title={podUID}>{context} / {namespace} / <strong>{pod}</strong> / {container}</span>
                <span role="status">{status}{connected && blocked ? ' · Input suspended' : checking ? ' · Checking identity…' : ''}</span>
                {blocked && connected && <button className="workspace-control" disabled={checking || stale} onClick={() => void verify(true)}>Verify and resume</button>}
                <button className="workspace-control" onClick={onDisconnect}>{connected || status === 'Starting' ? 'Disconnect' : 'Back to target'}</button>
            </div>
            {blocked && <div className="inspection-message warning px-3 py-1" role="alert">{blocked}</div>}
            <style>{`
                .xterm { cursor: text; position: relative; user-select: none; -ms-user-select: none; -webkit-user-select: none; }
                .xterm.focus, .xterm:focus { outline: none; }
                .xterm .xterm-helpers { position: absolute; z-index: 5; }
                .xterm .xterm-helper-textarea { position: absolute; opacity: 0; z-index: -5; top: 0; left: 0; width: 0; height: 0; overflow: hidden; margin: 0; padding: 0; border: 0; }
                .xterm .xterm-viewport { background-color: transparent !important; overflow-y: scroll; cursor: default; position: absolute; right: 0; left: 0; top: 0; bottom: 0; }
                .xterm .xterm-screen { position: relative; }
                .xterm .xterm-screen canvas { position: absolute; left: 0; top: 0; }
                .xterm .xterm-scroll-area { visibility: hidden; }
                .xterm-char-measure-element { display: inline-block; visibility: hidden; position: absolute; top: 0; left: -9999em; line-height: normal; }
                .xterm.enable-mouse-events { cursor: default; }
                .xterm .xterm-cursor-pointer { cursor: pointer; }
                .xterm .xterm-cursor-text { cursor: text; }
            `}</style>
            <div
                ref={terminalRef}
                className="min-h-0 flex-1 m-2 overflow-hidden"
            />
        </div>
    );
};

export default Terminal;
