// Package prefs validates the UI preferences posted by the browser and
// stored by prefs.js in nt.preferences. Never persist translation content.
package prefs

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"neotranslate/internal/contract"
	"neotranslate/internal/jstext"
)

// Preferences are the saved UI preferences.
type Preferences struct {
	Source       string  `json:"source"`
	Target       string  `json:"target"`
	Mode         string  `json:"mode"`
	UILang       string  `json:"uiLang"`
	RecentSource *string `json:"recentSource"`
	RecentTarget *string `json:"recentTarget"`
}

// Defaults mirrors defaultPreferences(locale): the UI language follows the
// first Accept-Language entry, the target is the other of en/ko.
func Defaults(acceptLanguage string) Preferences {
	first, _, _ := strings.Cut(acceptLanguage, ",")
	ui, target := "en", "ko"
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(first)), "ko") {
		ui, target = "ko", "en"
	}
	ja := "ja"
	return Preferences{Source: "auto", Target: target, Mode: "casual", UILang: ui, RecentSource: &ja, RecentTarget: &ja}
}

// Parse validates the request cookie against rules, falling back to defaults.
func Parse(r *http.Request, rules contract.PrefRules) Preferences {
	fallback := Defaults(r.Header.Get("Accept-Language"))
	c, err := r.Cookie(rules.Cookie)
	if err != nil {
		return fallback
	}
	raw, err := url.PathUnescape(c.Value)
	if err != nil || raw == "" || jstext.Len(raw) > rules.MaxCookieLength {
		return fallback
	}
	var obj map[string]any
	if err := json.Unmarshal([]byte(raw), &obj, jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true)); err != nil {
		return fallback
	}
	if v, ok := obj["version"].(float64); !ok || v != float64(rules.Version) {
		return fallback
	}
	if pr, ok := validate(obj, rules); ok {
		return pr
	}
	return fallback
}

// FromValues handles POST /prefs. An empty form field represents null.
// In a cookie, missing fields and empty strings remain distinct from null.
func FromValues(get func(string) string, rules contract.PrefRules) (Preferences, bool) {
	obj := make(map[string]any, len(rules.Fields))
	for _, f := range rules.Fields {
		value := get(f.Key)
		if value == "" {
			obj[f.Key] = nil
		} else {
			obj[f.Key] = value
		}
	}
	return validate(obj, rules)
}

func validate(obj map[string]any, rules contract.PrefRules) (Preferences, bool) {
	vals := make(map[string]*string, len(rules.Fields))
	for _, f := range rules.Fields {
		value, present := obj[f.Key]
		if !present {
			return Preferences{}, false
		}
		var s *string
		if value != nil {
			text, ok := value.(string)
			if !ok {
				return Preferences{}, false
			}
			s = &text
		}
		if !slices.ContainsFunc(f.Values, func(a *string) bool { return equal(a, s) }) {
			return Preferences{}, false
		}
		vals[f.Key] = s
	}
	for _, key := range []string{"source", "target", "mode", "uiLang"} {
		if vals[key] == nil {
			return Preferences{}, false
		}
	}
	return Preferences{
		Source: *vals["source"], Target: *vals["target"], Mode: *vals["mode"], UILang: *vals["uiLang"],
		RecentSource: vals["recentSource"], RecentTarget: vals["recentTarget"],
	}, true
}

func equal(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}
