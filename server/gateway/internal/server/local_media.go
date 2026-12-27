package server

import (
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/faazio/server/gateway/internal/platform/r2"
)

const localMediaMaxBytes = 25 << 20

// localMediaHandler serves the local-only filesystem object store. It is mounted only when the
// gateway runs with LOCAL_MEDIA_DIR set and verifies the same exp/sig query the local presigner
// emits, so a request without a live signature is refused.
func localMediaHandler(signer *r2.Signer) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		bucket := chi.URLParam(r, "bucket")
		key := strings.TrimLeft(chi.URLParam(r, "key"), "/")
		if key == "" || !signer.VerifyLocal(r.Method, bucket, key, r.URL.Query()) {
			http.Error(w, `{"error":"forbidden"}`, http.StatusForbidden)
			return
		}
		switch r.Method {
		case http.MethodPut:
			body, err := io.ReadAll(io.LimitReader(r.Body, localMediaMaxBytes+1))
			if err != nil || len(body) > localMediaMaxBytes {
				http.Error(w, `{"error":"too_large"}`, http.StatusRequestEntityTooLarge)
				return
			}
			if err := signer.LocalPut(bucket, key, body); err != nil {
				http.Error(w, `{"error":"store_failed"}`, http.StatusInternalServerError)
				return
			}
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			if err := signer.DeleteObject(r.Context(), bucket, key); err != nil {
				http.Error(w, `{"error":"delete_failed"}`, http.StatusInternalServerError)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		default:
			body, err := signer.LocalRead(bucket, key)
			if err != nil {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Cache-Control", "private, no-store, max-age=0")
			w.Header().Set("Content-Type", mediaContentType(key))
			_, _ = w.Write(body)
		}
	}
}

func mediaContentType(key string) string {
	if t := mime.TypeByExtension(filepath.Ext(key)); t != "" {
		return t
	}
	return "application/octet-stream"
}
