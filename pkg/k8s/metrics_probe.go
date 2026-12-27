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
	CPUHistory      string `json:"cpuHistory,omitempty"`
	MemoryHistory   string `json:"memoryHistory,omitempty"`
	CoverageProblem string `json:"coverageProblem,omitempty"`
	CoverageAt      int64  `json:"coverageAt,omitempty"`
	Instant         bool   `json:"instant"`
	Range           bool   `json:"range"`
	CPU             bool   `json:"cpu"`
	Memory          bool   `json:"memory"`
	SampleAt        int64  `json:"sampleAt,omitempty"`
	VerifiedAt      int64  `json:"verifiedAt,omitempty"`
	Problem         string `json:"problem,omitempty"`
	RangeProblem    string `json:"rangeProblem,omitempty"`
	UsageProblem    string `json:"usageProblem,omitempty"`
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

// SampleHistory is only run for an explicit Service test. Probe workload
// timestamps at one point each day. A successful vector(1) range cannot
// establish whether a server still has any old workload series.
func (c *Client) SampleHistory(ctx context.Context, name string, info *PrometheusInfo, check *MetricCheck) {
	if !check.Range || info == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	end := time.Now().Truncate(time.Second)
	check.CoverageAt = end.UnixMilli()
	for _, series := range []struct {
		name string
		days *string
	}{
		{"container_cpu_usage_seconds_total", &check.CPUHistory},
		{"container_memory_working_set_bytes", &check.MemoryHistory},
	} {
		q := `max(timestamp(` + series.name + `{container!="",container!="POD",pod!=""}))`
		result, err := c.QueryPrometheusRangeWithContext(ctx, name, info, q, end.Add(-30*24*time.Hour), end, 24*time.Hour)
		if err != nil {
			check.CoverageProblem = metricFailure(err)
			continue
		}
		var values [][]any
		if len(result.Data.Result) > 0 {
			values = result.Data.Result[0].Values
		}
		*series.days = dailyCoverage(values, end)
	}
}

// Indices 0..30 correspond to 30 days ago through today. Ignore stale
// extrapolations, clock skew beyond a minute and invalid response pairs.
func dailyCoverage(values [][]any, end time.Time) string {
	var days [31]byte
	for i := range days {
		days[i] = '0'
	}
	for _, pair := range values {
		sample, ok := metricNumber(pair)
		if !ok || sample <= 0 {
			continue
		}
		at, ok := pair[0].(float64)
		if !ok || math.IsNaN(at) || math.IsInf(at, 0) || at-sample > 300 || at-sample < -60 {
			continue
		}
		seconds := float64(end.Unix()) - at
		if seconds < 0 || seconds > 30*86400 || math.Mod(seconds, 86400) != 0 {
			continue
		}
		days[30-int(seconds/86400)] = '1'
	}
	return string(days[:])
}
