package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Client talks to the live gateway over HTTP. Every call is a real endpoint: no fixtures,
// no in-memory substitutes, and a failed call is reported as a failure rather than retried
// into a plausible-looking state.
type Client struct {
	base string
	hc   *http.Client
}

type apiError struct {
	Status  int
	Code    string `json:"code"`
	Message string `json:"error"`
	Body    string
}

func (e *apiError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("http %d %s: %s", e.Status, e.Code, e.Message)
	}
	if e.Message != "" {
		return fmt.Sprintf("http %d: %s", e.Status, e.Message)
	}
	return fmt.Sprintf("http %d: %s", e.Status, strings.TrimSpace(e.Body))
}

func newClient(base string) *Client {
	return &Client{
		base: strings.TrimRight(base, "/"),
		hc:   &http.Client{Timeout: 45 * time.Second},
	}
}

// errOf turns the client's typed-nil *apiError into a real nil error. Returning the pointer
// straight out of an `error` function makes every success look like a failure.
func errOf(e *apiError) error {
	if e == nil {
		return nil
	}
	return e
}

func (c *Client) do(ctx context.Context, method, path, token string, body any) ([]byte, *apiError) {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, &apiError{Status: 0, Message: "encode request: " + err.Error()}
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return nil, &apiError{Status: 0, Message: err.Error()}
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := c.hc.Do(req)
	if err != nil {
		return nil, &apiError{Status: 0, Message: "gateway unreachable: " + err.Error()}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		e := &apiError{Status: resp.StatusCode, Body: string(raw)}
		_ = json.Unmarshal(raw, e)
		if e.Message == "" {
			e.Message = http.StatusText(resp.StatusCode)
		}
		return raw, e
	}
	return raw, nil
}

func (c *Client) get(ctx context.Context, path, token string, out any) *apiError {
	raw, err := c.do(ctx, http.MethodGet, path, token, nil)
	if err != nil {
		return err
	}
	return decodeInto(raw, out)
}

func (c *Client) post(ctx context.Context, path, token string, body, out any) *apiError {
	raw, err := c.do(ctx, http.MethodPost, path, token, body)
	if err != nil {
		return err
	}
	return decodeInto(raw, out)
}

func (c *Client) put(ctx context.Context, path, token string, body, out any) *apiError {
	raw, err := c.do(ctx, http.MethodPut, path, token, body)
	if err != nil {
		return err
	}
	return decodeInto(raw, out)
}

func decodeInto(raw []byte, out any) *apiError {
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return &apiError{Status: 0, Message: "decode response: " + err.Error(), Body: string(raw)}
	}
	return nil
}

func q(s string) string { return url.PathEscape(s) }

// orderView is the delivery.Order projection the harness asserts on. The gateway returns it
// bare from /delivery/* and wrapped as {order: ...} or {data: ...} from some admin/checkout
// routes, so decodeOrder accepts any of those shapes.
type orderView struct {
	OrderID          string     `json:"orderId"`
	CustomerOrderID  string     `json:"customerOrderId"`
	StoreID          string     `json:"storeId"`
	RiderID          string     `json:"riderId"`
	Status           string     `json:"status"`
	DispatchAttempts int        `json:"dispatchAttempts"`
	Stops            []stopView `json:"stops"`
}

type stopView struct {
	StopID           string   `json:"stopId"`
	StopType         string   `json:"stopType"`
	Status           string   `json:"status"`
	Sequence         int      `json:"sequence"`
	RequiresOTP      bool     `json:"requiresOtp"`
	PickupVerifiedAt string   `json:"pickupVerifiedAt,omitempty"`
	Latitude         *float64 `json:"latitude,omitempty"`
	Longitude        *float64 `json:"longitude,omitempty"`
}

// point is where the stop actually is. The gateway omits coordinates it does not hold, so callers
// pass the coordinate the scenario asked for and let the stop override it when it is known.
func (s stopView) point(fallback point) point {
	if s.Latitude == nil || s.Longitude == nil {
		return fallback
	}
	return point{Lat: *s.Latitude, Lng: *s.Longitude}
}

func decodeOrder(raw []byte) (orderView, error) {
	var o orderView
	if err := json.Unmarshal(raw, &o); err == nil && o.OrderID != "" {
		return o, nil
	}
	var wrapped struct {
		Order *orderView `json:"order"`
		Data  *orderView `json:"data"`
	}
	if err := json.Unmarshal(raw, &wrapped); err != nil {
		return o, err
	}
	if wrapped.Order != nil && wrapped.Order.OrderID != "" {
		return *wrapped.Order, nil
	}
	if wrapped.Data != nil && wrapped.Data.OrderID != "" {
		return *wrapped.Data, nil
	}
	return o, fmt.Errorf("no delivery order in response: %s", truncate(string(raw), 200))
}

func (o orderView) stop(kind string) (stopView, bool) {
	for _, s := range o.Stops {
		if s.StopType == kind {
			return s, true
		}
	}
	return stopView{}, false
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
