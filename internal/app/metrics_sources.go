package app

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"sync"
	"time"

	"kubikles/pkg/k8s"
)

const (
	discoverMetrics = "metrics.discover"
	queryMetrics    = "metrics.query"
)

var prometheusPlugin = bundledPlugin{
	id: k8s.Prometheus, name: "Prometheus",
	description: "Discover Prometheus Services and read live and historical metrics through the Kubernetes API.",
	permissions: map[string]bool{discoverMetrics: true, queryMetrics: true},
}
var victoriaMetricsPlugin = bundledPlugin{
	id: k8s.VictoriaMetrics, name: "VictoriaMetrics",
	description: "Read metrics from VMSingle or a VMCluster tenant. Automatic discovery requires your permission.",
	permissions: map[string]bool{discoverMetrics: false, queryMetrics: true},
}

type MetricSource struct {
	ID       string             `json:"id"`
	Endpoint k8s.MetricEndpoint `json:"endpoint"`
	Evidence string             `json:"evidence"`
	Prefix   string             `json:"prefix"`
	Check    k8s.MetricCheck    `json:"check"`
}

type MetricChoice struct {
	Manual   bool   `json:"manual"`
	SourceID string `json:"sourceID"`
	Problem  string `json:"problem,omitempty"`
}

type MetricSources struct {
	Context        string         `json:"context"`
	Generation     uint64         `json:"generation"`
	Sources        []MetricSource `json:"sources"`
	Live           MetricChoice   `json:"live"` // fallback for Auto when Metrics Server is unavailable
	History        MetricChoice   `json:"history"`
	DiscoveryError string         `json:"discoveryError,omitempty"`
	ClusterChanged bool           `json:"clusterChanged"`
	Managed        bool           `json:"managed"`
}

// An absent endpoint means Auto. Preserve operator choices even when a grant
// is revoked or the endpoint temporarily stops answering.
type metricPreferences struct {
	Identity   string              `json:"identity"`
	Live       *k8s.MetricEndpoint `json:"live,omitempty"`
	History    *k8s.MetricEndpoint `json:"history,omitempty"`
	Cached     *k8s.MetricEndpoint `json:"cached,omitempty"` // previous Auto history source, including legacy detection
	CachedLive *k8s.MetricEndpoint `json:"cachedLive,omitempty"`
}

type metricResolver struct {
	mu         sync.Mutex
	generation uint64
	current    *metricSession
	prefs      map[string]metricPreferences
	path       string
	// Detached resolvers have separate query sessions but one writer for
	// metrics_sources.json. Lock order is detached resolver, then owner.
	preferenceOwner *metricResolver
}

type metricSession struct {
	ctx             context.Context
	cancel          context.CancelFunc
	generation      uint64
	name, identity  string
	managed         bool
	prefs           metricPreferences
	discover, query map[string]bool
	client          *k8s.Client
	resolver        *metricResolver
	resolveMu       sync.Mutex
	checkedAt       time.Time
	snapshot        MetricSources
	mu              sync.Mutex
	tested          map[string]verifiedMetricSource
	manualTests     []string
}

type verifiedMetricSource struct {
	source MetricSource
	target *k8s.PrometheusInfo
}

var errMetricSourceChanged = errors.New("metrics source changed, refresh the selection")

func (r *metricResolver) invalidateLocked() {
	if r.current != nil {
		r.current.cancel()
		r.current = nil
	}
	r.generation++
}

func (r *metricResolver) invalidate() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.invalidateLocked()
}

// Stop results from the old generation reaching mounted list views, then
// prompt the demand-driven pollers and charts to resolve again.
func (a *App) notifyMetricsChanged() {
	if o := a.overlays; o != nil {
		o.hub.InvalidateMetrics(a.GetCurrentContext())
		o.poller.Notify()
	}
	a.emitEvent("metrics-sources-changed", a.GetCurrentContext())
}

