package app

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"time"

	"kubikles/internal/pluginlink"
)

// A URL resolves to either a choice of published files or one reviewed
// plugin. Only the host retains the asset IDs, expected digests and bytes.
type LocalPluginURLReview struct {
	Token           string             `json:"token"`
	Repository      string             `json:"repository,omitempty"`
	Tag             string             `json:"tag,omitempty"`
	Assets          []pluginlink.Asset `json:"assets,omitempty"`
	Plugin          *PluginStatus      `json:"plugin,omitempty"`
	CurrentRevision string             `json:"currentRevision,omitempty"`
}

// Each entry point supplies one of a pasted address, a reviewed menu choice,
// or an installed plugin and its expected revision. Never persist raw input.
type linkRequest struct {
	address          string
	menuToken, asset string
	id, revision     string
}

type linkSession struct {
	cancel          context.CancelFunc
	selection       pluginlink.Selection
	menuToken       string
	token           string
	id              string
	currentRevision string
	release         LocalPluginRelease
	data            []byte
}

var errExpiredLink = errors.New("this review is no longer current. Open the plugin link again")

func (a *App) PreviewLocalPluginFromURL(address string) (*LocalPluginURLReview, error) {
	return a.reviewLink(linkRequest{address: address})
}

func (a *App) PreviewLocalPluginURLAsset(token, name string) (*LocalPluginURLReview, error) {
	if token == "" || name == "" {
		return nil, errExpiredLink
	}
	return a.reviewLink(linkRequest{menuToken: token, asset: name})
}

// CheckLocalPluginURLUpdate returns nil when the installed bytes are current.
// No network access happens on startup, rescan or a permission change.
func (a *App) CheckLocalPluginURLUpdate(id, revision string) (*LocalPluginURLReview, error) {
	if id == "" || revision == "" {
		return nil, errors.New("choose an installed version to check")
	}
	return a.reviewLink(linkRequest{id: id, revision: revision})
}

func (h *pluginHost) checkDownload(id, revision string) (LocalPluginRelease, error) {
	install, err := h.checkInstalledRelease(id, revision)
	if err != nil {
		return LocalPluginRelease{}, err
	}
	if install.Pinned {
		return LocalPluginRelease{}, errors.New("unpin this version to check for updates")
	}
	if install.Current.Download == nil {
		return LocalPluginRelease{}, errors.New("this plugin was not installed from a URL")
	}
	if _, _, err := h.local.cachedRelease(id, install.Current); err != nil {
		return LocalPluginRelease{}, err
	}
	return install.Current, nil
}

// Supersede an older request before releasing the host lock. Only one review
// can be applied, even if two downloads finish in the opposite order.
func (h *pluginHost) beginLink(parent context.Context, s *linkSession) (context.Context, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.local
	if reason := r.manager.ReadOnlyReason; reason != "" {
		return nil, errors.New(reason)
	}
	previous := r.linkReview
	if s.menuToken != "" {
		if previous == nil || previous.menuToken != s.menuToken {
			return nil, errExpiredLink
		}
		s.selection = previous.selection
	}
	if s.id != "" {
		current, err := h.checkDownload(s.id, s.currentRevision)
		if err != nil {
			return nil, err
		}
		s.release = current
	}
	if previous != nil {
		previous.cancel()
	}
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	s.cancel = cancel
	r.linkReview = s
	return ctx, nil
}

func (a *App) reviewLink(req linkRequest) (*LocalPluginURLReview, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	s := &linkSession{menuToken: req.menuToken, id: req.id, currentRevision: req.revision}
	ctx, err := h.beginLink(a.ctx, s)
	if err != nil {
		return nil, err
	}
	defer s.cancel()
	client := h.local.links
	selection := s.selection
	if req.menuToken == "" {
		if req.id != "" {
			req.address = s.release.Download.UpdateURL()
		}
		selection, err = client.Resolve(ctx, req.address)
		if err != nil {
			return nil, err
		}
		switch {
		case len(selection.Assets) == 1:
			req.asset = selection.Assets[0].Name
		case req.id != "":
			req.asset = s.release.File
			if !slices.ContainsFunc(selection.Assets, func(asset pluginlink.Asset) bool { return asset.Name == req.asset }) {
				return nil, errors.New("the asset name changed. Use Add plugin to choose a file from the release")
			}
		default:
			return h.offerAssets(s, selection)
		}
	}
	file, err := client.Download(ctx, selection, req.asset)
	if err != nil {
		return nil, err
	}
	return h.reviewDownload(s, file)
}

func (h *pluginHost) offerAssets(s *linkSession, selection pluginlink.Selection) (*LocalPluginURLReview, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.local.linkReview != s {
		return nil, errExpiredLink
	}
	s.selection, s.menuToken = selection, rand.Text()
	return &LocalPluginURLReview{
		Token: s.menuToken, Repository: selection.Repository,
		Tag: selection.Tag, Assets: slices.Clone(selection.Assets),
	}, nil
}

func (h *pluginHost) reviewDownload(s *linkSession, file pluginlink.File) (*LocalPluginURLReview, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.local.linkReview != s {
		return nil, errExpiredLink
	}
	p, err := h.local.parse(file.Name, file.Data)
	if err != nil {
		return nil, err
	}
	id, revision := s.id, s.currentRevision
	if id != "" {
		if _, err := h.checkDownload(id, revision); err != nil {
			return nil, err
		}
		if p.status.ID != id {
			return nil, errors.New("the download has a different plugin ID. Check the release before installing it")
		}
		if p.status.Local.Revision == revision {
			return nil, nil
		}
	} else {
		id = p.status.ID
		revision = h.prefs.Catalog[id].Current.Revision
	}
	hash := p.status.Local.Revision
	release := LocalPluginRelease{File: file.Name, Revision: hash, Version: file.Source.Version(hash), Download: &file.Source}
	change, err := h.prepareChange(id, revision, release, file.Data)
	if err != nil {
		return nil, err
	}
	s.token, s.id, s.currentRevision = rand.Text(), id, revision
	s.release, s.data = release, file.Data
	return &LocalPluginURLReview{Token: s.token, Plugin: &change.status, CurrentRevision: revision}, nil
}

// Install from the exact bytes reviewed, even if the URL has changed since.
// Recheck policy, installed revision, pin and artifact under the same lock.
func (a *App) InstallLocalPluginFromURL(token string) ([]PluginStatus, error) {
	h, err := a.localHost()
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.local.linkReview
	if s == nil || token == "" || s.token != token {
		return nil, errExpiredLink
	}
	change, err := h.prepareChange(s.id, s.currentRevision, s.release, s.data)
	if err != nil {
		return nil, err
	}
	list, err := h.applyRelease(a, s.id, change)
	if err == nil {
		h.local.linkReview = nil
	}
	return list, err
}
