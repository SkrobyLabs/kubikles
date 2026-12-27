package k8s

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// Each capability is tested separately. An instant query is insufficient
// evidence for either a history chart or a fresh workload sample.
type MetricCheck struct {
	Instant      bool   `json:"instant"`
	Range        bool   `json:"range"`
	CPU          bool   `json:"cpu"`
	Memory       bool   `json:"memory"`
	SampleAt     int64  `json:"sampleAt,omitempty"`
	VerifiedAt   int64  `json:"verifiedAt,omitempty"`
	Problem      string `json:"problem,omitempty"`
	RangeProblem string `json:"rangeProblem,omitempty"`
	UsageProblem string `json:"usageProblem,omitempty"`
}

func (check MetricCheck) Fresh(now time.Time) bool {
	age := now.Sub(time.UnixMilli(check.SampleAt))
	return check.Instant && check.CPU && check.Memory && age < 5*time.Minute && age >= -time.Minute
}

func metricNumber(pair []any) (float64, bool) {
	if len(pair) != 2 {
		return 0, false
	}
	s, ok := pair[1].(string)
	if !ok {
		return 0, false
	}
	n, err := strconv.ParseFloat(s, 64)
	return n, err == nil && !math.IsNaN(n) && !math.IsInf(n, 0)
}

func metricFailure(err error) string {
	switch {
	case apierrors.IsForbidden(err), apierrors.IsUnauthorized(err):
		return "Access denied to the Kubernetes Service proxy"
	case apierrors.IsServiceUnavailable(err):
		return "Metrics Service unreachable through the Kubernetes API"
	case errors.Is(err, context.DeadlineExceeded), apierrors.IsTimeout(err):
		return "Metrics endpoint timed out"
	case errors.Is(err, context.Canceled):
		return "Metrics request cancelled"
	}
	return fmt.Sprintf("%.260s", err.Error())
}

func (c *Client) testMetricInstant(ctx context.Context, name string, info *PrometheusInfo) error {
	result, err := c.QueryPrometheusWithContext(ctx, name, info, "vector(1)")
	if err != nil {
		return err
	}
	if len(result.Data.Result) == 1 {
		if v, ok := metricNumber(result.Data.Result[0].Value); ok && v == 1 {
			return nil
		}
	}
	return errors.New("unexpected result from instant query")
}

func (c *Client) VerifyMetrics(ctx context.Context, name string, info *PrometheusInfo) MetricCheck {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := c.testMetricInstant(ctx, name, info); err != nil {
		return MetricCheck{Problem: metricFailure(err)}
	}
	now := time.Now()
	result := MetricCheck{Instant: true, VerifiedAt: now.UnixMilli()}
	history, err := c.QueryPrometheusRangeWithContext(ctx, name, info, "vector(1)", now.Add(-2*time.Minute), now, time.Minute)
	if err != nil {
		result.RangeProblem = metricFailure(err)
	} else {
		if len(history.Data.Result) == 1 && len(history.Data.Result[0].Values) > 0 {
			n, ok := metricNumber(history.Data.Result[0].Values[0])
			result.Range = ok && n == 1
		}
		if !result.Range {
			result.RangeProblem = "Unexpected result from range query"
		}
	}
	// Use the source timestamp of the series, not the time vector(1) ran.
	// Keep only the older timestamp so both CPU and memory must be fresh.
	for _, series := range []struct {
		name    string
		present *bool
	}{
		{"container_cpu_usage_seconds_total", &result.CPU},
		{"container_memory_working_set_bytes", &result.Memory},
	} {
		q := `max(timestamp(` + series.name + `{container!="",container!="POD",pod!=""}))`
		data, err := c.QueryPrometheusWithContext(ctx, name, info, q)
		if err != nil {
			result.UsageProblem = metricFailure(err)
			continue
		}
		if len(data.Data.Result) == 0 {
			continue
		}
		sample, ok := metricNumber(data.Data.Result[0].Value)
		if !ok || sample <= 0 {
			continue
		}
		*series.present = true
		at := int64(sample * 1000)
		if result.SampleAt == 0 || at < result.SampleAt {
			result.SampleAt = at
		}
	}
	if result.UsageProblem == "" {
		if !result.CPU || !result.Memory {
			result.UsageProblem = "Missing CPU or memory series"
		} else if !result.Fresh(now) {
			result.UsageProblem = "Stale CPU or memory samples"
		}
	}
	return result
}
