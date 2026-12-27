package rows

import (
	"reflect"
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"kubikles/pkg/store"
)

// job builds a Job entry; a zero start leaves the job unstarted, a zero completion leaves it running.
func jobEntry(name string, start, completion time.Time) *store.Entry {
	obj := &batchv1.Job{ObjectMeta: metav1.ObjectMeta{
		Namespace: "default", Name: name, UID: types.UID("uid-" + name), ResourceVersion: "1",
		CreationTimestamp: metav1.NewTime(t0),
	}}
	if !start.IsZero() {
		st := metav1.NewTime(start)
		obj.Status.StartTime = &st
	}
	if !completion.IsZero() {
		ct := metav1.NewTime(completion)
		obj.Status.CompletionTime = &ct
	}
	return &store.Entry{UID: string(obj.UID), Namespace: "default", Name: name, RV: "1", Obj: obj}
}

func orderNames(t *testing.T, env *testEnv, id string) []string {
	t.Helper()
	w := windowIDs(t, env, id, 0, 50, 0)
	out := make([]string, len(w.Order))
	for i, uid := range w.Order {
		out[i] = w.Rows[uid].Name
	}
	return out
}

// The duration of a running job is measured to the current time, so the order of a list sorted by
// duration follows the clock on the time tick (not only when an object changes), and running jobs
// order consistently by start time.
func TestRunningJobDurationFollowsTheClock(t *testing.T) {
	env := newEnv(t)
	now := env.clock.Now()
	sh := env.p.shard("jobs")
	sh.upsert(jobEntry("finished", now.Add(-20*time.Minute), now.Add(-10*time.Minute))) // ran 10m
	sh.upsert(jobEntry("run-old", now.Add(-5*time.Minute), time.Time{}))                // 5m so far
	sh.upsert(jobEntry("run-new", now.Add(-1*time.Minute), time.Time{}))                // 1m so far
	sh.upsert(jobEntry("unstarted", time.Time{}, time.Time{}))                          // 0

	res, err := env.m.Open(ViewSpec{ViewID: "j", ClientToken: "t", Type: "jobs", Namespaces: []string{"*"},
		Sort: SortSpec{Key: "duration", Dir: "desc"}, Columns: []string{"name", "duration"}})
	if err != nil {
		t.Fatal(err)
	}
	if got, want := orderNames(t, env, res.ViewID), []string{"finished", "run-old", "run-new", "unstarted"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("initial order %v, want %v", got, want)
	}

	// Without a tick nothing is re-measured.
	env.clock.Advance(7 * time.Minute)
	if got, want := orderNames(t, env, res.ViewID), []string{"finished", "run-old", "run-new", "unstarted"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("order moved without a tick: %v", got)
	}

	// 7 minutes later run-old has run 12m (longer than the finished 10m), run-new 8m.
	env.m.TimeTick()
	if got, want := orderNames(t, env, res.ViewID), []string{"run-old", "finished", "run-new", "unstarted"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("order after the tick %v, want %v", got, want)
	}

	// Later still the newer running job passes the finished one too, behind the older running job.
	env.clock.Advance(4 * time.Minute)
	env.m.TimeTick()
	if got, want := orderNames(t, env, res.ViewID), []string{"run-old", "run-new", "finished", "unstarted"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("order after the second tick %v, want %v", got, want)
	}

	// Ascending is the exact reverse for these distinct durations.
	asc := SortSpec{Key: "duration", Dir: "asc"}
	if _, err := env.m.Update(res.ViewID, ViewPatch{Sort: &asc}); err != nil {
		t.Fatal(err)
	}
	if got, want := orderNames(t, env, res.ViewID), []string{"unstarted", "finished", "run-new", "run-old"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("ascending order %v, want %v", got, want)
	}
}

// A view that neither shows, sorts nor filters by a clock column does no clock work and sends nothing on a tick.
func TestClockTickIsQuietWhenNothingReadsTheClock(t *testing.T) {
	env := newEnv(t)
	now := env.clock.Now()
	env.p.shard("jobs").upsert(jobEntry("run", now.Add(-time.Minute), time.Time{}))
	res, err := env.m.Open(ViewSpec{ViewID: "q", ClientToken: "t", Type: "jobs", Namespaces: []string{"*"},
		Sort: SortSpec{Key: "age", Dir: "desc"}, Columns: []string{"name", "age"}})
	if err != nil {
		t.Fatal(err)
	}
	env.m.TakeNotices()
	env.clock.Advance(time.Minute)
	env.m.TimeTick()
	if n := env.m.TakeNotices(); len(n) != 0 {
		t.Fatalf("a tick notified %v", n)
	}
	st, _ := env.m.State(res.ViewID)
	if st.Version != res.State.Version {
		t.Fatalf("version moved %d -> %d", res.State.Version, st.Version)
	}
}

// A running job's displayed duration cell is refreshed on the tick when the column is projected.
func TestClockTickRefreshesProjectedCells(t *testing.T) {
	env := newEnv(t)
	now := env.clock.Now()
	env.p.shard("jobs").upsert(jobEntry("run", now.Add(-time.Minute), time.Time{}))
	res, err := env.m.Open(ViewSpec{ViewID: "c", ClientToken: "t", Type: "jobs", Namespaces: []string{"*"},
		Sort: SortSpec{Key: "age", Dir: "desc"}, Columns: []string{"name", "duration"}})
	if err != nil {
		t.Fatal(err)
	}
	durationOf := func() interface{} {
		w := windowIDs(t, env, res.ViewID, 0, 5, 0)
		for _, r := range w.Rows {
			return r.C[1]
		}
		return nil
	}
	if got := durationOf(); got != float64(60000) {
		t.Fatalf("duration %v", got)
	}
	env.clock.Advance(90 * time.Second)
	env.m.TimeTick()
	if got := durationOf(); got != float64(150000) {
		t.Fatalf("duration after the tick %v", got)
	}
}

