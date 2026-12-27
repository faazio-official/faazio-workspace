// Package authz is the single route → capability map for the partner portal's admin surface (0179).
//
// Why a map and not per-handler checks: the portal had ~70 admin routes authorized by role alone.
// Security review showed a role check cannot express "this super sub admin may read catalog but not
// delete it", and a per-handler retrofit drifts the moment a route is added. The map is checked by
// auth.Require for every request (so a missing capability is a hard 403), and
// TestAdminRouteCapabilityCoverage walks the real router and fails the build when a route exists
// without a map entry. Adding an admin route therefore requires naming its capability.
//
// Keys are "METHOD /route/pattern", exactly as chi reports them (RoutePattern()).
package authz

// Lookup returns the capability a route requires and whether the route is in the map. For an
// either-of route it returns the first key, so the 403 message and the coverage test keep one
// shape; Allowed is what a caller must consult to honour every key.
func Lookup(method, pattern string) (string, bool) {
	c, ok := routes[method+" "+pattern]
	return c, ok
}

// Allowed returns every capability that opens a route: one key for an ordinary route, several
// when any one of them is enough (the Zones operations read, which both the map console on
// districts.read and the Dispatch tab on delivery.dispatch must open). ok is false when the route
// is outside the map.
func Allowed(method, pattern string) ([]string, bool) {
	key := method + " " + pattern
	if keys, ok := either[key]; ok {
		return keys, true
	}
	if c, ok := routes[key]; ok {
		return []string{c}, true
	}
	return nil, false
}

// Size reports the number of mapped routes (the coverage test asserts it is non-trivial).
func Size() int { return len(routes) }

// Routes returns a copy of the map (tests and documentation generation).
func Routes() map[string]string {
	out := make(map[string]string, len(routes))
	for k, v := range routes {
		out[k] = v
	}
	return out
}

// routes is built once at init from the compact table below; grouping by capability keeps the
// intent readable and the diff small when a route moves.
var routes = build()

// either holds the routes two grants may open. The first key is also listed in `routes`, so
// Lookup, the coverage walk and the 403 message all stay single-key; only the allow check reads
// this table.
var either = buildEither()

func buildEither() map[string][]string {
	m := map[string][]string{}
	add := func(keys []string, routes ...string) {
		for _, k := range routes {
			m[k] = keys
		}
	}
	// The zone operations read: the map console holds districts.read, the Dispatch tab holds
	// delivery.dispatch (and delivery.read for the board itself). Either opens it.
	add([]string{"districts.read", "delivery.dispatch"},
		"GET /admin/zones/{zoneId}/health")
	// A district admin manages its own team through hierarchy.districtTeam.allow; the hierarchy
	// repo still narrows every row/edit to the caller's district and requires the delegation
	// flag, so opening the route never adds cross-district visibility.
	add([]string{"portalUsers.read", "hierarchy.districtTeam.allow"},
		"GET /admin/hierarchy/admins",
		"GET /admin/hierarchy/admins/{id}",
		"GET /admin/hierarchy/capabilities")
	add([]string{"portalUsers.manage", "hierarchy.districtTeam.allow"},
		"POST /admin/hierarchy/admins",
		"PATCH /admin/hierarchy/admins/{id}",
		"DELETE /admin/hierarchy/admins/{id}")
	add([]string{"audit.read", "hierarchy.districtTeam.allow"},
		"GET /admin/hierarchy/admins/{id}/history")
	return m
}