func (r *metricResolver) load(legacyPath string) error {
	if owner := r.preferenceOwner; owner != nil {
		owner.mu.Lock()
		defer owner.mu.Unlock()
		if err := owner.load(legacyPath); err != nil {
			return err
		}
		r.prefs = maps.Clone(owner.prefs)
		return nil
	}
	if r.prefs != nil {
		return nil
	}
	prefs := map[string]metricPreferences{}
	if legacyPath != "" {
		r.path = filepath.Join(filepath.Dir(legacyPath), "metrics_sources.json")
		data, err := os.ReadFile(r.path)
		if err == nil {
			if json.Unmarshal(data, &prefs) != nil || prefs == nil {
				return errors.New("cannot read metrics_sources.json, repair the file and retry")
			}
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	r.prefs = prefs
	return nil
}

func (r *metricResolver) save(name string, p metricPreferences) error {
	if owner := r.preferenceOwner; owner != nil {
		owner.mu.Lock()
		defer owner.mu.Unlock()
		if err := owner.save(name, p); err != nil {
			return err
		}
		r.prefs[name] = p
		return nil
	}
	next := maps.Clone(r.prefs)
	next[name] = p
	if r.path != "" {
		if err := writePrivateJSON(r.path, next); err != nil {
			return err
		}
	}
	r.prefs = next
	return nil
}

// Lock order is plugin host, then resolver. Never hold either lock for an
// API request. A session owns its permissions and its cancellation context.
func (a *App) metricSession(name string) (*metricSession, error) {
	if a.k8sClient == nil || a.plugins == nil {
		return nil, errors.New("metrics are unavailable")
	}
	a.plugins.mu.Lock()
	defer a.plugins.mu.Unlock()
	r := &a.metrics
	r.mu.Lock()
	defer r.mu.Unlock()
	active, identity := a.k8sClient.MetricsIdentity()
	if name == "" || name != active {
		return nil, errMetricSourceChanged
	}
	if s := r.current; s != nil && s.name == name && s.identity == identity {
		return s, nil
	}
	r.invalidateLocked()
	if err := r.load(a.prometheusConfigPath); err != nil {
		return nil, err
	}
	p, exists := r.prefs[name]
	if !exists {
		p.Identity = identity
		a.prometheusConfigMutex.RLock()
		legacy := a.prometheusConfigs[name]
		a.prometheusConfigMutex.RUnlock()
		if legacy != nil {
			e := k8s.MetricEndpoint{Backend: k8s.Prometheus, Namespace: legacy.Namespace, Service: legacy.Service, Port: legacy.Port}
			if legacy.DetectionMethod == "manual" {
				p.History = &e
			} else {
				p.Cached = &e
			}
		}
		// Remember the first cluster even in Auto. A context alias can be
		// reused for a different cluster without a change to its name.
		if a.plugins.desktop {
			if err := r.save(name, p); err != nil {
				return nil, err
			}
		} else {
			r.prefs[name] = p
		}
	}
	ctx, cancel := context.WithCancel(a.lifetime())
	s := &metricSession{resolver: r, name: name, identity: identity, client: a.k8sClient, generation: r.generation,
		ctx: ctx, cancel: cancel, prefs: p, managed: !a.plugins.desktop, discover: map[string]bool{}, query: map[string]bool{}, tested: map[string]verifiedMetricSource{}}
	for _, status := range a.plugins.statuses {
		if status.Active && (status.ID == k8s.Prometheus || status.ID == k8s.VictoriaMetrics) {
			s.discover[status.ID] = status.Permissions[discoverMetrics]
			s.query[status.ID] = status.Permissions[queryMetrics]
		}
	}
	r.current = s
	return s, nil
}

func (s *metricSession) valid() error {
	if s.ctx.Err() != nil {
		return errMetricSourceChanged
	}
	name, identity := s.client.MetricsIdentity()
	if name != s.name || identity != s.identity {
		return errMetricSourceChanged
	}
	return nil
}

func (s *metricSession) clusterChanged() bool {
	return s.prefs.Identity != "" && s.prefs.Identity != s.identity
}

func (s *metricSession) verify(ctx context.Context, src MetricSource) MetricSource {
	e := src.Endpoint
	src.Check = k8s.MetricCheck{}
	if src.ID == "" {
		src.ID = rand.Text()
	}
	prefix, err := e.Prefix()
	if err != nil {
		src.Check.Problem = err.Error()
		return src
	}
	src.Prefix = prefix
	if !s.query[e.Provider()] {
		src.Check.Problem = "Provider or Query metrics permission is off"
		return src
	}
	target, err := s.client.BindMetrics(s.name, e)
	if err != nil {
		src.Check.Problem = err.Error()
		return src
	}
	src.Check = s.client.VerifyMetrics(ctx, s.name, target)
	s.mu.Lock()
	if src.Check.Instant && ctx.Err() == nil {
		s.tested[src.ID] = verifiedMetricSource{src, target}
	} else {
		delete(s.tested, src.ID)
	}
	s.mu.Unlock()
	return src
}

// Keep discovery demand-driven. Refresh capability and sample checks on
// demand without relisting the cluster or invalidating an unchanged ID.
func (s *metricSession) resolve() (MetricSources, error) {
	s.resolveMu.Lock()
	defer s.resolveMu.Unlock()
	if err := s.valid(); err != nil {
		return MetricSources{}, err
	}
	if time.Since(s.checkedAt) < 2*time.Minute {
		return s.snapshot, nil
	}
	ctx, cancel := context.WithTimeout(s.ctx, 20*time.Second)
	defer cancel()
	snapshot := s.snapshot
	if s.checkedAt.IsZero() {
		snapshot = MetricSources{Context: s.name, Generation: s.generation, Sources: []MetricSource{}, Managed: s.managed, ClusterChanged: s.clusterChanged()}
		if snapshot.ClusterChanged {
			snapshot.DiscoveryError = "This context points to a different cluster. Review the cluster change before using metrics."
			return snapshot, nil
		}
		s.discoverSources(ctx, &snapshot)
	}
	// Published snapshots are immutable. A reader can still be rendering
	// the previous checks as the next set is being collected.
	sources := make([]MetricSource, len(snapshot.Sources))
	var wg sync.WaitGroup
	for worker := 0; worker < min(3, len(sources)); worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := worker; i < len(sources); i += 3 {
				sources[i] = s.verify(ctx, snapshot.Sources[i])
			}
		}()
	}
	wg.Wait()
	if err := s.valid(); err != nil {
		return MetricSources{}, err
	}
	snapshot.Sources = sources
	r := s.resolver
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.current != s {
		return MetricSources{}, errMetricSourceChanged
	}
	p := r.prefs[s.name]
	snapshot.History = chooseMetrics(sources, p.History, true, "", p.Cached)
	previous := p.CachedLive
	if previous == nil {
		previous = p.History
	}
	if previous == nil {
		previous = p.Cached
	}
	snapshot.Live = chooseMetrics(sources, p.Live, false, "", previous)
	// Cache only successful Auto choices. Hints must be reverified on
	// activation and never confer permission to discover or query.
	changed := false
	remember := func(choice MetricChoice, dest **k8s.MetricEndpoint) {
		if choice.Manual || choice.SourceID == "" {
			return
		}
		for _, src := range sources {
			if src.ID == choice.SourceID && (*dest == nil || **dest != src.Endpoint) {
				e := src.Endpoint
				*dest = &e
				changed = true
			}
		}
	}
	remember(snapshot.History, &p.Cached)
	remember(snapshot.Live, &p.CachedLive)
	if changed {
		if s.managed {
			r.prefs[s.name] = p
		} else if err := r.save(s.name, p); err != nil {
			snapshot.DiscoveryError = "Could not remember the automatic source: " + err.Error()
		}
	}
	s.snapshot, s.checkedAt = snapshot, time.Now()
	return snapshot, nil
}

