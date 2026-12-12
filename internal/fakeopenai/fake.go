// Package fakeopenai is a fake OpenAI Responses API server for tests: it
// replays canned fixtures as a streamed `POST /v1/responses` and answers
// Realtime and legacy Speech with deterministic PCM, so browser
// and unit tests never make paid calls.
//
// Hand-written because no maintained library fakes the Responses streaming
// protocol; the SSE writer is stdlib. Event shapes follow the OpenAI
// Responses streaming reference (sequence_number, item_id, output_index and
// content_index on every output-text event) so openai-go and the AI SDK both
// accept the stream.
package fakeopenai

import (
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf16"
)

const (
	defaultChunk   = 12
	defaultDelayMs = 20
	maxBodies      = 5
	defaultFixture = "default.json"
	itemID         = "msg_fake0001"
	respID         = "resp_fake0001"
)

// Fixture is one canned reply. Match lists substrings that must all occur in
// the last user text part. Single markers in reply context are ignored.
// The most specific match wins, then the first by filename. Unmatched word requests
// use word.json and other requests use default.json. HTTP errors can match
// either intent.
type Fixture struct {
	Match   Match          `json:"match"`
	Intent  string         `json:"intent"`
	Chunk   int            `json:"chunk"`
	DelayMs *int           `json:"delayMs"`
	ASCII   bool           `json:"ascii"` // escape every non-ASCII rune as \uXXXX (surrogate pairs)
	Result  jsontext.Value `json:"result"`
	Error   *FixtureError  `json:"error"`
	Fault   *Fault         `json:"fault"`
}

// Match is a fixture's "match": one substring, or a JSON array of them.
type Match []string

// UnmarshalJSON accepts a string or an array of strings.
func (m *Match) UnmarshalJSON(b []byte) error {
	var one string
	if json.Unmarshal(b, &one) == nil {
		*m = Match{one}
		return nil
	}
	var all []string
	if err := json.Unmarshal(b, &all); err != nil {
		return err
	}
	*m = all
	return nil
}

// String is a user text that contains every entry.
func (m Match) String() string { return strings.Join(m, " ") }

// in reports whether every entry occurs in text.
func (m Match) in(text string) bool {
	for _, s := range m {
		if !strings.Contains(text, s) {
			return false
		}
	}
	return true
}

// Fault cuts a stream short after After deltas. Kind is one of: "error"
// (top-level OpenAI `error` event with Code), "error-nested" (event with an
// `error` object, the shape the SDK intercepts), "failed" (response.failed
// with error.code), "incomplete" (response.incomplete with
// incomplete_details.reason), "truncate" (close without response.completed)
// or "hang" (send nothing more until the client leaves, which counts as an
// abort: a stable mid-stream state for screenshots).
// Messages carry FaultMessage so tests can assert it never leaks.
type Fault struct {
	Kind   string `json:"kind"`
	After  int    `json:"after"`
	Code   string `json:"code"`
	Reason string `json:"reason"`
}

// FaultMessage is the provider text every fault event carries.
const FaultMessage = "SECRET-PROVIDER-TEXT"

// FixtureError is the HTTP status and JSON body returned instead of a stream.
type FixtureError struct {
	Status int            `json:"status"`
	Body   jsontext.Value `json:"body"`
}

// Stats is the body of GET /_stats. Active counts requests (translation and
// speech) still being served; it is live state, so /_reset keeps it. A
// request leaves Active only after any abort it caused has been counted, so a
// caller that waits for Active == 0 before /_reset cannot have a late abort
// leak past the reset. Speech requests have their own counters.
type Stats struct {
	Requests         int      `json:"requests"`
	Aborted          int      `json:"aborted"`
	Active           int      `json:"active"`
	LastBodies       []string `json:"lastBodies"`
	SpeechRequests   int      `json:"speechRequests"`
	SpeechAborted    int      `json:"speechAborted"`
	LastSpeechBodies []string `json:"lastSpeechBodies"`
}

type server struct {
	dir string
	mu  sync.Mutex
	st  Stats
}

// Handler serves the fake API, reading fixtures from fixturesDir on every
// request so edits show up without a restart.
func Handler(fixturesDir string) http.Handler {
	s := &server{dir: fixturesDir, st: Stats{LastBodies: []string{}, LastSpeechBodies: []string{}}}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/responses", s.responses)
	mux.HandleFunc("POST /v1/audio/speech", s.speech)
	mux.HandleFunc("GET /v1/realtime", s.realtimeSpeech)
	mux.HandleFunc("GET /_stats", s.stats)
	mux.HandleFunc("POST /_reset", s.reset)
	return mux
}

func (s *server) stats(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	out, _ := json.Marshal(s.st)
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Write(out)
}

