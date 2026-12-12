package prompt

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"strings"

	"neotranslate/internal/jstext"
)

// CacheKey identifies a translation result in the server LRU: text and
// context trimmed, refinements trimmed and ignored for word intent,
// previousMain only when it anchors at least one refinement. configLabel is
// config.Translate.Label() (model, reasoning, tier). A JSON array keeps
// field boundaries unforgeable.
func CacheKey(in TranslateInput, cacheVersion, configLabel string) string {
	refinements := []string{}
	previousMain := ""
	if in.Intent != "word" && len(in.Refinements) > 0 {
		previousMain = in.PreviousMain
		for _, r := range in.Refinements {
			refinements = append(refinements, jstext.Trim(r))
		}
	}
	b, err := json.Marshal([]any{
		cacheVersion, configLabel, in.Intent, in.Mode, in.Source, in.Target, in.UILang,
		jstext.Trim(in.Text), in.Audience, jstext.Trim(in.Context), refinements, previousMain,
	}, jsontext.AllowInvalidUTF8(true))
	if err != nil { // strings always marshal once invalid UTF-8 is allowed
		panic(err)
	}
	return string(b)
}

// PromptCacheKey routes requests with an identical instructions + few-shot
// prefix to the same OpenAI prompt cache (promptCacheKeyFor). Live input
// follows the cache breakpoint and is deliberately absent.
func PromptCacheKey(in TranslateInput, cacheVersion string) string {
	return strings.Join([]string{"nt", cacheVersion, in.Intent, in.UILang, in.Source, in.Target, in.Mode}, ":")
}
