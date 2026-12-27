package r2

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// localSignKey signs /local-media URLs in the local-only object store. It never leaves this process
// and grants nothing outside LOCAL_MEDIA_DIR.
var localSignKey = []byte("faazio-local-media-v1")

func (s *Signer) localPath(bucket, key string) (string, error) {
	if bucket == "" || key == "" || strings.Contains(bucket, "/") || strings.Contains(bucket, "..") || strings.Contains(key, "..") {
		return "", errors.New("r2: invalid local object key")
	}
	root := filepath.Join(s.localDir, bucket)
	full := filepath.Join(root, filepath.FromSlash(key))
	if full != root && !strings.HasPrefix(full, root+string(filepath.Separator)) {
		return "", errors.New("r2: invalid local object key")
	}
	return full, nil
}

func localSig(method, bucket, key string, exp int64) string {
	mac := hmac.New(sha256.New, localSignKey)
	_, _ = mac.Write([]byte(method + "\n" + bucket + "\n" + key + "\n" + strconv.FormatInt(exp, 10)))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Signer) localURL(method, bucket, key string, expires time.Duration) (string, error) {
	if s.publicBase == "" {
		return "", errors.New("r2: public base not configured")
	}
	if _, err := s.localPath(bucket, key); err != nil {
		return "", err
	}
	exp := s.now().Add(expires).Unix()
	u := s.publicBase + "/local-media/" + url.PathEscape(bucket) + "/" + (&url.URL{Path: key}).EscapedPath() +
		"?exp=" + strconv.FormatInt(exp, 10) + "&sig=" + localSig(method, bucket, key, exp)
	return u, nil
}

// VerifyLocal checks a /local-media query signature and expiry for method/bucket/key.
func (s *Signer) VerifyLocal(method, bucket, key string, q url.Values) bool {
	if !s.Local() {
		return false
	}
	if _, err := s.localPath(bucket, key); err != nil {
		return false
	}
	exp, err := strconv.ParseInt(q.Get("exp"), 10, 64)
	if err != nil || exp < s.now().Unix() {
		return false
	}
	return hmac.Equal([]byte(q.Get("sig")), []byte(localSig(method, bucket, key, exp)))
}

// LocalPut writes bytes to the local object store.
func (s *Signer) LocalPut(bucket, key string, body []byte) error {
	full, err := s.localPath(bucket, key)
	if err != nil {
		return err
	}
	dir := filepath.Dir(full)
	if err := os.MkdirAll(dir, 0o777); err != nil {
		return err
	}
	for d := dir; strings.HasPrefix(d, s.localDir); d = filepath.Dir(d) {
		_ = os.Chmod(d, 0o777)
		if d == s.localDir {
			break
		}
	}
	return os.WriteFile(full, body, 0o644)
}

// LocalRead returns the stored object bytes.
func (s *Signer) LocalRead(bucket, key string) ([]byte, error) {
	full, err := s.localPath(bucket, key)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(full)
}

// LocalPublicRead serves a public-bucket object through the /assets route without a signature.
func (s *Signer) LocalPublicRead(key string) ([]byte, error) {
	return s.LocalRead(s.publicBucket, key)
}

// LocalMethodAllowed reports whether method can be served by the /local-media handler.
func LocalMethodAllowed(method string) bool {
	return method == http.MethodGet || method == http.MethodPut || method == http.MethodDelete
}
