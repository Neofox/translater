// Package jstext matches the browser's string operations on server-side text.
package jstext

import (
	"strings"
	"unicode"
	"unicode/utf16"
)

// Len counts UTF-16 code units, like JavaScript string.length.
func Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// Trim removes the same characters as JavaScript string.trim().
// unicode.IsSpace differs only by including U+0085, which JS keeps.
func Trim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		return r == '\uFEFF' || (r != '\u0085' && unicode.IsSpace(r))
	})
}
