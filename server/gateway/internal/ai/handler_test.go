package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProxyRequestForwardsRequestAndBearerKey(t *testing.T) {
	var gotPath, gotAuth string
	var gotBody map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		_ = json.NewEncoder(w).Encode(AIResponse{
			ID:      "chatcmpl-1",
			Model:   "grok-test",
			Choices: []Choice{{Index: 0, Message: ChatMessage{Role: "assistant", Content: "ok"}}},
		})
	}))
	defer upstream.Close()

	h := NewHandler(&AIConfig{BaseURL: upstream.URL, APIKey: "test-key", ModelID: "grok-test"})
	resp, err := h.ProxyRequest(context.Background(), &AIRequest{
		Model:    "caller-model",
		Messages: []ChatMessage{{Role: "user", Content: "hello"}},
	})
	if err != nil {
		t.Fatalf("ProxyRequest: %v", err)
	}
	if gotPath != "/v1/chat/completions" {
		t.Fatalf("upstream path = %q", gotPath)
	}
	if gotAuth != "Bearer test-key" {
		t.Fatalf("upstream auth = %q", gotAuth)
	}
	if gotBody["model"] != "caller-model" {
		t.Fatalf("upstream model = %v, want caller model", gotBody["model"])
	}
	if h.ModelID() != "grok-test" {
		t.Fatalf("ModelID() = %q, want grok-test", h.ModelID())
	}
	if len(resp.Choices) != 1 || resp.Choices[0].Message.Content != "ok" {
		t.Fatalf("response = %+v", resp)
	}
}

func TestProxyRequestSurfacesUpstreamError(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":"rate limited"}`, http.StatusTooManyRequests)
	}))
	defer upstream.Close()

	h := NewHandler(&AIConfig{BaseURL: upstream.URL, APIKey: "test-key", ModelID: "grok-test"})
	_, err := h.ProxyRequest(context.Background(), &AIRequest{
		Messages: []ChatMessage{{Role: "user", Content: "hello"}},
	})
	if !IsAPIError(err) {
		t.Fatalf("ProxyRequest error = %v, want API error", err)
	}
}
