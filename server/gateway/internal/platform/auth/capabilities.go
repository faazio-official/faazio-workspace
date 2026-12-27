package auth

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"sync"
)

// Capability registry. The JSON below is the single definition of every capability the portal can
// grant and the role baselines; scripts/gen-admin-capabilities.mjs renders it to
// client/web/platform/src/lib/auth/capabilities.ts and a drift test fails when the two diverge.
// Authority: docs/architecture/admin-hierarchy.md.

//go:embed capabilities.json
var capabilityRegistryJSON []byte

// Risk levels. owner-only is never delegable: no grant can confer it on anyone but a SUPER_ADMIN.
const (
	RiskNormal      = "normal"
	RiskDestructive = "destructive"
	RiskOwnerOnly   = "owner-only"
)

// Scopes a capability may be exercised in.
const (
	ScopeGlobal   = "global"
	ScopeDistrict = "district"
)

// Capability describes one grantable permission.
type Capability struct {
	Key         string   `json:"key"`
	Label       string   `json:"label"`
	Description string   `json:"description"`
	Scope       string   `json:"scope"`
	Risk        string   `json:"risk"`
	// Category is the plain-English console section this capability belongs to (title case), so the
	// grant editor can group every key under the board an operator already recognises.
	Category string `json:"category,omitempty"`
	// Example is one concrete sentence showing what turning the permission on lets an admin do.
	Example string `json:"example,omitempty"`
	// RiskBadge is the plain badge the editor renders: "standard" | "approval_required" |
	// "owner_only". Derived from Risk + DualControl so the UI never guesses.
	RiskBadge string `json:"riskBadge,omitempty"`
	// Pages are the admin routes this permission unlocks (the exact console pages), so a Super
	// Admin sees which screens they are turning on or off before they save.
	Pages       []string `json:"pages,omitempty"`
	DualControl bool     `json:"dualControl,omitempty"`
	DependsOn   []string `json:"dependsOn,omitempty"`
}

// Badge resolves the plain-English risk badge for a capability.
func (c Capability) Badge() string {
	switch {
	case c.Risk == RiskOwnerOnly:
		return "owner_only"
	case c.DualControl:
		return "approval_required"
	default:
		return "standard"
	}
}

// Delegable reports whether a grant may hand this capability to a sub admin.
func (c Capability) Delegable() bool { return c.Risk != RiskOwnerOnly }

type registryDoc struct {
	Version      int                 `json:"version"`
	Capabilities []Capability        `json:"capabilities"`
	Roles        map[string][]string `json:"roles"`
}

var (
	registryOnce sync.Once
	registry     map[string]Capability
	baselines    map[string]map[string]struct{}
	registryErr  error
)

func loadRegistry() {
	registryOnce.Do(func() {
		var doc registryDoc
		if err := json.Unmarshal(capabilityRegistryJSON, &doc); err != nil {
			registryErr = fmt.Errorf("capability registry: %w", err)
			return
		}
		registry = make(map[string]Capability, len(doc.Capabilities))
		for _, c := range doc.Capabilities {
			if c.Key == "" {
				registryErr = errors.New("capability registry: empty key")
				return
			}
			if _, dup := registry[c.Key]; dup {
				registryErr = fmt.Errorf("capability registry: duplicate key %q", c.Key)
				return
			}
			registry[c.Key] = c
		}
		baselines = make(map[string]map[string]struct{}, len(doc.Roles))
		for role, keys := range doc.Roles {
			set := make(map[string]struct{}, len(keys))
			for _, k := range keys {
				if k != "*" {
					if _, ok := registry[k]; !ok {
						registryErr = fmt.Errorf("capability registry: role %s lists unknown capability %q", role, k)
						return
					}
				}
				set[k] = struct{}{}
			}
			baselines[role] = set
		}
		for _, role := range []string{RoleSuperAdmin, RoleSuperSubAdmin, RoleSuperZonalAdmin, RoleDistrictAdmin,
			RoleDistrictSubAdmin, RoleJillaAdmin, RoleJillaSubAdmin, RoleZonalAdmin, RoleZonalSubAdmin, RoleSeller} {
			if _, ok := baselines[role]; !ok {
				registryErr = fmt.Errorf("capability registry: role %s has no baseline", role)
				return
			}
		}
	})
}