func (s *metricSession) discoverSources(ctx context.Context, snapshot *MetricSources) {
	var candidates []k8s.MetricCandidate
	seen := map[k8s.MetricEndpoint]bool{}
	add := func(e *k8s.MetricEndpoint, why string) {
		if e == nil || seen[*e] {
			return
		}
		seen[*e] = true
		if e.Backend == k8s.VMCluster && e.Tenant != "" {
			// The populated row already offers editing the tenant. Hide
			// the unidentified placeholder for the same Service.
			placeholder := *e
			placeholder.Tenant = ""
			seen[placeholder] = true
		}
		candidates = append(candidates, k8s.MetricCandidate{Endpoint: *e, Evidence: why})
	}
	add(s.prefs.History, "Saved selection")
	add(s.prefs.Live, "Saved selection")
	for _, hint := range []*k8s.MetricEndpoint{s.prefs.Cached, s.prefs.CachedLive} {
		if hint != nil && s.discover[hint.Provider()] {
			add(hint, "Previously detected")
		}
	}
	discovered, err := s.client.DiscoverMetricServices(ctx, s.name, s.discover)
	if err != nil {
		snapshot.DiscoveryError = err.Error()
	}
	for _, item := range discovered {
		add(&item.Endpoint, item.Evidence)
	}
	for _, item := range candidates {
		snapshot.Sources = append(snapshot.Sources, MetricSource{Endpoint: item.Endpoint, Evidence: item.Evidence})
	}
}

func chooseMetrics(sources []MetricSource, manual *k8s.MetricEndpoint, history bool, provider string, prior *k8s.MetricEndpoint) MetricChoice {
	var eligible []string
	var preferred string
	for _, src := range sources {
		e := src.Endpoint
		if manual != nil && *manual != e || provider != "" && provider != e.Provider() {
			continue
		}
		check := src.Check
		problem := check.Problem
		switch {
		case problem != "":
		case !check.Instant:
			problem = "Instant queries unavailable"
		case history && !check.Range:
			problem = check.RangeProblem
		case !history && !check.Fresh(time.Now()):
			problem = check.UsageProblem
		case history && manual == nil && (!check.CPU || !check.Memory):
			problem = "Missing CPU or memory series"
		default:
			if manual != nil {
				return MetricChoice{Manual: true, SourceID: src.ID}
			}
			if prior != nil && e == *prior {
				preferred = src.ID
			}
			eligible = append(eligible, src.ID)
			continue
		}
		if manual != nil {
			if problem == "" {
				problem = "Metrics unavailable"
			}
			return MetricChoice{Manual: true, SourceID: src.ID, Problem: problem}
		}
	}
	if manual != nil {
		return MetricChoice{Manual: true, Problem: "Saved metrics source unavailable"}
	}
	if preferred != "" {
		return MetricChoice{SourceID: preferred}
	}
	if len(eligible) == 1 {
		return MetricChoice{SourceID: eligible[0]}
	}
	if len(eligible) > 1 {
		return MetricChoice{Problem: "Multiple verified sources. Choose one in Metrics → Settings."}
	}
	if history {
		return MetricChoice{Problem: "No verified range source. Review Metrics → Settings."}
	}
	return MetricChoice{Problem: "No verified source with fresh CPU and memory samples."}
}

