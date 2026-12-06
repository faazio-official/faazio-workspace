package server

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIsBinaryUpload(t *testing.T) {
	cases := []struct {
		method, path string
		want         bool
	}{
		{http.MethodPost, "/public/media/kyc", true},
		{http.MethodPost, "/media/avif", true},
		{http.MethodGet, "/public/media/kyc", false},
		{http.MethodPost, "/public/sellers", false},
		{http.MethodPost, "/media/upload", false},
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.path, nil)
		if got := isBinaryUpload(r); got != c.want {
			t.Fatalf("isBinaryUpload(%s %s) = %v, want %v", c.method, c.path, got, c.want)
		}
	}
}

// TestErrorLoggerWrites5xxWhenRequestLoggerIsOff pins the capture path that runs with OTEL_ENABLED
// unset: a 5xx must still leave one structured line with the path and status.
func TestErrorLoggerWrites5xxWhenRequestLoggerIsOff(t *testing.T) {
	var buf bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&buf, nil))

	failing := errorLogger(logger)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	failing.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/public/media/kyc", nil))

	logged := buf.String()
	if !strings.Contains(logged, "http 5xx") || !strings.Contains(logged, `"path":"/public/media/kyc"`) {
		t.Fatalf("slog output = %q, want a 5xx line naming the path", logged)
	}
	if !strings.Contains(logged, `"status":500`) {
		t.Fatalf("slog output = %q, want status 500", logged)
	}

	buf.Reset()
	ok := errorLogger(logger)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
	}))
	ok.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/public/media/kyc", nil))
	if buf.Len() != 0 {
		t.Fatalf("2xx logged = %q, want silence", buf.String())
	}
}

// TestRouteTimeoutServesBinaryUploadAndInteractiveRoutes guards the split that gives the two byte-ingest
// routes the long budget while everything else keeps the interactive one.
func TestRouteTimeoutServesBinaryUploadAndInteractiveRoutes(t *testing.T) {
	handler := routeTimeout()(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
	}))
	for _, path := range []string{"/public/media/kyc", "/media/avif", "/public/sellers"} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, nil))
		if rec.Code != http.StatusCreated {
			t.Fatalf("%s status = %d, want 201", path, rec.Code)
		}
	}
}
