package portal

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
)

// Vault seals the recoverable display copy of a portal credential's current password (0181
// password_view). The sign-in authority stays the one-way Argon2id hash; this copy exists only so
// the credentials console can show the password again. It is AES-256-GCM encrypted under a key
// derived from PORTAL_PEPPER, so a stolen database without the env secret reveals nothing.
type Vault struct{ aead cipher.AEAD }

// NewVault derives the data key from the portal pepper. An empty pepper is local-dev only, the same
// posture as the hasher (docs/RUNBOOKS/PORTAL_AUTH.md).
func NewVault(pepper string) *Vault {
	mac := hmac.New(sha256.New, []byte(pepper))
	mac.Write([]byte("faazio.portal.password-view.v1"))
	block, err := aes.NewCipher(mac.Sum(nil))
	if err != nil {
		// 32-byte key: aes.NewCipher cannot fail here.
		panic("portal: vault key: " + err.Error())
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		panic("portal: vault gcm: " + err.Error())
	}
	return &Vault{aead: aead}
}

// Seal returns base64(nonce || ciphertext) for a password the console should be able to show again.
func (v *Vault) Seal(password string) (string, error) {
	if password == "" {
		return "", errors.New("portal: empty password")
	}
	nonce := make([]byte, v.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := v.aead.Seal(nonce, nonce, []byte(password), nil)
	return base64.RawStdEncoding.EncodeToString(sealed), nil
}

// Open decrypts a value written by Seal. A value sealed under a different pepper (rotated secret)
// fails authentication rather than returning garbage.
func (v *Vault) Open(sealed string) (string, error) {
	if sealed == "" {
		return "", errors.New("portal: no sealed password")
	}
	raw, err := base64.RawStdEncoding.DecodeString(sealed)
	if err != nil {
		return "", errors.New("portal: bad sealed password")
	}
	if len(raw) < v.aead.NonceSize() {
		return "", errors.New("portal: bad sealed password")
	}
	nonce, body := raw[:v.aead.NonceSize()], raw[v.aead.NonceSize():]
	plain, err := v.aead.Open(nil, nonce, body, nil)
	if err != nil {
		return "", errors.New("portal: sealed password does not open")
	}
	return string(plain), nil
}

// Vault builds the display vault on the same pepper the hasher already holds, so a caller that only
// carries a *Hasher (the seller-login provisioner) can seal a password it minted.
func (h *Hasher) Vault() *Vault { return NewVault(string(h.pepper)) }

// Seal keeps the recoverable display copy of a password the console issues (0181), so callers that
// depend only on Hasher — admins, hierarchy — can write it without importing Vault.
func (h *Hasher) Seal(password string) (string, error) { return h.Vault().Seal(password) }
