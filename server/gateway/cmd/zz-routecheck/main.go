package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"

	"github.com/faazio/server/gateway/internal/platform/auth"
	"github.com/faazio/server/gateway/internal/platform/authz"
	"github.com/faazio/server/gateway/internal/platform/config"
	"github.com/faazio/server/gateway/internal/server"
	"github.com/go-chi/chi/v5"
)

var exempt = map[string]bool{
	"POST /district-admins/accept-invite": true,
	"POST /seller/sub-users/accept":       true,
}

func main() {
	router := server.NewRouter(server.Deps{Config: config.Config{}}).(*chi.Mux)
	seen := map[string]bool{}
	missing := []string{}
	checked := 0
	_ = chi.Walk(router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		key := method + " " + route
		seen[key] = true
		if os.Getenv("ZZ_ALL") != "" {
			fmt.Printf("ALL %s\n", key)
		}
		if exempt[key] || !(strings.HasPrefix(route, "/admin") || strings.HasPrefix(route, "/audit-logs") ||
			strings.HasPrefix(route, "/district-admins") || strings.HasPrefix(route, "/state-admins")) {
			return nil
		}
		checked++
		if os.Getenv("ZZ_LIST") != "" {
			fmt.Println(key)
		}
		if _, ok := authz.Lookup(method, route); !ok {
			missing = append(missing, key)
		}
		return nil
	})
	bad := 0
	for key, cap := range authz.Routes() {
		if !seen[key] {
			fmt.Printf("STALE MAP: %s -> %s\n", key, cap)
			bad++
		}
	}
	for _, m := range missing {
		fmt.Printf("MISSING MAP: %s\n", m)
		bad++
	}
	fmt.Printf("admin routes checked=%d missing=%d stale=%d\n", checked, len(missing), bad-len(missing))

	do := func(id auth.Identity) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodDelete, "/admin/app-config/some-key", nil)
		req = req.WithContext(auth.WithIdentity(req.Context(), id))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	denied := do(auth.Identity{Role: auth.RoleDistrictSubAdmin})
	fmt.Printf("no-grant: %d %s\n", denied.Code, strings.TrimSpace(denied.Body.String()))
	allowed := do(auth.Identity{Role: auth.RoleDistrictSubAdmin, Capabilities: []string{"appConfig.manage"}})
	fmt.Printf("with-grant: %d\n", allowed.Code)
	if denied.Code != http.StatusForbidden || !strings.Contains(denied.Body.String(), "appConfig.manage") {
		fmt.Println("GATE FAILED: missing grant was not refused with the capability named")
		bad++
	}
	if allowed.Code == http.StatusForbidden {
		fmt.Println("GATE FAILED: capability holder refused")
		bad++
	}
	if bad > 0 {
		os.Exit(1)
	}
}
