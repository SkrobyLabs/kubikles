package app

import (
	"context"
	"embed"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"kubikles/pkg/bulk"
	"kubikles/pkg/crashlog"
	"kubikles/pkg/events"
	"kubikles/pkg/server"
)

// RunServer starts the HTTP/WebSocket server mode and returns when it stops.
// The desktop build (with the -server flag) and the headless build use it.
func RunServer(assets embed.FS, port int, label string) {
	fmt.Printf("Kubikles - %s\n", label)
	fmt.Printf("Starting server on port %d...\n", port)

	// Create app instance
	app := NewApp()

	// Create server with generated switch-based dispatcher (enables DCE)
	var extraHosts []string
	if v := os.Getenv("KUBIKLES_ALLOWED_HOSTS"); v != "" {
		extraHosts = strings.Split(v, ",")
	}
	srv := server.New(NewAppMethodCaller(app), assets, port).
		WithBulk(app.newBulkHandler(true, bulk.NewHostChecker(extraHosts)))

	// Set up the app's event emitter to use the server's WebSocket broadcast
	app.SetEmitter(events.EmitterFunc(func(name string, data ...interface{}) {
		if len(data) > 0 {
			srv.EmitEvent(name, data[0])
		} else {
			srv.EmitEvent(name, nil)
		}
	}))

	// Create context that cancels on interrupt
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Handle shutdown signals
	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigChan
		fmt.Println("\nShutting down...")
		cancel()
	}()

	// Initialize app
	app.startupServerMode(ctx)
	app.startPlugins(nil)

	// Register disconnect listeners for session cleanup
	for _, listener := range app.getDisconnectListeners() {
		srv.AddDisconnectListener(listener)
	}

	// Run server (blocks until context is canceled)
	if err := srv.Run(ctx); err != nil {
		crashlog.LogFatal("Server error: %v", err)
	}

	// Clean up resources (port forwards, terminal sessions, hosts file, etc.)
	app.shutdown(ctx)
}
