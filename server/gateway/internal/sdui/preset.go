package sdui

import "encoding/json"

// validPreset bounds the locked-geometry metadata published with a section kind: scalars and short
// scalar lists only, capped in both depth and size, so a preset can never smuggle a document, a price
// or an unbounded blob into the layout.
func validPreset(preset map[string]any) bool {
	if preset == nil {
		return true
	}
	if len(preset) > maxPresetKeys {
		return false
	}
	raw, err := json.Marshal(preset)
	if err != nil || len(raw) > maxPresetBytes {
		return false
	}
	for key, value := range preset {
		if key == "" || len(key) > maxPresetKeyLen || !validPresetValue(value, 0) {
			return false
		}
	}
	return true
}

func validPresetValue(value any, depth int) bool {
	if depth > maxPresetDepth {
		return false
	}
	switch v := value.(type) {
	case nil, bool, float64:
		return true
	case string:
		return len(v) <= maxPresetStringLen
	case []any:
		if len(v) > maxPresetListLen {
			return false
		}
		for _, item := range v {
			if !validPresetValue(item, depth+1) {
				return false
			}
		}
		return true
	default:
		return false
	}
}