func (s *server) reset(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	s.st = Stats{Active: s.st.Active, LastBodies: []string{}, LastSpeechBodies: []string{}}
	s.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) countAbort() {
	s.mu.Lock()
	s.st.Aborted++
	s.mu.Unlock()
}

type requestBody struct {
	Model string `json:"model"`
	Text  struct {
		Format struct {
			Name string `json:"name"`
		} `json:"format"`
	} `json:"text"`
	Input []struct {
		Role    string         `json:"role"`
		Content jsontext.Value `json:"content"`
	} `json:"input"`
}

// lastUserText returns the last non-empty text part of the last user message.
func lastUserText(b requestBody) string {
	for _, m := range slices.Backward(b.Input) {
		if m.Role != "user" {
			continue
		}
		var text string
		if json.Unmarshal(m.Content, &text) == nil {
			return text
		}
		var parts []struct {
			Text string `json:"text"`
		}
		if json.Unmarshal(m.Content, &parts) == nil {
			for _, p := range slices.Backward(parts) {
				if p.Text != "" {
					return p.Text
				}
			}
		}
		return ""
	}
	return ""
}

func (s *server) loadFixtures(intent string) (matched []Fixture, def *Fixture, err error) {
	fallback := defaultFixture
	if intent == "word" {
		fallback = "word.json"
	}
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, nil, err
	}
	for _, e := range entries { // ReadDir is sorted, so matching is deterministic
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(s.dir, e.Name()))
		if err != nil {
			return nil, nil, err
		}
		var f Fixture
		if err := json.Unmarshal(raw, &f); err != nil {
			return nil, nil, fmt.Errorf("%s: %w", e.Name(), err)
		}
		if e.Name() == fallback {
			def = &f
		}
		if intent != "" && f.Intent != "" && f.Intent != intent && f.Error == nil {
			continue
		}
		if len(f.Match) > 0 && !slices.Contains(f.Match, "") {
			matched = append(matched, f)
		}
	}
	return matched, def, nil
}

func (s *server) responses(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	s.st.Active++
	s.mu.Unlock()
	// Deferred first, so it runs last: after the stream counted any abort.
	defer func() {
		s.mu.Lock()
		s.st.Active--
		s.mu.Unlock()
	}()
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "read body", http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	s.st.Requests++
	s.st.LastBodies = append(s.st.LastBodies, string(raw))
	if n := len(s.st.LastBodies); n > maxBodies {
		s.st.LastBodies = slices.Clone(s.st.LastBodies[n-maxBodies:])
	}
	s.mu.Unlock()

	var body requestBody
	if err := json.Unmarshal(raw, &body); err != nil {
		writeError(w, http.StatusBadRequest, nil)
		return
	}
	fullText := lastUserText(body)
	text := fullText
	// A reply carries the previous source (and its fixture marker) as context.
	// Multi-marker fixtures deliberately match a source plus context or an
	// adjustment (for example a simulated failure on a context change).
	if _, rest, ok := strings.Cut(text, "</context>\n\n"); ok {
		text = rest
	}
	intent, _ := strings.CutSuffix(body.Text.Format.Name, "_translation")
	matched, def, err := s.loadFixtures(intent)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	fx := def
	best := 0
	for i := range matched { // filename order: a tie keeps the earlier file
		match := matched[i].Match
		if len(match) > best && (match.in(text) || len(match) > 1 && match.in(fullText)) {
			fx, best = &matched[i], len(match)
		}
	}
	if fx == nil {
		http.Error(w, "no matching fixture or default for this intent", http.StatusInternalServerError)
		return
	}
	if fx.Error != nil {
		writeError(w, cmp.Or(fx.Error.Status, http.StatusInternalServerError), fx.Error.Body)
		return
	}
	s.stream(r.Context(), w, fx, body.Model)
}

