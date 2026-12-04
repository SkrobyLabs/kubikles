package rows

import (
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"kubikles/pkg/store"
)

func nextRunOf(t *testing.T, schedule string, tz *string, suspend bool, now time.Time) (string, int64) {
	t.Helper()
	obj := &batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Namespace: "ns", Name: "cj"},
		Spec: batchv1.CronJobSpec{Schedule: schedule, TimeZone: tz, Suspend: &suspend}}
	r := NewRow(&store.Entry{UID: "u", Namespace: "ns", Name: "cj", Obj: obj}, nil, now)
	return cronJobNextRun(&r)
}

func strPtr(s string) *string { return &s }

// The next run follows Kubernetes: robfig/cron ParseStandard in spec.timeZone, else UTC.
func TestCronJobNextRunFollowsKubernetes(t *testing.T) {
	now := time.Date(2025, 6, 1, 12, 0, 0, 0, time.UTC)
	at := func(y int, m time.Month, d, h, mi int, loc *time.Location) int64 {
		return time.Date(y, m, d, h, mi, 0, 0, loc).UnixMilli()
	}
	budapest, _ := time.LoadLocation("Europe/Budapest")
	newYork, _ := time.LoadLocation("America/New_York")

	cases := []struct {
		name     string
		schedule string
		tz       *string
		now      time.Time
		text     string
		at       int64
	}{
		{"utc by default", "0 15 * * *", nil, now, "3h", at(2025, 6, 1, 15, 0, time.UTC)},
		{"time zone", "0 15 * * *", strPtr("Europe/Budapest"), now, "1h", at(2025, 6, 1, 15, 0, budapest)},
		{"empty time zone is utc", "0 15 * * *", strPtr(""), now, "3h", at(2025, 6, 1, 15, 0, time.UTC)},
		{"every", "@every 1h", nil, now, "1h", now.Add(time.Hour).UnixMilli()},
		{"every minutes", "@every 90s", nil, now, "1m", now.Add(90 * time.Second).UnixMilli()},
		{"hourly macro", "@hourly", nil, now, "1h", at(2025, 6, 1, 13, 0, time.UTC)},
		{"daily macro", "@daily", nil, now, "12h", at(2025, 6, 2, 0, 0, time.UTC)},
		{"midnight macro", "@midnight", nil, now, "12h", at(2025, 6, 2, 0, 0, time.UTC)},
		{"weekly macro", "@weekly", nil, now, "6d 12h", at(2025, 6, 8, 0, 0, time.UTC)},
		{"monthly macro", "@monthly", nil, now, "29d 12h", at(2025, 7, 1, 0, 0, time.UTC)},
		{"yearly macro", "@yearly", nil, now, "213d 12h", at(2026, 1, 1, 0, 0, time.UTC)},
		{"names", "30 9 * JUN MON-FRI", nil, now, "21h 30m", at(2025, 6, 2, 9, 30, time.UTC)},
		{"month name list", "0 0 1 jan,jul *", nil, now, "29d 12h", at(2025, 7, 1, 0, 0, time.UTC)},
		// Both day fields restricted: either may match (2025-06-01 is a Sunday, the 15th a Sunday too).
		{"day of month or weekday", "0 0 15 * mon", nil, now, "12h", at(2025, 6, 2, 0, 0, time.UTC)},
		// A star-step day field counts as a wildcard in Kubernetes: the weekday alone decides.
		{"star step day of month", "0 0 */1 * mon", nil, now, "12h", at(2025, 6, 2, 0, 0, time.UTC)},
		{"star step with a restricted weekday is and", "0 0 */2 * mon", nil, now, "12h", at(2025, 6, 2, 0, 0, time.UTC)},
		// robfig/cron does not run a job whose wall time is skipped by the clocks: 02:30 does not exist on
		// 2025-03-09 in New York, so the next run is the following day's 02:30.
		{"daylight saving gap", "30 2 * * *", strPtr("America/New_York"), time.Date(2025, 3, 9, 0, 0, 0, 0, newYork), "1d 1h", at(2025, 3, 10, 2, 30, newYork)},
		{"leap day within five years", "0 0 29 2 *", nil, now, "1002d 12h", at(2028, 2, 29, 0, 0, time.UTC)},
	}
	for _, c := range cases {
		text, got := nextRunOf(t, c.schedule, c.tz, false, c.now)
		if text != c.text || got != c.at {
			t.Errorf("%s: %q -> %q at %d, want %q at %d", c.name, c.schedule, text, got, c.text, c.at)
		}
	}
}

func TestCronJobNextRunInvalidAndFixedTexts(t *testing.T) {
	now := time.Date(2025, 6, 1, 12, 0, 0, 0, time.UTC)
	invalid := []string{
		"not a schedule", "* * * *", "* * * * * *", "0 0 * * * *", "@weekdays", "@minutely", "@secondly", "@every", "@every nope",
		"61 * * * *", "* 24 * * *", "*/0 * * * *", "0 0 * * 7",
		// Valid syntax with no run within about five years: the bound that keeps hostile schedules cheap.
		"0 0 30 2 *", "0 0 31 4 *",
	}
	for _, s := range invalid {
		if text, at := nextRunOf(t, s, nil, false, now); text != "Invalid schedule" || at != 0 {
			t.Errorf("%q -> %q %d, want Invalid schedule", s, text, at)
		}
	}
	if text, _ := nextRunOf(t, "0 * * * *", strPtr("Not/AZone"), false, now); text != "Invalid schedule" {
		t.Errorf("an unknown time zone must show as invalid, got %q", text)
	}
	if text, at := nextRunOf(t, "0 * * * *", nil, true, now); text != "Suspended" || at != 0 {
		t.Errorf("suspended -> %q %d", text, at)
	}
	if text, _ := nextRunOf(t, "", nil, false, now); text != "No schedule" {
		t.Errorf("empty schedule -> %q", text)
	}
	// A TZ prefix in the schedule is handled like robfig does.
	if text, at := nextRunOf(t, "CRON_TZ=Europe/Budapest 0 15 * * *", nil, false, now); text != "1h" || at != time.Date(2025, 6, 1, 13, 0, 0, 0, time.UTC).UnixMilli() {
		t.Errorf("CRON_TZ prefix -> %q %d", text, at)
	}
}

// The search for a next run stops after five years, so a hostile schedule costs a bounded amount of work.
func TestCronJobNextRunIsBounded(t *testing.T) {
	now := time.Date(2025, 6, 1, 12, 0, 0, 0, time.UTC)
	start := time.Now()
	for i := 0; i < 200; i++ {
		nextRunOf(t, "59 23 31 2 *", nil, false, now)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("200 impossible schedules took %s", d)
	}
}

func TestFormatCountdown(t *testing.T) {
	cases := map[int64]string{
		0: "0s", 999: "0s", 59_000: "59s", 60_000: "1m", 3_599_000: "59m", 3_600_000: "1h", 5_400_000: "1h 30m",
		86_399_000: "23h 59m", 86_400_000: "1d", 90_000_000: "1d 1h", 2_592_000_000: "30d",
	}
	for ms, want := range cases {
		if got := formatCountdown(ms); got != want {
			t.Errorf("formatCountdown(%d) = %q, want %q", ms, got, want)
		}
	}
}
