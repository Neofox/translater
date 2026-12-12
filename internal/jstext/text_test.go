package jstext

import "testing"

func TestLen(t *testing.T) {
	for text, want := range map[string]int{"": 0, "안녕": 2, "e\u0301": 2, "A😀한": 4} {
		if got := Len(text); got != want {
			t.Errorf("Len(%q) = %d, want %d", text, got, want)
		}
	}
}

func TestTrim(t *testing.T) {
	cases := map[string]string{
		"  hi  ":                     "hi",
		"\ufeff\u3000hi\u2028\u00a0": "hi",
		"\u0085hi\u0085":             "\u0085hi\u0085", // JS trim keeps NEL
		"\t\v\f\r\nhi":               "hi",
		"   ":                        "",
	}
	for in, want := range cases {
		if got := Trim(in); got != want {
			t.Errorf("Trim(%q) = %q, want %q", in, got, want)
		}
	}
}