func cronJobEntry(name, schedule string, suspend bool) *store.Entry {
	obj := &batchv1.CronJob{
		ObjectMeta: metav1.ObjectMeta{Namespace: "default", Name: name, UID: types.UID("uid-" + name), ResourceVersion: "1", CreationTimestamp: metav1.NewTime(t0)},
		Spec:       batchv1.CronJobSpec{Schedule: schedule, Suspend: &suspend},
	}
	return &store.Entry{UID: string(obj.UID), Namespace: "default", Name: name, RV: "1", Obj: obj}
}

// The time until a cron job's next run is re-evaluated on every time tick: the text, the instant
// the client counts down to, and the position of a list sorted by it; suspended cron jobs keep
// their fixed text.
func TestCronJobNextRunFollowsTheClock(t *testing.T) {
	env := newEnv(t) // the clock starts at 2025-06-01 12:00:00 UTC
	sh := env.p.shard("cronjobs")
	sh.upsert(cronJobEntry("hourly", "0 * * * *", false))      // 13:00, in 1h
	sh.upsert(cronJobEntry("half", "30 12 * * *", false))      // 12:30, in 30m
	sh.upsert(cronJobEntry("daily", "0 0 * * *", false))       // tomorrow 00:00, in 12h
	sh.upsert(cronJobEntry("paused", "*/5 * * * *", true))     // Suspended
	sh.upsert(cronJobEntry("broken", "not a schedule", false)) // Invalid schedule

	res, err := env.m.Open(ViewSpec{ViewID: "cj", ClientToken: "t", Type: "cronjobs", Namespaces: []string{"*"},
		Sort: SortSpec{Key: "name", Dir: "asc"}, Columns: []string{"name", "nextRun", "nextRunAt"}})
	if err != nil {
		t.Fatal(err)
	}
	texts := func() map[string]string {
		w := windowIDs(t, env, res.ViewID, 0, 20, 0)
		out := map[string]string{}
		for _, r := range w.Rows {
			out[r.Name] = r.C[1].(string)
		}
		return out
	}
	want := map[string]string{"hourly": "1h", "half": "30m", "daily": "12h", "paused": "Suspended", "broken": "Invalid schedule"}
	if got := texts(); !reflect.DeepEqual(got, want) {
		t.Fatalf("next run texts %v, want %v", got, want)
	}

	env.clock.Advance(45 * time.Minute) // 12:45: half has passed once, hourly in 15m, daily in 11h 15m
	env.m.TimeTick()
	want = map[string]string{"hourly": "15m", "half": "23h 45m", "daily": "11h 15m", "paused": "Suspended", "broken": "Invalid schedule"}
	if got := texts(); !reflect.DeepEqual(got, want) {
		t.Fatalf("next run texts after the tick %v, want %v", got, want)
	}
	// The instant moved with the schedule, not with the clock.
	w := windowIDs(t, env, res.ViewID, 0, 20, 0)
	for _, r := range w.Rows {
		switch r.Name {
		case "hourly":
			if at := r.C[2].(float64); at != float64(time.Date(2025, 6, 1, 13, 0, 0, 0, time.UTC).UnixMilli()) {
				t.Errorf("hourly nextRunAt %v", at)
			}
		case "paused", "broken":
			if r.C[2].(float64) != 0 {
				t.Errorf("%s nextRunAt %v", r.Name, r.C[2])
			}
		}
	}

	// Sorted by the text, the order is the string order at the last evaluation, re-sorted on a tick.
	asc := SortSpec{Key: "nextRun", Dir: "asc"}
	if _, err := env.m.Update(res.ViewID, ViewPatch{Sort: &asc}); err != nil {
		t.Fatal(err)
	}
	if got, want := orderNames(t, env, res.ViewID), []string{"daily", "hourly", "half", "broken", "paused"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("order %v, want %v", got, want)
	}
	env.clock.Advance(20 * time.Minute) // 13:05: hourly next in 55m, half in 23h 25m, daily in 10h 55m
	env.m.TimeTick()
	// "10h 55m" < "23h 25m" < "55m" as text: the tick moved hourly behind half.
	if got, want := orderNames(t, env, res.ViewID), []string{"daily", "half", "hourly", "broken", "paused"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("order after the second tick %v, want %v", got, want)
	}
}

func TestFailedJobDurationStopsAtTerminalCondition(t *testing.T) {
	e := jobEntry("failed", t0, time.Time{})
	job := e.Obj.(*batchv1.Job)
	job.Status.Conditions = []batchv1.JobCondition{{Type: batchv1.JobFailed, Status: "True", LastTransitionTime: metav1.NewTime(t0.Add(time.Minute))}}
	if got := jobDurationMs(&Row{E: e, Now: t0.Add(time.Hour)}); got != 60000 {
		t.Fatalf("got %d ms", got)
	}
}
