package rows

import (
	"fmt"
	"strconv"
	"time"

	"github.com/robfig/cron/v3"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"

	"kubikles/pkg/store"
)

func init() { MustRegister(cronJobsSpec()) }

func cronJobObj(r *Row) *batchv1.CronJob {
	o, _ := r.E.Obj.(*batchv1.CronJob)
	return o
}

func cronJobPodSpec(r *Row) *corev1.PodSpec {
	if o := cronJobObj(r); o != nil {
		return &o.Spec.JobTemplate.Spec.Template.Spec
	}
	return nil
}

func cronJobContainers(r *Row) []corev1.Container {
	if ps := cronJobPodSpec(r); ps != nil {
		return ps.Containers
	}
	return nil
}

func cronJobSuspended(r *Row) bool {
	o := cronJobObj(r)
	return o != nil && o.Spec.Suspend != nil && *o.Spec.Suspend
}

func cronJobHistoryLimit(r *Row, pick func(*batchv1.CronJobSpec) *int32, fallback int) int {
	if o := cronJobObj(r); o != nil {
		if p := pick(&o.Spec); p != nil {
			return int(*p)
		}
	}
	return fallback
}

func cronJobLastSchedule(r *Row) string {
	if o := cronJobObj(r); o != nil {
		return jobTimeString(o.Status.LastScheduleTime)
	}
	return ""
}

func cronJobActive(r *Row) int {
	if o := cronJobObj(r); o != nil {
		return len(o.Status.Active)
	}
	return 0
}

// cronJobNextRun is the next run of a cron job at the row's evaluation time, with Kubernetes'
// semantics (the CronJob controller parses the schedule with robfig/cron ParseStandard and
// evaluates it in spec.timeZone, else in the controller manager's zone, UTC on almost every
// cluster): "Suspended", "No schedule", "Invalid schedule" (an unparsable schedule or time zone, or
// no run within about five years), or the time until the next run. at is that run in milliseconds
// since the epoch, 0 when there is none. The local preview uses the same time zone selection.
func cronJobNextRun(r *Row) (text string, at int64) {
	if cronJobSuspended(r) {
		return "Suspended", 0
	}
	o := cronJobObj(r)
	if o == nil || o.Spec.Schedule == "" {
		return "No schedule", 0
	}
	sched, err := cron.ParseStandard(o.Spec.Schedule)
	if err != nil {
		return "Invalid schedule", 0
	}
	loc := time.UTC
	if tz := o.Spec.TimeZone; tz != nil && *tz != "" {
		l, err := time.LoadLocation(*tz)
		if err != nil {
			return "Invalid schedule", 0
		}
		loc = l
	}
	// robfig's Next gives up after five years and returns the zero time.
	next := sched.Next(r.Now.In(loc))
	if next.IsZero() {
		return "Invalid schedule", 0
	}
	return formatCountdown(next.UnixMilli() - r.Now.UnixMilli()), next.UnixMilli()
}

// formatCountdown is formatDuration in CronJobList.tsx: the time until a future moment, in the
// two largest units that matter.
func formatCountdown(ms int64) string {
	seconds := floorDiv(ms, 1000)
	if seconds < 60 {
		return strconv.FormatInt(seconds, 10) + "s"
	}
	minutes := floorDiv(seconds, 60)
	if minutes < 60 {
		return strconv.FormatInt(minutes, 10) + "m"
	}
	hours := floorDiv(minutes, 60)
	remMinutes := minutes % 60
	if hours < 24 {
		if remMinutes > 0 {
			return fmt.Sprintf("%dh %dm", hours, remMinutes)
		}
		return strconv.FormatInt(hours, 10) + "h"
	}
	days := floorDiv(hours, 24)
	remHours := hours % 24
	if remHours > 0 {
		return fmt.Sprintf("%dd %dh", days, remHours)
	}
	return strconv.FormatInt(days, 10) + "d"
}

func floorDiv(a, b int64) int64 {
	q := a / b
	if (a%b != 0) && ((a < 0) != (b < 0)) {
		q--
	}
	return q
}

func withPredefined(c Column, values ...string) Column {
	c.Predefined = values
	return c
}

