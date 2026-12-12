package web

import (
	"bytes"
	"encoding/json/v2"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"testing"

	assets "neotranslate/web"
)

func newStatic(t *testing.T) *Static {
	t.Helper()
	s, err := NewStatic(assets.FS)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func get(h http.Handler, path string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func TestStaticHashedImmutable(t *testing.T) {
	s := newStatic(t)
	if tests, err := fs.Glob(assets.FS, "static/js/*.test.js"); err != nil || len(tests) != 0 {
		t.Fatalf("embedded test files = %v, err = %v", tests, err)
	}
	url := s.URL("js/app.js")
	if !regexp.MustCompile(`^/static/js/app\.[0-9a-f]{10}\.js$`).MatchString(url) {
		t.Fatalf("URL = %q", url)
	}
	rec := get(s, url)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" ||
		!strings.HasPrefix(rec.Header().Get("Content-Type"), "text/javascript") {
		t.Fatalf("GET %s: %d %v", url, rec.Code, rec.Header())
	}
	for _, path := range []string{"/static/js/app.js", "/static/js/", "/static/", "/static/js/composer.test.js", "/static/css/input.css", "/static/css/base.css"} {
		if rec := get(s, path); rec.Code != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, rec.Code)
		}
	}
}

func TestOCRDownloadsHaveIndependentOffsets(t *testing.T) {
	s := newStatic(t)
	const name = "ocr/kor.traineddata.gz"
	want, err := assets.FS.ReadFile("static/" + name)
	if err != nil {
		t.Fatal(err)
	}
	url := s.URL(name)
	head := httptest.NewRecorder()
	s.ServeHTTP(head, httptest.NewRequest(http.MethodHead, url, nil))
	if head.Body.Len() != 0 || head.Header().Get("Content-Length") != strconv.Itoa(len(want)) {
		t.Fatal("HEAD should return the file length without the body")
	}
	for range 2 {
		t.Run("download", func(t *testing.T) {
			t.Parallel()
			if rec := get(s, url); rec.Code != 200 || !bytes.Equal(rec.Body.Bytes(), want) {
				t.Fatalf("GET %s returned %d, %d bytes", url, rec.Code, rec.Body.Len())
			}
		})
	}
}

func TestStaticModulesMinifiedAndMapped(t *testing.T) {
	s := newStatic(t)
	var m struct {
		Imports map[string]string `json:"imports"`
	}
	var script strings.Builder
	if err := s.importMap.Render(t.Context(), &script); err != nil {
		t.Fatal(err)
	}
	body := strings.TrimSuffix(strings.TrimPrefix(script.String(), `<script type="importmap">`), "</script>")
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Fatal(err)
	}
	names := []string{"adjust", "app", "composer", "context", "conversation", "copy", "dictionary", "float", "inspect", "layout", "learning", "listbox", "pcm", "prefs", "refine", "scan", "settings", "speech", "stream", "transition"}
	if len(m.Imports) != len(names) {
		t.Fatalf("import map = %v", m.Imports)
	}
	for _, n := range names {
		url := m.Imports["/static/js/"+n+".js"]
		if url != s.URL("js/"+n+".js") {
			t.Errorf("%s maps to %q", n, url)
		}
	}
	app := s.byName["js/app.js"].Body
	if strings.Contains(string(app), "// ") || !strings.Contains(string(app), "./composer.js") {
		t.Errorf("app.js not minified or lost its imports: %.200s", app)
	}
	if got := len(s.Scripts()); got != 2+len(names) {
		t.Errorf("Scripts() = %d files, want htmx, hx-sse and %d modules", got, len(names))
	}
}
