package app

import (
	"context"
	"errors"

	"kubikles/internal/pluginwasm"
)

// A single invocation may run at a time. The host lock covers authorization
// and publication of results, never the execution itself.
type localPluginRun struct {
	id, revision string
	cancel       context.CancelFunc
}

func (h *pluginHost) beginLocalRun(parent context.Context, id, revision string) (context.Context, []byte, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.local.run != nil {
		return nil, nil, errors.New("another WebAssembly tool is still running")
	}
	for _, p := range h.statuses[h.local.bundled:] {
		if p.ID != id || p.Local.Kind != "wasm-tool" || p.Local.Revision != revision {
			continue
		}
		if !p.Active || !p.Enabled || !p.Permissions[localRunPermission] || p.ReadOnlyReason != "" {
			return nil, nil, errors.New("enable the tool and allow Run WebAssembly in Settings → Plugins")
		}
		code, err := h.local.currentBytes(p.Local)
		if err != nil {
			return nil, nil, err
		}
		ctx, cancel := context.WithCancel(parent)
		h.local.run = &localPluginRun{id: id, revision: revision, cancel: cancel}
		return ctx, code, nil
	}
	return nil, nil, errors.New("tool missing or changed. Rescan the plugins folder")
}

// RunLocalPlugin accepts a registered ID, its reviewed revision and explicit
// input. The caller cannot supply code, an executable path or arguments.
func (a *App) RunLocalPlugin(id, revision, input string) (string, error) {
	h, err := a.localHost()
	if err != nil {
		return "", err
	}
	ctx, code, err := h.beginLocalRun(a.ctx, id, revision)
	if err != nil {
		return "", err
	}
	defer func() {
		h.mu.Lock()
		h.local.run.cancel()
		h.local.run = nil
		h.mu.Unlock()
	}()
	out, err := pluginwasm.Run(ctx, code, input)
	if err != nil {
		return "", err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if ctx.Err() != nil {
		return "", errors.New("tool stopped before it could return a result")
	}
	if _, err := h.local.currentBytes(h.local.plugins[id].status.Local); err != nil {
		return "", err
	}
	return out, nil
}