func cronJobsSpec() *Spec {
	text := func(key string, filter FilterType, f func(r *Row) string) Column {
		return Column{Key: key, Kind: KindString, CellType: "string", FilterType: filter,
			Cell: func(r *Row) interface{} { return f(r) }}
	}
	cols := []Column{
		nameColumn(),
		namespaceColumn(),
		text("schedule", FilterSelect, func(r *Row) string {
			if o := cronJobObj(r); o != nil {
				return o.Spec.Schedule
			}
			return ""
		}),
		text("timeZone", FilterSelect, func(r *Row) string {
			if o := cronJobObj(r); o != nil && o.Spec.TimeZone != nil {
				return *o.Spec.TimeZone
			}
			return ""
		}),
		withPredefined(text("suspend", FilterSelect, func(r *Row) string {
			if cronJobSuspended(r) {
				return "Yes"
			}
			return "No"
		}), "true", "false"),
		text("lastRun", FilterSelect, cronJobLastSchedule),
		text("nextRun", FilterSelect, func(r *Row) string { t, _ := cronJobNextRun(r); return t }),
		ageColumn(creationAge),
		workloadIntColumn("activeJobs", cronJobActive),
		text("concurrencyPolicy", FilterSelect, func(r *Row) string {
			if o := cronJobObj(r); o != nil && o.Spec.ConcurrencyPolicy != "" {
				return string(o.Spec.ConcurrencyPolicy)
			}
			return "Allow"
		}),
		workloadIntColumn("successfulJobsLimit", func(r *Row) int {
			return cronJobHistoryLimit(r, func(s *batchv1.CronJobSpec) *int32 { return s.SuccessfulJobsHistoryLimit }, 3)
		}),
		workloadIntColumn("failedJobsLimit", func(r *Row) int {
			return cronJobHistoryLimit(r, func(s *batchv1.CronJobSpec) *int32 { return s.FailedJobsHistoryLimit }, 1)
		}),
		text("image", FilterSelect, func(r *Row) string { return firstImage(cronJobContainers(r)) }),
		// Display-only: the Next Run text counts down on the client from this instant, and the
		// Image cell summarises every container's image.
		{Key: "nextRunAt", Kind: KindNumber, CellType: "number", FilterType: FilterNone,
			Cell: func(r *Row) interface{} { _, at := cronJobNextRun(r); return float64(at) }},
		text("imageList", FilterNone, func(r *Row) string { return imageLines(cronJobContainers(r)) }),
	}

	spec := func(r *Row) *corev1.PodSpec {
		if ps := cronJobPodSpec(r); ps != nil {
			return ps
		}
		return &corev1.PodSpec{}
	}
	count := func(name string, aliases []string, f func(r *Row) int) SearchField {
		return SearchField{Name: name, Aliases: aliases, Extract: func(r *Row) string { return strconv.Itoa(f(r)) }}
	}
	search := append(commonSearchFields(),
		SearchField{Name: "schedule", Aliases: []string{"cron"}, Extract: func(r *Row) string {
			if o := cronJobObj(r); o != nil {
				return o.Spec.Schedule
			}
			return ""
		}},
		SearchField{Name: "suspend", Aliases: []string{"suspended", "paused"}, Extract: func(r *Row) string {
			return strconv.FormatBool(cronJobSuspended(r))
		}},
		SearchField{Name: "concurrencypolicy", Aliases: []string{"concurrency"}, Extract: func(r *Row) string {
			if o := cronJobObj(r); o != nil && o.Spec.ConcurrencyPolicy != "" {
				return string(o.Spec.ConcurrencyPolicy)
			}
			return "Allow"
		}},
		SearchField{Name: "lastscheduled", Aliases: []string{"lastrun", "lastschedule"}, Extract: cronJobLastSchedule},
		count("successfuljobs", []string{"successhistory"}, func(r *Row) int {
			return cronJobHistoryLimit(r, func(s *batchv1.CronJobSpec) *int32 { return s.SuccessfulJobsHistoryLimit }, 3)
		}),
		count("failedjobs", []string{"failhistory"}, func(r *Row) int {
			return cronJobHistoryLimit(r, func(s *batchv1.CronJobSpec) *int32 { return s.FailedJobsHistoryLimit }, 1)
		}),
		count("activejobs", []string{"active", "running"}, cronJobActive),
		SearchField{Name: "image", Aliases: []string{"images"}, Extract: func(r *Row) string {
			return joinSpace(containerImages(allContainers(spec(r))))
		}},
		SearchField{Name: "container", Aliases: []string{"containers"}, Extract: func(r *Row) string {
			return joinSpace(containerNames(allContainers(spec(r))))
		}},
		SearchField{Name: "serviceaccount", Aliases: []string{"sa"}, Extract: func(r *Row) string { return spec(r).ServiceAccountName }},
	)

	return &Spec{
		Type:       "cronjobs",
		Namespaced: true,
		Needs:      store.ModeFull, // spec and status are not metadata
		Columns:    cols,
		Search:     search,
		// The time until the next run moves with the clock while the object does not. Suspended
		// cron jobs and the ones without a usable schedule show fixed text.
		Clocks: []ClockSource{{Columns: []string{"nextRun", "nextRunAt"}, Live: func(r *Row) bool {
			o := cronJobObj(r)
			return o != nil && !cronJobSuspended(r) && o.Spec.Schedule != ""
		}}},
		Notes: "The nextRunAt and imageList columns exist only in view mode (hidden by default): nextRunAt is the next run as an absolute time (0 without one), " +
			"so the Next Run text counts down on the client whatever the zone, and imageList carries every container's image for the Image cell. " +
			"Intentional difference from the legacy list: Next Run follows Kubernetes. The schedule is parsed like the CronJob controller does (robfig/cron ParseStandard: five fields, names, @hourly style macros and @every) " +
			"and evaluated in spec.timeZone, else in UTC (the controller manager's zone on almost every cluster); an unknown time zone, an invalid schedule, or a schedule with no run in five years (0 0 30 2 *) shows Invalid schedule. " +
			"The legacy list used the cron-parser library in the browser's zone, which accepts and rejects different schedules (six fields, @weekdays, day 7 of the week) and rejects @every. " +
			"Its sort order and filter values are the text at the last evaluation, as in the legacy list, but the view re-evaluates it for live cron jobs on every time tick (about every 30 seconds). " +
			"The client shows 'now' for a run whose time has passed until the next tick delivers the new instant, and counts down against the browser's clock, which in server mode may differ from the server's. " +
			"The Suspended filter lists the predefined values true and false (count 0) before Yes and No, as the legacy list does.",
	}
}
