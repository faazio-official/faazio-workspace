package main

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// Check is one assertion against live gateway state. Every scenario records checks; the exit code
// is 1 if any check failed, so CI and a developer terminal read the same verdict.
type Check struct {
	Scenario string `json:"scenario"`
	Name     string `json:"name"`
	OK       bool   `json:"ok"`
	Detail   string `json:"detail,omitempty"`
}

type Report struct {
	Scenario string  `json:"scenario"`
	Gateway  string  `json:"gateway"`
	Checks   []Check `json:"checks"`
}

func (r *Report) pass(name, detail string) {
	r.Checks = append(r.Checks, Check{Scenario: r.Scenario, Name: name, OK: true, Detail: detail})
}

func (r *Report) fail(name, detail string) {
	r.Checks = append(r.Checks, Check{Scenario: r.Scenario, Name: name, OK: false, Detail: detail})
}

func (r *Report) summary() (passed, failed int) {
	for _, c := range r.Checks {
		if c.OK {
			passed++
		} else {
			failed++
		}
	}
	return
}

func (r *Report) writeText(w io.Writer) {
	passed, failed := r.summary()
	fmt.Fprintf(w, "scenario %s against %s\n", r.Scenario, r.Gateway)
	for _, c := range r.Checks {
		mark := "PASS"
		if !c.OK {
			mark = "FAIL"
		}
		line := fmt.Sprintf("  [%s] %s", mark, c.Name)
		if c.Detail != "" {
			line += " — " + strings.ReplaceAll(c.Detail, "\n", " ")
		}
		fmt.Fprintln(w, line)
	}
	fmt.Fprintf(w, "%d passed, %d failed\n", passed, failed)
}

func (r *Report) writeJSON(w io.Writer) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(r)
}
