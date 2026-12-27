// Package plugincatalog ships the offline release index and its exact artifacts.
// The host validates each entry before showing it or installing any bytes.
package plugincatalog

import "embed"

//go:embed catalog.json incident-notes.json team-ownership.yaml resource-name.wasm releases/*.json releases/*.yaml releases/*.wasm
var Files embed.FS
