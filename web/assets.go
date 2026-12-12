// Package assets embeds the browser files served under /static/. It lives
// next to static/ because go:embed cannot reach parent directories; serving
// and hashing are in internal/web.
package assets

import "embed"

// FS contains the served files. Client tests live outside the embedded tree.
//
//go:embed static/vendor/*.js static/js/*.js static/css/app.css static/favicon.svg static/ocr/*
var FS embed.FS