func (a *App) GetMetricsSources(contextName string) (MetricSources, error) {
	s, err := a.metricSession(contextName)
	if err != nil {
		return MetricSources{}, err
	}
	return s.resolve()
}

func (a *App) RescanMetricsSources(contextName string) (MetricSources, error) {
	if contextName == "" || contextName != a.GetCurrentContext() {
		return MetricSources{}, errMetricSourceChanged
	}
	a.metrics.invalidate()
	a.notifyMetricsChanged()
	return a.GetMetricsSources(contextName)
}

func (a *App) TestMetricsService(contextName string, generation uint64, endpoint k8s.MetricEndpoint) (MetricSource, error) {
	s, err := a.metricSession(contextName)
	if err != nil {
		return MetricSource{}, err
	}
	if generation != s.generation || s.clusterChanged() {
		return MetricSource{}, errMetricSourceChanged
	}
	if _, err := endpoint.Prefix(); err != nil {
		return MetricSource{}, err
	}
	if !s.query[endpoint.Provider()] {
		return MetricSource{}, fmt.Errorf("enable %s and Query metrics in Settings → Plugins", endpoint.Provider())
	}
	src := s.verify(s.ctx, MetricSource{Endpoint: endpoint, Evidence: "Entered manually"})
	if src.Check.Instant {
		s.mu.Lock()
		verified := s.tested[src.ID]
		s.manualTests = append(s.manualTests, src.ID)
		if len(s.manualTests) > 16 {
			delete(s.tested, s.manualTests[0])
			s.manualTests = s.manualTests[1:]
		}
		s.mu.Unlock()
		s.client.SampleHistory(s.ctx, s.name, verified.target, &src.Check)
	}
	return src, s.valid()
}

// SelectMetricsSource only accepts IDs verified by this context and
// generation. The empty ID restores Auto for the chosen purpose.
func (a *App) SelectMetricsSource(contextName string, generation uint64, purpose, id string) error {
	s, err := a.metricSession(contextName)
	if err != nil {
		return err
	}
	if s.managed {
		return errors.New("metrics choices are managed on the server")
	}
	if s.generation != generation {
		return errMetricSourceChanged
	}
	p := s.prefs
	if s.clusterChanged() {
		if purpose != "confirm-cluster" || id != "" {
			return errMetricSourceChanged
		}
		p = metricPreferences{Identity: s.identity}
	} else {
		if purpose != "live" && purpose != "history" && purpose != "both" {
			return errors.New("choose live, history or both")
		}
		var endpoint *k8s.MetricEndpoint
		if id != "" {
			s.mu.Lock()
			verified, ok := s.tested[id]
			s.mu.Unlock()
			if !ok {
				return errors.New("test this Service before selecting it")
			}
			if purpose != "live" && !verified.source.Check.Range {
				return errors.New("range queries unavailable")
			}
			if purpose != "history" && !verified.source.Check.Fresh(time.Now()) {
				return errors.New("no fresh workload samples, test again")
			}
			endpoint = &verified.source.Endpoint
		}
		p.Identity = s.identity
		if purpose != "live" {
			p.History = endpoint
		}
		if purpose != "history" {
			p.Live = endpoint
		}

	}
	r := &a.metrics
	r.mu.Lock()
	if r.current != s || s.valid() != nil {
		r.mu.Unlock()
		return errMetricSourceChanged
	}
	if !s.clusterChanged() {
		old := r.prefs[s.name]
		p.Cached, p.CachedLive = old.Cached, old.CachedLive
		if purpose != "live" {
			p.Cached = nil
		}
		if purpose != "history" {
			p.CachedLive = nil
		}
	}
	if err := r.save(s.name, p); err != nil {
		r.mu.Unlock()
		return err
	}
	r.invalidateLocked()
	r.mu.Unlock()
	a.notifyMetricsChanged()
	return nil
}
