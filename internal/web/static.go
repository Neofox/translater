package web

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"

	"github.com/a-h/templ"
	"github.com/tdewolff/minify/v2"
	"github.com/tdewolff/minify/v2/js"
)

// Static serves embedded files at content-hashed URLs
// (/static/js/app.<hash>.js) with immutable caching. Only the exact hashed
// URL of a known file is served: no directory listing, no unhashed aliases.
//
// Hand-written: a map lookup over embed.FS. ES modules import each other by
// their unhashed paths; the import map routes those to the hashed URLs. The
// application modules are minified once at startup (tdewolff/minify): that
// saves more than 10% of the page's gzipped script bytes.
type Static struct {
	byName    map[string]*File // "js/app.js" -> file
	byURL     map[string]*File // "/static/js/app.<hash>.js" -> file
	modules   []*File
	importMap templ.Component
}

// File is one served asset.
type File struct {
	Name        string // path below static/, e.g. "js/app.js"
	URL         string
	ContentType string
	Body        []byte // nil for OCR files streamed directly from the embedded FS
	embedded    io.ReaderAt
	size        int64
}

// NewStatic hashes every servable file of fsys (rooted at the static/
// directory's parent, as web/assets.FS is).
func NewStatic(fsys embed.FS) (*Static, error) {
	s := &Static{byName: map[string]*File{}, byURL: map[string]*File{}}
	m := minify.New()
	m.AddFunc("js", js.Minify)
	imports := map[string]string{}
	buf := make([]byte, 32<<10)
	err := fs.WalkDir(fsys, "static", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || strings.HasSuffix(p, ".test.js") {
			return err
		}
		name := strings.TrimPrefix(p, "static/")
		module := strings.HasPrefix(name, "js/")
		ext := path.Ext(name)
		f := &File{Name: name, ContentType: mime.TypeByExtension(ext)}
		hash := sha256.New()
		if strings.HasPrefix(name, "ocr/") {
			// Hash the embedded models without retaining a second copy on the heap.
			src, err := fsys.Open(p)
			if err != nil {
				return err
			}
			if f.size, err = io.CopyBuffer(hash, src, buf); err != nil {
				return err
			}
			// embed.FS guarantees ReaderAt for files. Section readers give
			// concurrent downloads independent offsets into the same bytes.
			f.embedded = src.(io.ReaderAt)
		} else {
			if f.Body, err = fsys.ReadFile(p); err != nil {
				return err
			}
			if module {
				if f.Body, err = m.Bytes("js", f.Body); err != nil {
					return fmt.Errorf("minify %s: %w", name, err)
				}
			}
			f.size = int64(len(f.Body))
			hash.Write(f.Body)
		}
		f.URL = "/static/" + strings.TrimSuffix(name, ext) + "." + hex.EncodeToString(hash.Sum(nil)[:5]) + ext
		if ext == ".js" {
			f.ContentType = "text/javascript; charset=utf-8"
		}
		if module {
			s.modules = append(s.modules, f) // WalkDir visits names in lexical order.
			imports["/"+p] = f.URL
		}
		s.byName[name], s.byURL[f.URL] = f, f
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.importMap = staticScript(templ.JSONScript("", map[string]any{"imports": imports}).WithType("importmap"))
	return s, nil
}

// URL returns the hashed URL of name ("js/app.js"). An unknown name is a
// build defect and panics.
func (s *Static) URL(name string) string {
	f, ok := s.byName[name]
	if !ok {
		panic(fmt.Sprintf("web: unknown static asset %q", name))
	}
	return f.URL
}

// File is the served file for name ("css/app.css"), or nil.
func (s *Static) File(name string) *File { return s.byName[name] }

// Scripts lists every JavaScript file the page loads: htmx, its SSE
// extension and the application modules.
func (s *Static) Scripts() []*File {
	return append([]*File{s.byName["vendor/htmx.min.js"], s.byName["vendor/hx-sse.min.js"]}, s.modules...)
}

func (s *Static) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f, ok := s.byURL[r.URL.Path]
	if !ok {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	h.Set("Content-Type", f.ContentType)
	h.Set("Cache-Control", "public, max-age=31536000, immutable")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Length", strconv.FormatInt(f.size, 10))
	if r.Method == http.MethodHead {
		return
	}
	if f.embedded != nil {
		_, _ = io.Copy(w, io.NewSectionReader(f.embedded, 0, f.size))
		return
	}
	_, _ = w.Write(f.Body)
}
