package main

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"
)

// tokenIssuer mints legacy-Supabase HS256 bearer tokens for the gateway's own verifier.
// It is a developer-terminal QA tool: it never ships in a mobile bundle, and the secret is
// read from the git-ignored gateway .env (or the process environment) and never printed.
type tokenIssuer struct {
	secret []byte
	ttl    time.Duration
}

func newTokenIssuer(secret []byte) *tokenIssuer {
	return &tokenIssuer{secret: secret, ttl: 2 * time.Hour}
}

type tokenClaims struct {
	Sub      string `json:"sub"`
	Phone    string `json:"phone,omitempty"`
	Email    string `json:"email,omitempty"`
	AppRole  string `json:"app_role,omitempty"`
	SellerID string `json:"seller_id,omitempty"`
	State   string `json:"state_code,omitempty"`
	Iat     int64  `json:"iat"`
	Exp     int64  `json:"exp"`
	Iss     string `json:"iss"`
}

func (t *tokenIssuer) mint(claims tokenClaims) (string, error) {
	if len(t.secret) == 0 {
		return "", fmt.Errorf("gateway JWT secret is empty")
	}
	now := time.Now()
	claims.Iss = "faazio-rider-qa"
	claims.Iat = now.Unix()
	claims.Exp = now.Add(t.ttl).Unix()

	header, err := json.Marshal(map[string]string{"alg": "HS256", "typ": "JWT"})
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	signing := enc.EncodeToString(header) + "." + enc.EncodeToString(payload)
	mac := hmac.New(sha256.New, t.secret)
	mac.Write([]byte(signing))
	return signing + "." + enc.EncodeToString(mac.Sum(nil)), nil
}

// personaSub derives a stable UUID from a persona label. The gateway resolves (and provisions)
// users by auth uid, so a stable sub keeps every run bound to the same real checkout.users row.
func personaSub(label string) string {
	sum := sha1.Sum([]byte("rider-qa:" + label))
	b := sum[:16]
	b[6] = (b[6] & 0x0f) | 0x50 // v5 layout
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// readEnvKey returns one key from the environment, falling back to an .env file. Only the
// requested key is read; the file is never dumped or logged.
func readEnvKey(key string, envFile string) (string, error) {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v, nil
	}
	if envFile == "" {
		return "", fmt.Errorf("%s is not set and no env file was found", key)
	}
	raw, err := os.ReadFile(envFile)
	if err != nil {
		return "", fmt.Errorf("read %s: %w", envFile, err)
	}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		name, value, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(name) != key {
			continue
		}
		value = strings.TrimSpace(value)
		value = strings.Trim(value, `"'`)
		if value != "" {
			return value, nil
		}
	}
	return "", fmt.Errorf("%s is not set in %s", key, envFile)
}

func normalizePhone(p string) string {
	digits := make([]rune, 0, len(p))
	for _, r := range p {
		if r >= '0' && r <= '9' {
			digits = append(digits, r)
		}
	}
	s := string(digits)
	switch {
	case len(s) == 10:
		return "+91" + s
	case len(s) == 12 && strings.HasPrefix(s, "91"):
		return "+" + s
	case len(s) > 0:
		return "+" + s
	default:
		return ""
	}
}
