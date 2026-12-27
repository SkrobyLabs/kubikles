// Code split from prometheus.go; see that file for the Prometheus types and detection.
package k8s

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"

	"k8s.io/client-go/kubernetes"
)

const (
	maxMetricResponse = 16 << 20
	maxMetricSeries   = 10000
	maxMetricPoints   = 11000 // covers the legacy 365 day window at hourly resolution
)

// One transport belongs to a single verified selection and generation.
// Coalesce only identical in-flight requests. Cancel the upstream request
// when its last consumer leaves, without canceling other charts.
type metricTransport struct {
	client kubernetes.Interface
	prefix string
	mu     sync.Mutex
	calls  map[string]*metricCall
}
type metricCall struct {
	done    chan struct{}
	cancel  context.CancelFunc
	waiting int
	data    []byte
	err     error
}

func (t *metricTransport) share(ctx context.Context, key string, fetch func(context.Context) ([]byte, error)) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	t.mu.Lock()
	if t.calls == nil {
		t.calls = map[string]*metricCall{}
	}
	call := t.calls[key]
	if call == nil {
		request, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		call = &metricCall{done: make(chan struct{}), cancel: cancel}
		t.calls[key] = call
		go func() {
			defer cancel()
			call.data, call.err = fetch(request)
			t.mu.Lock()
			if t.calls[key] == call {
				delete(t.calls, key)
			}
			close(call.done)
			t.mu.Unlock()
		}()
	}
	call.waiting++
	t.mu.Unlock()
	select {
	case <-ctx.Done():
		t.mu.Lock()
		call.waiting--
		if call.waiting == 0 {
			if t.calls[key] == call {
				delete(t.calls, key)
			}
			call.cancel()
		}
		t.mu.Unlock()
		return nil, ctx.Err()
	case <-call.done:
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return call.data, call.err
	}
}

func (c *Client) metricClient(contextName string, info *PrometheusInfo) (kubernetes.Interface, error) {
	if info != nil && info.transport != nil {
		return info.transport.client, nil
	}
	return c.getClientsetForContext(contextName)
}

func (c *Client) queryPrometheusRawWithContext(ctx context.Context, contextName string, info *PrometheusInfo, path string, params map[string]string) ([]byte, error) {
	if info == nil {
		return nil, errors.New("missing metrics source")
	}
	if path != "api/v1/query" && path != "api/v1/query_range" {
		return nil, errors.New("unsupported metrics operation")
	}
	endpoint := MetricEndpoint{Namespace: info.Namespace, Service: info.Service, Port: info.Port, Backend: Prometheus}
	if _, err := endpoint.Prefix(); err != nil {
		return nil, err
	}
	cs, err := c.metricClient(contextName, info)
	if err != nil {
		return nil, err
	}
	if info.transport != nil {
		path = strings.TrimPrefix(info.transport.prefix+"/"+path, "/")
	}
	form := url.Values{}
	for k, v := range params {
		form.Set(k, v)
	}
	body := form.Encode()
	service := fmt.Sprintf("%s:%d", info.Service, info.Port)
	fetch := func(ctx context.Context) ([]byte, error) {
		stream, err := cs.CoreV1().RESTClient().Post().Namespace(info.Namespace).Resource("services").
			Name(service).SubResource("proxy").Suffix(path).SetHeader("Accept", rawJSONAccept).
			SetHeader("Content-Type", "application/x-www-form-urlencoded").Body([]byte(body)).MaxRetries(0).Stream(ctx)
		if err != nil {
			return nil, fmt.Errorf("query %s/%s: %w", info.Namespace, service, err)
		}
		defer stream.Close()
		data, err := io.ReadAll(io.LimitReader(stream, maxMetricResponse+1))
		if err != nil {
			return nil, err
		}
		if len(data) > maxMetricResponse {
			return nil, errors.New("metrics response exceeds 16 MiB")
		}
		if bytes.HasPrefix(bytes.TrimSpace(data), []byte("<")) {
			return nil, errors.New("metrics endpoint returned HTML, check the Service and login requirements")
		}
		return data, nil
	}
	if info.transport == nil {
		return fetch(ctx)
	}
	return info.transport.share(ctx, path+"?"+body, fetch)
}

func decodeMetrics(data []byte, expected string) (*PrometheusQueryResult, error) {
	var result PrometheusQueryResult
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, fmt.Errorf("invalid metrics response: %w", err)
	}
	if result.Status != "success" {
		return nil, fmt.Errorf("metrics query failed: %.80s %.300s", result.ErrorType, result.Error)
	}
	if result.Data.ResultType != expected {
		return nil, fmt.Errorf("expected %s metrics response", expected)
	}
	if len(result.Data.Result) > maxMetricSeries {
		return nil, errors.New("too many metric series")
	}
	for _, series := range result.Data.Result {
		if len(series.Values) > maxMetricPoints {
			return nil, errors.New("too many data points per series")
		}
	}
	return &result, nil
}

// QueryPrometheus executes an instant query against Prometheus
func (c *Client) QueryPrometheus(contextName string, info *PrometheusInfo, query string) (*PrometheusQueryResult, error) {
	return c.QueryPrometheusWithContext(context.Background(), contextName, info, query)
}

// QueryPrometheusWithContext executes an instant query against Prometheus with cancellation support
func (c *Client) QueryPrometheusWithContext(ctx context.Context, contextName string, info *PrometheusInfo, query string) (*PrometheusQueryResult, error) {
	params := map[string]string{
		"query": query,
	}

	data, err := c.queryPrometheusRawWithContext(ctx, contextName, info, "api/v1/query", params)
	if err != nil {
		return nil, err
	}

	return decodeMetrics(data, "vector")
}

// QueryPrometheusRangeWithContext executes a range query against Prometheus with cancellation support
func (c *Client) QueryPrometheusRangeWithContext(ctx context.Context, contextName string, info *PrometheusInfo, query string, start, end time.Time, step time.Duration) (*PrometheusQueryResult, error) {
	if step < time.Second || !end.After(start) || end.Sub(start)/step >= maxMetricPoints {
		return nil, errors.New("invalid or excessive metrics range")
	}
	params := map[string]string{
		"query": query,
		"start": fmt.Sprintf("%d", start.Unix()),
		"end":   fmt.Sprintf("%d", end.Unix()),
		"step":  fmt.Sprintf("%d", int(step.Seconds())),
	}

	data, err := c.queryPrometheusRawWithContext(ctx, contextName, info, "api/v1/query_range", params)
	if err != nil {
		return nil, err
	}

	return decodeMetrics(data, "matrix")
}

// calculateMetricsStep computes a rounded Prometheus step interval for the given time range and target data points.
func calculateMetricsStep(start, end time.Time, maxDataPoints int) time.Duration {
	duration := end.Sub(start)
	step := duration / time.Duration(maxDataPoints)
	if step < 15*time.Second {
		step = 15 * time.Second
	}
	switch {
	case step < 30*time.Second:
		step = 15 * time.Second
	case step < time.Minute:
		step = 30 * time.Second
	case step < 5*time.Minute:
		step = time.Minute
	case step < 15*time.Minute:
		step = 5 * time.Minute
	case step < 30*time.Minute:
		step = 15 * time.Minute
	case step < time.Hour:
		step = 30 * time.Minute
	default:
		step = time.Hour
	}
	return step
}