func build() map[string]string {
	m := map[string]string{}
	add := func(capability string, keys ...string) {
		for _, k := range keys {
			if _, dup := m[k]; dup {
				panic("authz: duplicate route " + k)
			}
			m[k] = capability
		}
	}

	add("appConfig.read", "GET /admin/app-config", "GET /admin/legal")
	add("appConfig.manage", "PUT /admin/app-config/{key}", "DELETE /admin/app-config/{key}",
		"PUT /admin/legal/{slug}")

	add("districts.read", "GET /admin/districts", "GET /admin/districts/trash",
		// 0246 H3 zones console: read-only zone list, inspector and unserved demand.
		"GET /admin/zones", "GET /admin/zones/{zoneId}", "GET /admin/zones/unserved-hotspots",
		// 0253 zone operations read. Also reachable with delivery.dispatch — see buildEither.
		"GET /admin/zones/{zoneId}/health")
	add("districts.manage",
		"POST /admin/districts", "PUT /admin/districts/{code}", "DELETE /admin/districts/{code}",
		"DELETE /admin/districts/{code}/permanent", "POST /admin/districts/{code}/restore",
		"PATCH /admin/districts/{code}/toggle",
		// 0246 H3 zones console: every zone mutation is district-scoped in the handler.
		"POST /admin/zones", "PUT /admin/zones/{zoneId}/boundary",
		"POST /admin/zones/{zoneId}/split", "POST /admin/zones/merge",
		"POST /admin/zones/{zoneId}/rollback/{version}",
		"PATCH /admin/zones/{zoneId}/status", "PATCH /admin/zones/{zoneId}/controls",
		// 0250 zero-manual H3 zones: fill a district's zero-cell zone and the bulk fill.
		"POST /admin/districts/{code}/zones/auto-generate",
		"POST /admin/zones/auto-generate-active")
	// The district-vertical coverage read is a read: it maps to coverage.read, so holding
	// coverage.read actually opens a board (the coverage key is no longer grant-only).
	add("coverage.read", "GET /admin/district-verticals/views")

	add("districtAdmins.read", "GET /district-admins")
	add("districtAdmins.manage",
		"POST /district-admins", "PUT /district-admins/{id}", "DELETE /district-admins/{id}",
		"POST /district-admins/{id}/resend-invite")

	add("audit.read", "GET /audit-logs")
	add("audit.purge", "POST /audit-logs/purge")

	add("portalUsers.read", "GET /admin/portal-users", "GET /admin/portal-users/trash",
		"GET /admin/seller-credentials",
		// 0237: the Team & Access devices sheet (any admin tier's active sign-ins).
		"GET /admin/portal-users/{userId}/devices")
	add("portalUsers.manage",
		"POST /admin/portal-users", "PUT /admin/portal-users/{id}", "DELETE /admin/portal-users/{id}",
		"POST /admin/portal-users/{id}/restore", "PUT /admin/portal-users/{id}/password",
		"GET /admin/portal-users/{id}/password",
		// 0237: remote sign-out of one admin device, and sign-out-everywhere for one login.
		"DELETE /admin/portal-users/{userId}/devices/{sessionId}",
		"DELETE /admin/portal-users/{userId}/devices")

	add("alerts.read", "GET /admin/alerts")
	add("alerts.manage", "POST /admin/alerts/{alertID}/ack")

	add("catalog.read",
		"GET /admin/categories", "GET /admin/categories/trash", "GET /admin/categories/{id}/attribute-groups",
		"GET /admin/food-master", "GET /admin/combos")
	add("categories.manage",
		"PUT /admin/categories/rail-layout", "PUT /admin/categories/{id}/attribute-groups")
	add("storefronts.manage", "PUT /admin/seller-stores/{id}/customer-visibility")

	add("riders.read", "GET /admin/delivery-boys", "GET /admin/delivery-boys/{id}/location",
		"GET /admin/delivery/blackmarks", "GET /admin/delivery/referrals")
	add("riders.blacklist", "PUT /delivery/boys/{id}/blacklist",
		"POST /admin/delivery/blackmarks", "POST /admin/delivery/blackmarks/{blackmarkId}/revoke",
		"PUT /admin/delivery-boys/{id}/controls",
		// 0241 reversible lifecycle: returning a blacklisted rider to VERIFIED.
		"PUT /admin/delivery/boys/{id}/unblacklist")
	add("riders.manage",
		"GET /admin/delivery/incentive-rules", "POST /admin/delivery/incentive-rules",
		"GET /admin/delivery/incentive-rules/{ruleId}",
		"PUT /admin/delivery/incentive-rules/{ruleId}",
		"DELETE /admin/delivery/incentive-rules/{ruleId}",
		// 0241 reversible lifecycle: face re-enrolment reset, un-suspend and a staged
		// vehicle upgrade applied after review.
		"POST /admin/delivery/boys/{id}/reset-face",
		"PUT /admin/delivery/boys/{id}/unsuspend",
		"PUT /admin/delivery/boys/{id}/approve-vehicle")

	add("orders.read", "GET /admin/orders", "GET /admin/orders/{orderID}", "GET /admin/district/orders",
		"POST /admin/district/orders/{orderID}/escalate", "POST /admin/district/pricing-audit/contact")
	add("orders.manage", "PUT /admin/orders/{orderID}/status")

	add("delivery.read",
		"GET /admin/delivery/orders", "GET /admin/delivery/orders/{orderId}",
		"GET /admin/delivery/orders/{orderId}/riders")
	add("delivery.dispatch",
		"POST /admin/delivery/orders/{orderId}/allocate", "POST /admin/delivery/orders/{orderId}/manual-fare",
		"PUT /admin/delivery/orders/{orderId}/payout-mode")

	add("deliveryPayouts.read", "GET /admin/delivery/payouts", "GET /admin/delivery/tips",
		"GET /admin/delivery/cod-deposits", "GET /admin/delivery/payout-batches")
	add("deliveryPayouts.markPaid", "POST /admin/delivery/payouts/{orderId}/mark-paid",
		"POST /admin/delivery/cod-deposits/{depositId}/{action}", "POST /admin/delivery/payout-batches",
		"POST /admin/delivery/payout-batches/{batchId}/mark-paid",
		"POST /admin/delivery/payout-batches/{batchId}/status")

	add("payouts.read",
		"GET /admin/seller/payouts", "GET /admin/seller/payout-invoices/{payoutId}")
	add("payouts.markPaid", "POST /admin/seller/payouts/{sellerId}/mark-paid")

	add("sellers.read", "GET /admin/sellers/{id}/ledger", "GET /admin/sellers/{id}/devices",
		"GET /admin/sellers/contract-tiers", "GET /admin/sellers/contract-assignments")
	add("sellers.activity.read", "GET /admin/seller-activity")

	add("festival.read", "GET /admin/festival/calendar")
	add("festival.manage", "POST /admin/festival/calendar", "PUT /admin/festival/calendar/{id}",
		"DELETE /admin/festival/calendar/{id}")

	add("sdui.read",
		"GET /sdui/layout", "GET /sdui/epoch", "GET /admin/sdui/layout", "GET /admin/sdui/layouts",
		"GET /admin/sdui/versions", "GET /admin/sdui/districts", "POST /admin/sdui/preview")
	add("sdui.manage",
		"POST /admin/sdui/layouts/reset",
		"POST /admin/sdui/layouts/publish", "POST /admin/sdui/layouts/rollback",
		"POST /admin/sdui/media", "POST /admin/sdui/media/upload-url")

	add("tax.read",
		"GET /admin/tax/gst-rate-categories", "GET /admin/tax/category-gst-rates",
		"GET /admin/tax/order-pricing", "GET /admin/tax/settings",
		"GET /admin/tax/rule-versions")
	add("tax.manage",
		"POST /admin/tax/gst-rate-categories", "PUT /admin/tax/gst-rate-categories/{id}",
		"DELETE /admin/tax/gst-rate-categories/{id}", "PUT /admin/tax/category-gst-rates/{id}",
		"PUT /admin/tax/order-pricing", "PUT /admin/tax/settings",
		"POST /admin/tax/rule-versions", "PUT /admin/tax/rule-versions/{id}",
		"POST /admin/tax/rule-versions/{id}/publish", "POST /admin/tax/simulate",
		"GET /admin/tax/simulate")

	add("weather.read", "GET /admin/weather/usage", "GET /admin/weather/overrides")
	add("weather.manage", "PUT /admin/weather/override", "POST /admin/weather/overrides",
		"POST /admin/weather/overrides/{id}/revert")

	// 0257 Google Maps Platform India-SKU usage & cost console. Reading the spend board and its
	// CSV reconciliation is a read; editing the USD→INR/GST/cap settings or a SKU id is a manage.
	add("mapsCosts.read", "GET /admin/costs/maps", "GET /admin/costs/maps/events.csv")
	add("mapsCosts.manage", "PUT /admin/costs/maps/settings", "PATCH /admin/costs/maps/sku/{skuKey}")

	add("notifications.read", "GET /admin/notifications")
	add("notifications.manage", "POST /notifications/drain")
	add("productViews.read", "GET /admin/product-views")
	add("userTrail.read", "GET /admin/user-trail")

	// 0179 hierarchy + approvals queue.
	add("portalUsers.read", "GET /admin/hierarchy/admins", "GET /admin/hierarchy/admins/{id}",
		"GET /admin/hierarchy/capabilities")
	// The geo picker is a geography read, not a login-board read: it maps to geo.read, so the
	// key a Super Admin is shown for the district picker is the key the picker enforces.
	add("geo.read", "GET /admin/hierarchy/geo")
	add("portalUsers.manage",
		"POST /admin/hierarchy/admins", "PATCH /admin/hierarchy/admins/{id}",
		"DELETE /admin/hierarchy/admins/{id}")
	add("audit.read", "GET /admin/hierarchy/admins/{id}/history")
	add("approvals.read", "GET /admin/approvals/", "GET /admin/approvals/actions")
	add("approvals.decide", "POST /admin/approvals/{id}/decide")
	add("approvals.read", "POST /admin/approvals/")

	// Admin console routes that live outside /admin. They were role-gated only (StateAdmin/SuperAdmin),
	// which locked out every delegated role; auth.Require now enforces the capability map on them.
	add("customers.read", "GET /customers")

	add("analytics.read", "GET /analytics/series", "GET /analytics/ranks", "GET /analytics/routing")
	add("ads.read", "GET /ads/slots", "GET /ads/slots/{id}", "GET /ads/orders", "GET /ads/rate-card")
	// `GET /ads/admin/overview` was retired with the prepaid wallet (0208): the Super Admin's
	// per-seller ads board is role-gated on its own group, so no capability maps a route the router
	// no longer serves (`TestEveryMappedRouteExists`).
	add("ads.manage", "PUT /ads/slots/{id}", "PUT /ads/rate-card")

	add("categories.manage",
		"POST /categories", "PUT /categories/{id}", "PATCH /categories/{id}/toggle",
		"DELETE /categories/{id}", "POST /categories/{id}/restore")
	add("catalog.delete", "DELETE /categories/{id}/permanent")
	add("districtAdmins.read", "GET /admin/district-payout-accounts")
	add("districtAdmins.manage", "PATCH /admin/district-payout-accounts/{id}")
	add("items.override", "PATCH /admin/items/product/{id}/override",
		"PATCH /admin/items/menu/{venueId}/{dishId}/override")
	// The Food dish review queue (0240) is the moderator's read of a dish that cannot go live
	// without a decision, so reading it is the same catalog read the products board uses.
	add("catalog.read", "GET /admin/menus/queue")
	add("sellers.manage", "DELETE /admin/sellers/{id}/devices/{sessionId}",
		"POST /admin/sellers/contract-tiers", "PUT /admin/sellers/contract-tiers/{code}",
		"POST /admin/sellers/contract-assignments", "PUT /admin/sellers/contract-assignments/{id}")

	add("content.manage", "PUT /media/{id}/status", "DELETE /media/{id}", "POST /media/gc")
	add("appConfig.manage", "PUT /app-config/delivery-upi-qr")

	add("promo.read", "GET /promo/campaigns/{id}", "GET /promo/coupons",
		"GET /admin/store-offers/governance", "GET /admin/promo/offer-policy")
	add("promo.manage",
		"PUT /promo/sector-caps", "POST /promo/campaigns", "PUT /promo/campaigns/{id}",
		"PUT /promo/optins/{id}/status", "POST /promo/coupons", "PUT /promo/coupons/{id}/toggle",
		"PUT /admin/store-offers/{id}/approval", "POST /admin/store-offers/{id}/kill",
		"PUT /admin/promo/offer-policy")

	add("reviews.moderate", "PUT /reviews/{id}/moderate")
	add("reports.read",
		"GET /rewards/ledger", "GET /rewards/rates", "GET /rewards/achievers")
	add("promo.manage",
		"GET /admin/seller-store-offers", "PUT /admin/seller-store-offers/{id}",
		"DELETE /admin/seller-store-offers/{id}")
	add("rewards.manage", "PUT /rewards/rates", "GET /admin/referrals")
	add("orders.read", "GET /admin/users/{id}/360")
	add("analytics.read",
		"GET /admin/analytics/financials", "GET /admin/analytics/velocity",
		"GET /admin/products/{id}/stats",
		"GET /admin/accountings/basis", "GET /admin/accountings/consistency",
		"GET /admin/accountings/export")
	add("accountings.basis.manage",
		"POST /admin/accountings/basis",
		"POST /admin/accountings/orders/{orderId}/reverse",
		"POST /admin/accountings/orders/{orderId}/downgrade",
		"PATCH /admin/accountings/orders/{orderId}/status",
		"POST /admin/accountings/orders/{orderId}/writeoff",
		"POST /admin/accountings/bulk-windows",
		"POST /admin/accountings/invoice-sequence/resequence")

	add("sellerDrafts.manage", "GET /seller-drafts", "DELETE /seller-drafts/{userId}")
	add("enquiries.read", "GET /seller/fee-change-requests")
	// Bank / COD / shop-detail change review (0212): reading the queue is a seller read, deciding it
	// moves a payout destination, so it needs the manage capability.
	add("sellers.read", "GET /admin/seller-change-requests")
	add("sellers.manage",
		"PATCH /admin/seller-change-requests/{requestId}/approve",
		"PATCH /admin/seller-change-requests/{requestId}/reject")

	add("sellers.read",
		"GET /sellers", "GET /sellers/{id}", "GET /sellers/{id}/detail", "GET /sellers/{id}/kyc")
	add("sellers.review",
		"PATCH /sellers/{id}/status", "POST /sellers/{id}/verify-kyc", "POST /sellers/{id}/verify-doc/{docType}",
		"POST /sellers/{id}/reject")
	add("sellers.manage",
		"POST /sellers/{id}/kyc", "PUT /sellers/{id}/kyc/{docType}",
		"POST /sellers/{id}/document-requests", "PATCH /sellers/{id}/platform-fee",
		"PATCH /seller/fee-change-requests/{id}/approve", "PATCH /seller/fee-change-requests/{id}/reject")
	add("sellers.delete",
		"GET /sellers/{id}/deletion-preview", "DELETE /sellers/{id}", "POST /sellers/{id}/cancel-deletion")

	add("support.read", "GET /support/tickets")
	add("support.manage", "PUT /support/tickets/{id}", "PUT /returns/{id}")
	// The blood-requests board (GET /blood-requests) is deliberately public: the donor app and the
	// public site read it anonymously with contact/address redacted. A capability there would be
	// inert (the route is mounted outside auth.Require), so only the moderation write is mapped —
	// and its group mounts auth.Require, which is what makes blood.manage bite.
	add("blood.manage", "DELETE /blood-requests/{id}")

	add("payouts.read", "GET /settlements")
	add("deliveryPayouts.markPaid", "POST /delivery/payouts/{orderId}/settle")
	add("riders.manage", "PUT /delivery/register/{id}/activate", "PUT /delivery/boys/{id}/suspend")
	// 0258 optional contactless drop proof: the admin order drawer reads it on the delivery board it
	// already opens, so it carries the same delivery read the drawer does.
	add("delivery.read", "GET /admin/delivery/orders/{orderId}/drop-photo")

	return m
}
