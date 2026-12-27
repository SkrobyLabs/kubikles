package k8s

import (
	"bufio"
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// FlowTimelineEntry represents a single entry in the flow timeline
type FlowTimelineEntry struct {
	Timestamp   time.Time `json:"timestamp"`
	EntryType   string    `json:"entryType"`   // "event", "log", "restart", "change", "gap"
	Severity    string    `json:"severity"`    // "info", "warning", "error"
	ResourceRef string    `json:"resourceRef"` // "Pod/api-abc"
	Kind        string    `json:"kind"`        // "Pod", "Service", etc.
	Name        string    `json:"name"`
	Namespace   string    `json:"namespace"`
	Message     string    `json:"message"`
	Details     string    `json:"details,omitempty"`
	Container   string    `json:"container,omitempty"`
	Source      string    `json:"source,omitempty"`
}

// FlowTimelineRequest specifies what timeline to fetch
type FlowTimelineRequest struct {
	ResourceType    string `json:"resourceType"`
	Namespace       string `json:"namespace"`
	Name            string `json:"name"`
	DurationMinutes int    `json:"durationMinutes"`
	MaxEntries      int    `json:"maxEntries"`
	IncludeLogs     bool   `json:"includeLogs"`
}

// resourceRef identifies a resource for event fetching
type resourceRef struct {
	Kind      string
	Name      string
	Namespace string
}

// Error patterns to detect in logs
var errorPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)\berror\b`),
	regexp.MustCompile(`(?i)\bfailed\b`),
	regexp.MustCompile(`(?i)\bfailure\b`),
	regexp.MustCompile(`(?i)\bexception\b`),
	regexp.MustCompile(`(?i)\bpanic\b`),
	regexp.MustCompile(`(?i)\bfatal\b`),
	regexp.MustCompile(`(?i)\btimeout\b`),
	regexp.MustCompile(`(?i)\brefused\b`),
	regexp.MustCompile(`(?i)\bunauthorized\b`),
	regexp.MustCompile(`(?i)\bdenied\b`),
}

// GetFlowTimeline fetches a unified timeline of events and logs for a resource and its dependencies
func (c *Client) GetFlowTimeline(req FlowTimelineRequest) ([]FlowTimelineEntry, error) {
	cs, err := c.getClientset()
	if err != nil {
		return nil, fmt.Errorf("failed to get clientset: %w", err)
	}

	// Set defaults
	if req.MaxEntries <= 0 {
		req.MaxEntries = 200
	}
	if req.DurationMinutes == 0 {
		req.DurationMinutes = 10
	}

	duration := time.Duration(req.DurationMinutes) * time.Minute
	cutoff := time.Now().Add(-duration)
	ctx := context.Background()

	// 1. Get dependency graph to find related resources (empty context = current)
	graph, err := c.GetResourceDependencies("", req.ResourceType, req.Namespace, req.Name)
	if err != nil {
		return nil, fmt.Errorf("failed to get dependencies: %w", err)
	}

	// 2. Extract unique resource references from graph
	refs := extractResourceRefs(graph)

	// Add the root resource itself
	refs = append(refs, resourceRef{
		Kind:      capitalizeKind(req.ResourceType),
		Name:      req.Name,
		Namespace: req.Namespace,
	})

	// Deduplicate refs
	refs = deduplicateRefs(refs)

	// Limit concurrent reads, especially for large dependency graphs.
	var entries []FlowTimelineEntry
	var mu sync.Mutex
	var wg sync.WaitGroup
	limit := make(chan struct{}, 8)
	for _, ref := range refs {
		limit <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-limit }()
			rows := c.getEventsForResource(ctx, cs, ref, cutoff)
			if ref.Kind == "Pod" {
				rows = append(rows, recentPodActivity(ctx, cs, ref, cutoff, req.IncludeLogs)...)
			}
			mu.Lock()
			entries = append(entries, rows...)
			mu.Unlock()
		}()
	}
	wg.Wait()
	sort.Slice(entries, func(i, j int) bool {
		return entries[i].Timestamp.After(entries[j].Timestamp)
	})
	// Coverage notices never displace observations from the time window.
	var kept []FlowTimelineEntry
	for _, row := range entries {
		if row.EntryType == "gap" {
			kept = append(kept, row)
		} else if req.MaxEntries > 0 {
			kept = append(kept, row)
			req.MaxEntries--
		}
	}
	entries = kept
	return entries, nil
}

// extractResourceRefs gets unique resource references from a dependency graph
func extractResourceRefs(graph *DependencyGraph) []resourceRef {
	var refs []resourceRef
	for _, node := range graph.Nodes {
		if node.IsSummary {
			continue // Skip summary nodes
		}
		refs = append(refs, resourceRef{
			Kind:      node.Kind,
			Name:      node.Name,
			Namespace: node.Namespace,
		})
	}
	return refs
}

// deduplicateRefs removes duplicate resource references
func deduplicateRefs(refs []resourceRef) []resourceRef {
	seen := make(map[string]bool)
	var result []resourceRef
	for _, ref := range refs {
		key := fmt.Sprintf("%s/%s/%s", ref.Kind, ref.Namespace, ref.Name)
		if !seen[key] {
			seen[key] = true
			result = append(result, ref)
		}
	}
	return result
}

// capitalizeKind converts resource type to Kind (e.g., "pod" -> "Pod")
func capitalizeKind(resourceType string) string {
	kindMap := map[string]string{
		"pod":                   "Pod",
		"deployment":            "Deployment",
		"service":               "Service",
		"configmap":             "ConfigMap",
		"secret":                "Secret",
		"ingress":               "Ingress",
		"statefulset":           "StatefulSet",
		"daemonset":             "DaemonSet",
		"replicaset":            "ReplicaSet",
		"job":                   "Job",
		"cronjob":               "CronJob",
		"persistentvolumeclaim": "PersistentVolumeClaim",
		"persistentvolume":      "PersistentVolume",
		"serviceaccount":        "ServiceAccount",
		"namespace":             "Namespace",
		"node":                  "Node",
		"hpa":                   "HorizontalPodAutoscaler",
		"pdb":                   "PodDisruptionBudget",
		"networkpolicy":         "NetworkPolicy",
	}
	if kind, ok := kindMap[strings.ToLower(resourceType)]; ok {
		return kind
	}
	// Default: capitalize first letter
	if len(resourceType) > 0 {
		return strings.ToUpper(resourceType[:1]) + resourceType[1:]
	}
	return resourceType
}

// getEventsForResource fetches Kubernetes events for a specific resource
func (c *Client) getEventsForResource(ctx context.Context, cs kubernetes.Interface, ref resourceRef, cutoff time.Time) []FlowTimelineEntry {
	var entries []FlowTimelineEntry

	// Build field selector for involved object
	fieldSelector := fmt.Sprintf("involvedObject.name=%s,involvedObject.kind=%s", ref.Name, ref.Kind)

	namespace := ref.Namespace
	if namespace == "" {
		namespace = "default"
	}

	events, err := cs.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{
		FieldSelector: fieldSelector,
	})
	if err != nil {
		return []FlowTimelineEntry{timelineGap(ref, "Events", "", readState(err))}
	}

	for _, e := range events.Items {
		eventTime := e.LastTimestamp.Time
		if e.Series != nil && e.Series.LastObservedTime.Time.After(eventTime) {
			eventTime = e.Series.LastObservedTime.Time
		}
		if eventTime.IsZero() {
			eventTime = e.EventTime.Time
		}
		if eventTime.IsZero() {
			eventTime = e.FirstTimestamp.Time
		}

		// Skip events older than cutoff
		if eventTime.Before(cutoff) {
			continue
		}

		severity := "info"
		if e.Type == "Warning" {
			severity = "warning"
		}

		// Check message for error indicators
		msgLower := strings.ToLower(e.Message)
		if strings.Contains(msgLower, "error") || strings.Contains(msgLower, "failed") ||
			strings.Contains(msgLower, "backoff") || strings.Contains(msgLower, "unhealthy") {
			severity = "error"
		}

		entries = append(entries, FlowTimelineEntry{
			Timestamp:   eventTime,
			EntryType:   "event",
			Severity:    severity,
			ResourceRef: fmt.Sprintf("%s/%s", ref.Kind, ref.Name),
			Kind:        ref.Kind,
			Name:        ref.Name,
			Namespace:   ref.Namespace,
			Message:     fmt.Sprintf("%s: %s", e.Reason, e.Message),
			Details:     formatEventDetails(e),
		})
	}

	return entries
}

// formatEventDetails creates a detailed string for an event
func formatEventDetails(e corev1.Event) string {
	count := e.Count
	if e.Series != nil {
		count = e.Series.Count
	}
	details := []string{
		fmt.Sprintf("Reason: %s", e.Reason),
		fmt.Sprintf("Message: %s", e.Message),
		fmt.Sprintf("Count: %d", count),
		fmt.Sprintf("Source: %s/%s", e.Source.Component, e.Source.Host),
	}
	return strings.Join(details, "\n")
}

func readState(err error) string {
	switch {
	case apierrors.IsForbidden(err), apierrors.IsUnauthorized(err):
		return "denied"
	case apierrors.IsNotFound(err):
		return "missing"
	default:
		return "unavailable"
	}
}

func timelineGap(ref resourceRef, source, container, state string) FlowTimelineEntry {
	return FlowTimelineEntry{EntryType: "gap", Source: source, Message: source + " " + state,
		Severity: "warning", Kind: ref.Kind, ResourceRef: ref.Kind + "/" + ref.Name,
		Name: ref.Name, Namespace: ref.Namespace, Container: container}
}

// A last termination is the only recorded boundary we have for a restart.
// Do not synthesize one time per restart from the cumulative count.
func recentPodActivity(ctx context.Context, cs kubernetes.Interface, ref resourceRef, cutoff time.Time, logs bool) []FlowTimelineEntry {
	pod, err := cs.CoreV1().Pods(ref.Namespace).Get(ctx, ref.Name, metav1.GetOptions{})
	if err != nil {
		rows := []FlowTimelineEntry{timelineGap(ref, "Pod status", "", readState(err))}
		if logs {
			rows = append(rows, timelineGap(ref, "Logs", "", "unavailable"))
		}
		return rows
	}
	var rows []FlowTimelineEntry
	for _, group := range [][]corev1.ContainerStatus{pod.Status.InitContainerStatuses, pod.Status.ContainerStatuses, pod.Status.EphemeralContainerStatuses} {
		for _, status := range group {
			if status.RestartCount == 0 {
				continue
			}
			last := status.LastTerminationState.Terminated
			if last == nil || last.FinishedAt.IsZero() {
				rows = append(rows, timelineGap(ref, "Restart time", status.Name, "unavailable"))
				continue
			}
			if last.FinishedAt.Time.Before(cutoff) {
				continue
			}
			rows = append(rows, FlowTimelineEntry{
				Timestamp: last.FinishedAt.Time, EntryType: "restart", Severity: "warning",
				Kind: ref.Kind, ResourceRef: ref.Kind + "/" + ref.Name, Name: ref.Name, Namespace: ref.Namespace, Container: status.Name,
				Message: fmt.Sprintf("Last termination · %s (exit %d) · restarts %d", last.Reason, last.ExitCode, status.RestartCount),
			})
		}
	}
	if !logs {
		return rows
	}
	for _, container := range pod.Spec.Containers {
		opts := &corev1.PodLogOptions{Container: container.Name, Timestamps: true,
			SinceTime: &metav1.Time{Time: cutoff}, TailLines: int64Ptr(500)}
		stream, err := cs.CoreV1().Pods(ref.Namespace).GetLogs(ref.Name, opts).Stream(ctx)
		if err != nil {
			rows = append(rows, timelineGap(ref, "Logs", container.Name, readState(err)))
			continue
		}
		scanner := bufio.NewScanner(stream)
		scanner.Buffer(nil, 1024*1024)
		var missingTime bool
		for scanner.Scan() {
			timestamp, content := parseLogTimestamp(scanner.Text())
			if timestamp.IsZero() {
				missingTime = true
				continue
			}
			if timestamp.Before(cutoff) {
				continue
			}
			for _, pattern := range errorPatterns {
				if !pattern.MatchString(content) {
					continue
				}
				rows = append(rows, FlowTimelineEntry{Timestamp: timestamp, EntryType: "log", Severity: "error",
					Kind: ref.Kind, ResourceRef: ref.Kind + "/" + ref.Name, Name: ref.Name, Namespace: ref.Namespace, Container: container.Name,
					Message: truncateString(content, 200), Details: content})
				break
			}
		}
		stream.Close()
		if scanner.Err() != nil {
			rows = append(rows, timelineGap(ref, "Logs", container.Name, "interrupted"))
		}
		if missingTime {
			rows = append(rows, timelineGap(ref, "Logs", container.Name, "missing timestamps"))
		}
	}
	return rows
}

// parseLogTimestamp extracts timestamp from a log line with Kubernetes timestamp prefix
func parseLogTimestamp(line string) (time.Time, string) {
	// Kubernetes log format: 2006-01-02T15:04:05.999999999Z <content>
	if len(line) < 21 {
		return time.Time{}, line
	}

	// Find the space after timestamp
	spaceIdx := strings.Index(line, " ")
	if spaceIdx < 20 || spaceIdx > 35 {
		return time.Time{}, line
	}

	timestampStr := line[:spaceIdx]
	content := line[spaceIdx+1:]

	// Parse timestamp
	t, err := time.Parse(time.RFC3339Nano, timestampStr)
	if err != nil {
		// Try without nanoseconds
		t, err = time.Parse(time.RFC3339, timestampStr)
		if err != nil {
			return time.Time{}, line
		}
	}

	return t, content
}

// lifecycleReasons maps K8s event reasons to severity levels for metrics chart markers
var lifecycleReasons = map[string]string{
	// Error
	"OOMKilling":                "error",
	"BackOff":                   "error",
	"Failed":                    "error",
	"FailedScheduling":          "error",
	"FailedMount":               "error",
	"FailedAttachVolume":        "error",
	"Unhealthy":                 "error",
	"Evicted":                   "error",
	"ExceededGracePeriod":       "error",
	"FailedPreStopHook":         "error",
	"PreemptionByKubeScheduler": "error",
	// Warning
	"Killing":            "warning",
	"Preempting":         "warning",
	"FailedBinding":      "warning",
	"InsufficientMemory": "warning",
	"InsufficientCPU":    "warning",
	"NodeNotReady":       "warning",
	// Info
	"Pulled":            "info",
	"Created":           "info",
	"Started":           "info",
	"Scheduled":         "info",
	"SuccessfulCreate":  "info",
	"ScalingReplicaSet": "info",
}

// GetLifecycleMarkers returns lifecycle event markers for a resource within a time window.
// These are used to overlay vertical lines on metrics charts.
func (c *Client) GetLifecycleMarkers(namespace, name, kind string, since time.Duration) ([]LifecycleMarker, error) {
	cs, err := c.getClientset()
	if err != nil {
		return []LifecycleMarker{}, err
	}

	ctx := context.Background()
	cutoff := time.Now().Add(-since)
	resolvedKind := capitalizeKind(kind)

	fieldSelector := fmt.Sprintf("involvedObject.name=%s,involvedObject.kind=%s", name, resolvedKind)

	// For cluster-scoped resources (empty namespace), query across all namespaces
	queryNamespace := namespace
	if queryNamespace == "" {
		queryNamespace = metav1.NamespaceAll
	}

	events, err := cs.CoreV1().Events(queryNamespace).List(ctx, metav1.ListOptions{
		FieldSelector: fieldSelector,
	})
	if err != nil {
		return []LifecycleMarker{}, err
	}

	var markers []LifecycleMarker
	for _, e := range events.Items {
		severity, ok := lifecycleReasons[e.Reason]
		if !ok {
			continue
		}

		eventTime := e.LastTimestamp.Time
		if e.Series != nil && e.Series.LastObservedTime.Time.After(eventTime) {
			eventTime = e.Series.LastObservedTime.Time
		}
		if eventTime.IsZero() {
			eventTime = e.EventTime.Time
		}
		if eventTime.IsZero() {
			eventTime = e.FirstTimestamp.Time
		}

		if eventTime.Before(cutoff) {
			continue
		}

		markers = append(markers, LifecycleMarker{
			Timestamp: eventTime.UnixMilli(),
			Reason:    e.Reason,
			Severity:  severity,
			Message:   truncateString(e.Message, 200),
			Kind:      resolvedKind,
		})
	}

	// Sort chronologically
	sort.Slice(markers, func(i, j int) bool {
		return markers[i].Timestamp < markers[j].Timestamp
	})

	if markers == nil {
		markers = []LifecycleMarker{}
	}

	return markers, nil
}

// truncateString truncates a string to maxLen characters
func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen-3] + "..."
}

// int64Ptr returns a pointer to an int64
func int64Ptr(i int64) *int64 {
	return &i
}
