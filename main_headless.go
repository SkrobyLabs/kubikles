//go:build headless

package main

import (
	"embed"
	"flag"

	"kubikles/internal/app"
	"kubikles/pkg/crashlog"
)

//go:embed all:frontend/dist
var assets embed.FS

var serverPort = flag.Int("port", 8080, "Port for server")

func main() {
	if runMCPServer() {
		return
	}
	flag.Parse()

	// Initialize crash logging
	cleanup := crashlog.Init()
	defer cleanup()
	defer crashlog.LogPanic()

	app.RunServer(assets, *serverPort, "Headless Server Mode")
}
