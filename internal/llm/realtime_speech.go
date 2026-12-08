package llm

import (
	"context"
	"encoding/base64"
	"errors"
	"net"
	"net/url"

	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
	"github.com/openai/openai-go/v3/realtime"
)

const SpeechSampleRate = 24000

// RealtimeSpeech generates a single out-of-band response, with no tools,
// session reuse, recovery, or retries. Only complete mono PCM16 is returned.
func (c *Client) RealtimeSpeech(ctx context.Context, model, voice, text, instructions string, maxBytes int) ([]byte, error) {
	key := c.getenv("OPENAI_API_KEY")
	if key == "" {
		return nil, ErrMissingAPIKey
	}
	fail := func() ([]byte, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return nil, &failure{KindProvider, "realtime speech failed"}
	}
	opts := []option.RequestOption{
		option.WithAPIKey(key), option.WithQuery("model", model), option.WithMaxRetries(0),
	}
	// Only loopback test fakes may use cleartext with the SDK.
	if u, err := url.Parse(c.getenv("OPENAI_BASE_URL")); err == nil && u.Scheme == "http" {
		ip := net.ParseIP(u.Hostname())
		if u.Hostname() == "localhost" || (ip != nil && ip.IsLoopback()) {
			opts = append(opts, option.WithUnsafeAllowHTTP())
		}
	}
	conn, err := c.oai.Realtime.Connect(ctx, realtime.RealtimeConnectionOptions{
		MaxMessageBytes: 1 << 20, MaxBufferedBytes: 16 << 20, MaxBufferedEvents: 4096,
	}, opts...)
	if err != nil {
		var code *openai.Error
		if errors.As(err, &code) {
			return nil, sanitize(err)
		}
		return fail()
	}
	defer conn.Abort()
	err = conn.Send(ctx, realtime.RealtimeClientEventUnionParam{
		OfResponseCreate: &realtime.ResponseCreateEventParam{Response: realtime.RealtimeResponseCreateParams{
			Conversation:     "none",
			Instructions:     openai.String(instructions),
			OutputModalities: []string{"audio"},
			Input: []realtime.ConversationItemUnionParam{
				realtime.ConversationItemParamOfRealtimeUserMessageItem([]realtime.RealtimeConversationItemUserMessageContentParam{
					{Type: "input_text", Text: openai.String(text)},
				}),
			},
			Audio: realtime.RealtimeResponseCreateAudioOutputParam{Output: realtime.RealtimeResponseCreateAudioOutputOutputParam{
				Format: realtime.RealtimeAudioFormatsUnionParam{OfAudioPCM: &realtime.RealtimeAudioFormatsAudioPCMParam{
					Type: "audio/pcm", Rate: SpeechSampleRate,
				}},
				Voice: realtime.RealtimeResponseCreateAudioOutputOutputVoiceUnionParam{OfString: openai.String(voice)},
			}},
		}},
	})
	if err != nil {
		return fail()
	}
	var pcm []byte
	for {
		ev, err := conn.Recv(ctx)
		if err != nil {
			return fail()
		}
		switch ev.Type {
		case "response.output_audio.delta":
			chunk, err := base64.StdEncoding.DecodeString(ev.OfResponseAudioDeltaEvent.Delta)
			if err != nil || len(chunk) > maxBytes-len(pcm) {
				return fail()
			}
			pcm = append(pcm, chunk...)
		case "response.done":
			if ev.OfResponseDoneEvent.Response.Status != "completed" || len(pcm) == 0 || len(pcm)%2 != 0 {
				return fail()
			}
			if ctx.Err() != nil {
				return fail()
			}
			return pcm, nil
		case "error":
			return nil, codeFailure(ev.OfRealtimeErrorEvent.Error.Code)
		}
	}
}
