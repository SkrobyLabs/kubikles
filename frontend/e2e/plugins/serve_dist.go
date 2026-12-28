//go:build e2e

// Run from frontend after npm run build. Only the compressed UI is served.
// Playwright injects the fixture bridge, so no cluster client is started.
package main

import (
	"log"
	"net"
	"net/http"
	"os"
	"time"

	"kubikles/pkg/compressedassets"
)

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: go run ./e2e/plugins/serve_dist.go PORT")
	}
	if _, err := os.Stat("dist/index.html"); err != nil {
		log.Fatal("run npm run build first: ", err)
	}
	server := &http.Server{
		Addr:              net.JoinHostPort("127.0.0.1", os.Args[1]),
		Handler:           compressedassets.GzipAwareFileServer(os.DirFS("dist")),
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Fatal(server.ListenAndServe())
}