// CapabilityByKey returns the definition for a key.
func CapabilityByKey(key string) (Capability, bool) {
	loadRegistry()
	c, ok := registry[key]
	return c, ok
}

// KnownCapabilities lists every capability key, sorted.
func KnownCapabilities() []string {
	loadRegistry()
	out := make([]string, 0, len(registry))
	for k := range registry {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// ValidCapability reports whether the key exists in the registry.
func ValidCapability(key string) bool {
	loadRegistry()
	_, ok := registry[key]
	return ok
}

// RoleBaseline returns the fixed capability set a role always holds. An expired grant removes
// granted capabilities but never the baseline.
func RoleBaseline(role string) []string {
	loadRegistry()
	set, ok := baselines[role]
	if !ok {
		return nil
	}
	if _, all := set["*"]; all {
		return KnownCapabilities()
	}
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// EffectiveCapabilities is what a login can actually do: role baseline ∪ granted, minus anything the
// grant cannot confer, with all capabilities dropped once the grant has expired.
func EffectiveCapabilities(role string, granted []string, grantExpired bool) []string {
	seen := map[string]struct{}{}
	for _, k := range RoleBaseline(role) {
		seen[k] = struct{}{}
	}
	if !grantExpired {
		for _, k := range granted {
			c, ok := CapabilityByKey(k)
			if !ok || c.Risk == RiskOwnerOnly {
				continue
			}
			if role == RoleSeller || role == RoleDistrictAdmin {
				// These roles may be narrowed by grants but never widened past their baseline.
				continue
			}
			seen[k] = struct{}{}
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// DelegableSubset filters a capability list down to what a parent may hand a child, checking the
// parent really holds each one. Owner-only and unknown keys are dropped.
func DelegableSubset(parent []string, wanted []string) ([]string, []string) {
	held := make(map[string]struct{}, len(parent))
	for _, k := range parent {
		held[k] = struct{}{}
	}
	ok := make([]string, 0, len(wanted))
	rejected := make([]string, 0)
	for _, k := range wanted {
		c, exists := CapabilityByKey(k)
		if !exists || !c.Delegable() {
			rejected = append(rejected, k)
			continue
		}
		if _, has := held[k]; !has {
			rejected = append(rejected, k)
			continue
		}
		ok = append(ok, k)
	}
	sort.Strings(ok)
	sort.Strings(rejected)
	return ok, rejected
}

// Can reports whether the caller holds a capability.
func Can(ctx context.Context, capability string) bool {
	id, ok := ctx.Value(identityKey{}).(Identity)
	if !ok {
		return false
	}
	return id.HasCapability(capability)
}

// HasCapability reports a capability on a resolved identity.
func (id Identity) HasCapability(capability string) bool {
	if id.GrantExpired {
		// Only the role baseline survives an expired grant.
		for _, k := range RoleBaseline(id.Role) {
			if k == "*" || k == capability {
				return true
			}
		}
		return false
	}
	if len(id.Capabilities) == 0 {
		// Pre-0179 and test-injected identities carry no minted set: fall back to the role
		// baseline so a live session is never locked out after the upgrade.
		for _, k := range RoleBaseline(id.Role) {
			if k == capability {
				return true
			}
		}
		return false
	}
	for _, k := range id.Capabilities {
		if k == "*" || k == capability {
			return true
		}
	}
	return false
}

// RequireCapability is the server-side authorization gate: every admin route declares the
// capability it needs (see internal/server/routecapabilities.go). A caller without it gets 403.
func RequireCapability(capability string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if Can(r.Context(), capability) {
				next.ServeHTTP(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"you do not have permission for this action","code":"forbidden","capability":"` + capability + `"}`))
		})
	}
}
