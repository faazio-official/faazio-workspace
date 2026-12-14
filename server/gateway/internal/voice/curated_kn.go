package voice

import "strings"

// curatedKannada is the human-checked Kannada spelling of the dish vocabulary a shopper actually
// says. It is source, not part of the generated artifact: the embedded dictionary is built from
// Aksharantar, which ships tam/mal/tel/hin only, so a Kannada spelling has no corpus to come from.
// Every other catalogue word (the Mart staples and the Pharma items) is spelled at load time by
// seedKannada, so the voice index covers the whole catalogue in Kannada without a corpus.
var curatedKannada = map[string][]string{
	"biryani":     {"ಬಿರಿಯಾನಿ"},
	"dosa":        {"ದೋಸೆ"},
	"idli":        {"ಇಡ್ಲಿ"},
	"vada":        {"ವಡೆ"},
	"sambar":      {"ಸಾಂಬಾರ್"},
	"rasam":       {"ರಸಂ"},
	"kuzhambu":    {"ಕುಳಂಬು"},
	"parotta":     {"ಪರೋಟ್ಟ"},
	"puttu":       {"ಪುಟ್ಟು"},
	"appam":       {"ಅಪ್ಪಂ"},
	"pesarattu":   {"ಪೆಸರಟ್ಟು"},
	"paneer":      {"ಪನೀರ್"},
	"uttapam":     {"ಉತ್ತಪ್ಪಂ"},
	"payasam":     {"ಪಾಯಸ"},
	"idiyappam":   {"ಇಡಿಯಪ್ಪಂ"},
	"upma":        {"ಉಪ್ಮಾ", "ಉಪ್ಪಿಟ್ಟು"},
	"pongal":      {"ಪೊಂಗಲ್"},
	"poori":       {"ಪೂರಿ"},
	"jalebi":      {"ಜಿಲೇಬಿ"},
	"laddu":       {"ಲಡ್ಡು"},
	"halwa":       {"ಹಲ್ವಾ"},
	"kheer":       {"ಪಾಯಸ"},
	"chicken":     {"ಚಿಕನ್"},
	"mutton":      {"ಮಟನ್"},
	"paniyaram":   {"ಪಣಿಯಾರಂ"},
	"kanji":       {"ಗಂಜಿ"},
	"thayir":      {"ಮೊಸರು"},
	"poha":        {"ಅವಲಕ್ಕಿ"},
	"samosa":      {"ಸಮೋಸಾ"},
}

// applyCuratedKannada merges the checked spellings into the entries that carry a canonical word.
// A curated spelling leads, so the index answers a spoken Kannada word with the spelling a Karnataka
// shopper writes; the rule-spelled fallback still follows it for recall.
func applyCuratedKannada(entries map[string]Entry) {
	for canonical, spellings := range curatedKannada {
		entry, ok := entries[canonical]
		if !ok {
			continue
		}
		seen := make(map[string]struct{}, len(spellings)+len(entry.KN))
		merged := make([]string, 0, len(spellings)+len(entry.KN))
		for _, list := range [][]string{spellings, entry.KN} {
			for _, spelling := range list {
				spelling = strings.TrimSpace(spelling)
				if spelling == "" {
					continue
				}
				if _, dup := seen[spelling]; dup {
					continue
				}
				seen[spelling] = struct{}{}
				merged = append(merged, spelling)
			}
		}
		entry.KN = merged
		entries[canonical] = entry
	}
}
