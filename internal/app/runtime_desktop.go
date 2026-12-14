//go:build !headless

package app

// isHeadlessBuild selects server-appropriate runtime tuning.
const isHeadlessBuild = false
