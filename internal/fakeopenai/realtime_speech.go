package fakeopenai

import (
	"encoding/base64"
	"encoding/json/v2"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// realtimeSpeech validates the envelope and returns deterministic PCM in
// multiple deltas. It exercises the real SDK wire protocol without billing.
func (s *server) realtimeSpeech(w http.ResponseWriter, r *http.Request) {
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	ctx := r.Context()
	var event struct {
		Type     string `json:"type"`
		Response struct {
			Conversation string   `json:"conversation"`
			Modalities   []string `json:"output_modalities"`
			Instructions string   `json:"instructions"`
			Input        []struct {
				Type    string `json:"type"`
				Role    string `json:"role"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"input"`
			Audio struct {
				Output struct {
					Voice  string `json:"voice"`
					Format struct {
						Type string `json:"type"`
						Rate int    `json:"rate"`
					} `json:"format"`
				} `json:"output"`
			} `json:"audio"`
		} `json:"response"`
	}
	c.SetReadLimit(128 << 10)
	if err := wsjson.Read(ctx, c, &event); err != nil {
		return
	}
	e := event.Response
	o := e.Audio.Output
	if event.Type != "response.create" || e.Conversation != "none" || !slices.Equal(e.Modalities, []string{"audio"}) ||
		len(e.Input) != 1 || e.Input[0].Type != "message" || e.Input[0].Role != "user" ||
		len(e.Input[0].Content) != 1 || e.Input[0].Content[0].Type != "input_text" ||
		o.Format.Type != "audio/pcm" || o.Format.Rate != speechRate ||
		r.URL.Query().Get("model") == "" || r.Header.Get("Authorization") == "" {
		_ = wsjson.Write(ctx, c, map[string]any{"type": "error", "error": map[string]string{"message": FaultMessage}})
		return
	}
	text := e.Input[0].Content[0].Text
	raw, _ := json.Marshal(map[string]string{
		"input": text, "model": r.URL.Query().Get("model"), "voice": o.Voice,
		"instructions": e.Instructions, "response_format": o.Format.Type,
	})
	s.mu.Lock()
	s.st.Active++
	s.st.SpeechRequests++
	s.st.LastSpeechBodies = append(s.st.LastSpeechBodies, string(raw))
	if n := len(s.st.LastSpeechBodies); n > maxBodies {
		s.st.LastSpeechBodies = slices.Clone(s.st.LastSpeechBodies[n-maxBodies:])
	}
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.st.Active--; s.mu.Unlock() }()
	ctx = c.CloseRead(ctx)
	pcm := SpeechTone()
	switch {
	case strings.Contains(text, speechSlow):
		select {
		case <-ctx.Done():
			s.countSpeechAbort()
			return
		case <-time.After(speechSlowDelay):
		}
	case strings.Contains(text, speechError):
		_ = wsjson.Write(ctx, c, map[string]any{"type": "error", "error": map[string]string{"message": FaultMessage}})
		return
	case strings.Contains(text, speechBad):
		pcm = pcm[:len(pcm)-1]
	case strings.Contains(text, speechBig):
		pcm = tone(bigBytes / 2)
	}
	for len(pcm) > 0 {
		n := min(8192, len(pcm))
		if err := wsjson.Write(ctx, c, map[string]string{"type": "response.output_audio.delta", "delta": base64.StdEncoding.EncodeToString(pcm[:n]), "response_id": "resp_fake"}); err != nil {
			s.countSpeechAbort()
			return
		}
		pcm = pcm[n:]
	}
	status := "completed"
	if strings.Contains(text, "[fx:speech-incomplete]") {
		status = "incomplete"
	}
	_ = wsjson.Write(ctx, c, map[string]any{"type": "response.done", "response": map[string]string{"id": "resp_fake", "status": status}})
	// Allow the client to consume the terminal event before the socket closes.
	<-ctx.Done()
}
