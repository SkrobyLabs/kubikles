package app

import (
	"errors"
	"testing"
)

func TestServerHasNoNativeDialogs(t *testing.T) {
	app := &App{}
	if app.ConfirmDialog("Delete", "Confirm") {
		t.Fatal("confirmed a native prompt in server mode")
	}
	if _, err := app.openFile(fileDialogOptions{}); !errors.Is(err, errDesktopDialog) {
		t.Fatalf("open file returned %v", err)
	}
	if err := app.SaveLogFile("log"); !errors.Is(err, errDesktopDialog) {
		t.Fatalf("save log returned %v", err)
	}
	app.openBrowserURL("https://example.org")
}

func TestDesktopDialogCancellation(t *testing.T) {
	app := &App{desktop: &desktopTools{
		saveFile: func(opts fileDialogOptions) (string, error) {
			if opts.DefaultFilename != "pod.log" || len(opts.Filters) != 2 || opts.Filters[0].Pattern != "*.log" {
				t.Errorf("unexpected options %+v", opts)
			}
			return "", nil
		},
		confirm: func(title, message, action string) bool { return false },
	}}
	if err := app.SavePodLogs("log", "pod.log"); err != nil {
		t.Fatalf("cancelled file save returned %v", err)
	}
	if app.ConfirmDialog("Delete", "Confirm") {
		t.Fatal("confirmed a cancelled dialog")
	}
}