func writeError(w http.ResponseWriter, status int, body jsontext.Value) {
	if len(body) == 0 {
		body = jsontext.Value(`{"error":{"message":"bad request","type":"invalid_request_error","code":null,"param":null}}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(body)
}

// serialize renders the fixture result as the model would stream it: compact
// JSON in fixture key order, HTML characters escaped as < etc., and
// optionally every non-ASCII rune as \uXXXX.
func serialize(f *Fixture) (string, error) {
	out, err := json.Marshal(f.Result, jsontext.EscapeForHTML(true))
	if err != nil {
		return "", err
	}
	if !f.ASCII {
		return string(out), nil
	}
	var b strings.Builder
	for _, r := range string(out) {
		if r < 0x80 {
			b.WriteRune(r)
			continue
		}
		for _, u := range utf16.Encode([]rune{r}) {
			fmt.Fprintf(&b, `\u%04x`, u)
		}
	}
	return b.String(), nil
}

// splitRunes cuts s every n runes, never inside a UTF-8 sequence.
func splitRunes(s string, n int) []string {
	rs := []rune(s)
	var out []string
	for len(rs) > 0 {
		k := min(n, len(rs))
		out = append(out, string(rs[:k]))
		rs = rs[k:]
	}
	return out
}

func (s *server) stream(ctx context.Context, w http.ResponseWriter, fx *Fixture, model string) {
	full, err := serialize(fx)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	chunks := splitRunes(full, cmp.Or(fx.Chunk, defaultChunk))
	delay := defaultDelayMs * time.Millisecond
	if fx.DelayMs != nil {
		delay = time.Duration(*fx.DelayMs) * time.Millisecond
	}
	model = cmp.Or(model, "fake-model")

	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	rc := http.NewResponseController(w)
	seq := 0
	send := func(typ string, fields map[string]any) error {
		fields["type"] = typ
		fields["sequence_number"] = seq
		seq++
		data, err := json.Marshal(fields)
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", typ, data); err != nil {
			return err
		}
		return rc.Flush()
	}
	response := func(status string, output []any, usage any) map[string]any {
		return map[string]any{
			"id": respID, "object": "response", "created_at": 1700000000,
			"status": status, "model": model, "output": output, "usage": usage,
			"error": nil, "incomplete_details": nil, "store": false,
			"service_tier": "default", "parallel_tool_calls": false, "tools": []any{},
			"tool_choice": "auto", "temperature": 1, "top_p": 1, "metadata": map[string]any{},
		}
	}
	part := func(text string) map[string]any {
		return map[string]any{"type": "output_text", "text": text, "annotations": []any{}, "logprobs": []any{}}
	}
	item := func(status string, content ...any) map[string]any {
		if content == nil {
			content = []any{}
		}
		return map[string]any{"id": itemID, "type": "message", "status": status, "role": "assistant", "content": content}
	}
	at := func(extra map[string]any) map[string]any {
		m := map[string]any{"item_id": itemID, "output_index": 0, "content_index": 0}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}

	if send("response.created", map[string]any{"response": response("in_progress", []any{}, nil)}) != nil ||
		send("response.in_progress", map[string]any{"response": response("in_progress", []any{}, nil)}) != nil ||
		send("response.output_item.added", map[string]any{"output_index": 0, "item": item("in_progress")}) != nil ||
		send("response.content_part.added", at(map[string]any{"part": part("")})) != nil {
		s.countAbort()
		return
	}
	for i, c := range chunks {
		select {
		case <-ctx.Done():
			s.countAbort()
			return
		case <-time.After(delay):
		}
		if send("response.output_text.delta", at(map[string]any{"delta": c, "logprobs": []any{}})) != nil {
			s.countAbort()
			return
		}
		if fx.Fault != nil && i+1 >= fx.Fault.After {
			if fx.Fault.Kind == "hang" {
				<-ctx.Done()
				s.countAbort()
				return
			}
			if send2 := fault(fx.Fault, send, response); send2 != nil {
				s.countAbort()
			}
			return
		}
	}
	// Token counts are synthetic; only their presence and shape matter.
	usage := map[string]any{
		"input_tokens": 1200, "input_tokens_details": map[string]any{"cached_tokens": 1024},
		"output_tokens": len(chunks) * 3, "output_tokens_details": map[string]any{"reasoning_tokens": 0},
		"total_tokens": 1200 + len(chunks)*3,
	}
	done := response("completed", []any{item("completed", part(full))}, usage)
	done["service_tier"] = "priority"
	if send("response.output_text.done", at(map[string]any{"text": full, "logprobs": []any{}})) != nil ||
		send("response.content_part.done", at(map[string]any{"part": part(full)})) != nil ||
		send("response.output_item.done", map[string]any{"output_index": 0, "item": item("completed", part(full))}) != nil ||
		send("response.completed", map[string]any{"response": done}) != nil {
		s.countAbort()
	}
}

// fault emits the configured early ending; a nil result means it was sent
// (or, for "truncate", deliberately nothing).
func fault(f *Fault, send func(string, map[string]any) error, response func(string, []any, any) map[string]any) error {
	switch f.Kind {
	case "error":
		return send("error", map[string]any{"code": f.Code, "message": FaultMessage, "param": nil})
	case "error-nested":
		return send("error", map[string]any{"error": map[string]any{"code": f.Code, "message": FaultMessage, "type": "server_error"}})
	case "failed":
		r := response("failed", []any{}, nil)
		r["error"] = map[string]any{"code": f.Code, "message": FaultMessage}
		return send("response.failed", map[string]any{"response": r})
	case "incomplete":
		r := response("incomplete", []any{}, nil)
		r["incomplete_details"] = map[string]any{"reason": f.Reason}
		return send("response.incomplete", map[string]any{"response": r})
	}
	return nil
}
