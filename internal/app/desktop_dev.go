//go:build !headless && !production

package app

import "os"

func init() {
	useFrontendDevServer = os.Getenv("FRONTEND_DEVSERVER_URL") != ""
}
