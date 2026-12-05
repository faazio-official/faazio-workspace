package sdui

import (
	_ "embed"
	"encoding/json"
	"errors"

	"github.com/faazio/server/gateway/internal/contracts"
)

// defaultLayoutJSON is the shipped MAIN_HOME layout — the same document as
// server/supabase/seed/mongo/sdui_layouts.json. It is embedded so
// POST /admin/sdui/home/reset-default restores the 1:1 screen from the layout the apps were built
// against, instead of depending on the current Mongo document.
//
//go:embed default_layout.json
var defaultLayoutJSON []byte

// defaultHomeSections decodes and validates the embedded layout. A decode or validation failure is a
// release defect, not a runtime condition: the endpoint reports it instead of writing a broken layout.
func defaultHomeSections() ([]contracts.SduiSection, error) {
	var doc struct {
		Sections []contracts.SduiSection `json:"sections"`
	}
	if err := json.Unmarshal(defaultLayoutJSON, &doc); err != nil {
		return nil, err
	}
	if !validSections(doc.Sections) {
		return nil, errors.New("sdui: default layout is invalid")
	}
	return doc.Sections, nil
}
