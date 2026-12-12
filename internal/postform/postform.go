// Package postform bounds the translation and speech request bodies.
package postform

import (
	"mime"
	"net/http"
)

// Parse populates r.PostForm for URL-encoded and multipart submissions.
// Limit the entire body, including extra fields, before parsing either format.
func Parse(w http.ResponseWriter, r *http.Request) error {
	const maxBytes = 64 << 10
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt == "multipart/form-data" {
		return r.ParseMultipartForm(maxBytes)
	}
	return r.ParseForm()
}
