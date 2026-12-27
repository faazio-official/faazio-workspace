# UI Page and Action Inventory

This inventory is the Phase 0 map for turning the shipping web surfaces into one-action Gherkin flow files. It was built by reading the real Next.js pages, wrappers, drawers, dialogs and handler calls under `client/web/platform`, the marketing routes under `client/web/landingpage`, and the gateway route registrations under `server/gateway/internal`.

Scope for this pass: web UI only (`client/web/platform` and `client/web/landingpage`). The mobile app has its own surfaces and is not included in these 112 web pages. Every row is one user action or one page-opening action. No add/edit/delete/approve actions are grouped into a single row.

Legend: `[ ]` means the feature file has not been written yet. `LIVE` means the control exists in the shipping UI. `MISSING-UI` means a backend capability exists but no portal screen was found. `CONFLICT` means the screen and backend disagree and needs review.

## Summary

| Role | Pages scanned | Single-action rows | Done | Remaining |
|---|---:|---:|---:|---:|
| Public / visitor | 19 | 28 | 0 | 28 |
| Signed-in account | 1 | 2 | 0 | 2 |
| Seller | 26 | 90 | 0 | 90 |
| District Admin | 22 | 55 | 0 | 55 |
| Super Admin | 44 | 102 | 0 | 102 |
| Backend with no web UI | 0 | 6 | 0 | 6 |
| **Total** | **112** | **283** | **0** | **283** |

## Public / visitor

| Flow ID | Role | Area | Screen / Tab Path | Single User Action | Planned .feature Path | UI Status | Done |
|---|---|---|---|---|---|---|---|
| public-landing-view-home | Public | Landing | `/` | Open the Faazio home page and see entry links | `docs/flows/public/landing/view-home.feature` | LIVE | [ ] |
| public-landing-view-about | Public | Landing | Header -> "About" | Open the About page | `docs/flows/public/landing/view-about.feature` | LIVE | [ ] |
| public-landing-view-faq | Public | Landing | Header -> "FAQ" | Open the FAQ page | `docs/flows/public/landing/view-faq.feature` | LIVE | [ ] |
| public-landing-view-karaikal | Public | Landing | Karaikal launch page | Open the Karaikal page | `docs/flows/public/landing/view-karaikal.feature` | LIVE | [ ] |
| public-landing-view-partners | Public | Landing | Footer -> Partners | Open the Partners page | `docs/flows/public/landing/view-partners.feature` | LIVE | [ ] |
| public-landing-view-partner-terms | Public | Landing | Footer -> Partner Terms | Open the Partner Terms page | `docs/flows/public/landing/view-partner-terms.feature` | LIVE | [ ] |
| public-landing-view-seller-terms | Public | Landing | Footer -> Seller Terms | Open the Seller Terms page | `docs/flows/public/landing/view-seller-terms.feature` | LIVE | [ ] |
| public-landing-view-privacy | Public | Landing | Footer -> Privacy Policy | Open the Privacy Policy page | `docs/flows/public/landing/view-privacy.feature` | LIVE | [ ] |
| public-landing-view-refunds | Public | Landing | Footer -> Refund Policy | Open the Refund Policy page | `docs/flows/public/landing/view-refunds.feature` | LIVE | [ ] |
| public-landing-view-cookies | Public | Landing | Footer -> Cookies | Open the Cookies page | `docs/flows/public/landing/view-cookies.feature` | LIVE | [ ] |
| public-landing-view-disclaimer | Public | Landing | Footer -> Disclaimer | Open the Disclaimer page | `docs/flows/public/landing/view-disclaimer.feature` | LIVE | [ ] |
| public-landing-view-terms | Public | Landing | Footer -> Terms | Open the Terms page | `docs/flows/public/landing/view-terms.feature` | LIVE | [ ] |
| public-landing-view-download | Public | Landing | Header -> Download | Open the Download page | `docs/flows/public/landing/view-download.feature` | LIVE | [ ] |
| public-landing-view-help-centre | Public | Landing | Help Centre | Open the Help Centre page | `docs/flows/public/landing/view-help-centre.feature` | LIVE | [ ] |
| public-landing-view-tutorial | Public | Landing | Tutorial | Open the Tutorial page | `docs/flows/public/landing/view-tutorial.feature` | LIVE | [ ] |
| public-landing-view-sell-with-us | Public | Landing | "Sell with Us" | Open the seller application page | `docs/flows/public/landing/view-sell-with-us.feature` | LIVE | [ ] |
| public-landing-seller-business-details | Public | Landing | "Sell with Us" -> step 1 | Enter business details and continue to the next step | `docs/flows/public/landing/seller-application-business-details.feature` | LIVE | [ ] |
| public-landing-seller-documents | Public | Landing | "Sell with Us" -> documents | Upload the required business documents | `docs/flows/public/landing/seller-application-upload-documents.feature` | LIVE | [ ] |
| public-landing-seller-submit | Public | Landing | "Sell with Us" -> step 2 | Submit the seller application with payout details | `docs/flows/public/landing/seller-application-submit.feature` | LIVE | [ ] |
| public-auth-view-login | Public | Auth | `/login` | Open the sign-in page | `docs/flows/public/auth/view-login.feature` | LIVE | [ ] |
| public-auth-sign-in | Public | Auth | `/login` -> "Sign in" | Sign in with email and password | `docs/flows/public/auth/sign-in.feature` | LIVE | [ ] |
| public-auth-switch-account | Public | Auth | `/login` -> account conflict | Switch to another saved account | `docs/flows/public/auth/switch-account.feature` | LIVE | [ ] |
| public-auth-continue-active-session | Public | Auth | `/login` -> active session banner | Continue to an already active dashboard session | `docs/flows/public/auth/continue-active-session.feature` | LIVE | [ ] |
| public-auth-view-accept-invite | Public | Auth | `/accept-invite` | Open the seller invitation page | `docs/flows/public/auth/view-accept-invite.feature` | LIVE | [ ] |
| public-auth-activate-seller-invite | Public | Auth | `/accept-invite` -> "Set password & activate" | Set a password and activate a seller account | `docs/flows/public/auth/activate-seller-invite.feature` | LIVE | [ ] |
| public-auth-view-accept-admin-invite | Public | Auth | `/accept-invite/admin` | Open the district admin invitation page | `docs/flows/public/auth/view-accept-admin-invite.feature` | LIVE | [ ] |
| public-auth-activate-admin-invite | Public | Auth | `/accept-invite/admin` -> "Set password & activate" | Set a password and activate a district admin account | `docs/flows/public/auth/activate-district-admin-invite.feature` | LIVE | [ ] |
| public-auth-invalid-invite | Public | Auth | `/accept-invite` and `/accept-invite/admin` | Open an invite link with a missing or expired token | `docs/flows/public/auth/invalid-invite-link.feature` | LIVE | [ ] |

## Signed-in account

| Flow ID | Role | Area | Screen / Tab Path | Single User Action | Planned .feature Path | UI Status | Done |
|---|---|---|---|---|---|---|---|
| account-security-view | Account | Security | `/security` | Open the account security page | `docs/flows/account/security/view-security.feature` | LIVE | [ ] |
| account-security-change-password | Account | Security | `/security` -> Change password | Change the signed-in account password | `docs/flows/account/security/change-password.feature` | LIVE | [ ] |

## Seller

| Flow ID | Role | Area | Screen / Tab Path | Single User Action | Planned .feature Path | UI Status | Done |
|---|---|---|---|---|---|---|---|
| seller-shop-view-onboarding | Seller | Shop setup | Seller portal -> Onboarding | Open the seller onboarding form | `docs/flows/seller/shop-setup/view-onboarding.feature` | LIVE | [ ] |
| seller-shop-upload-fssai | Seller | Shop setup | Onboarding -> "FSSAI certificate" | Upload the FSSAI certificate | `docs/flows/seller/shop-setup/upload-fssai-certificate.feature` | LIVE | [ ] |
| seller-shop-upload-drug-licence | Seller | Shop setup | Onboarding -> "Drug licence document" | Upload the drug licence document | `docs/flows/seller/shop-setup/upload-drug-licence.feature` | LIVE | [ ] |
| seller-shop-create-vendor | Seller | Shop setup | Onboarding -> Create vendor | Create the shop profile with location, FSSAI and licence details | `docs/flows/seller/shop-setup/create-vendor.feature` | LIVE | [ ] |
| seller-shop-view-setup | Seller | Shop setup | Seller portal -> Setup | Open the setup checklist | `docs/flows/seller/shop-setup/view-setup.feature` | LIVE | [ ] |
| seller-shop-send-phone-otp | Seller | Shop setup | Setup -> Registered phone number | Send the phone verification code | `docs/flows/seller/shop-setup/send-phone-otp.feature` | LIVE | [ ] |
| seller-shop-verify-phone | Seller | Shop setup | Setup -> 6-digit code | Verify the shop phone number | `docs/flows/seller/shop-setup/verify-phone.feature` | LIVE | [ ] |
| seller-shop-sign-agreements | Seller | Shop setup | Setup -> Agreements | Sign the seller agreements | `docs/flows/seller/shop-setup/sign-agreements.feature` | LIVE | [ ] |
| seller-shop-view-stores | Seller | Shop setup | Seller portal -> Stores | Open the stores list | `docs/flows/seller/shop-setup/view-stores.feature` | LIVE | [ ] |
| seller-shop-add-store | Seller | Shop setup | Stores -> Add store | Add a new store branch | `docs/flows/seller/shop-setup/add-store.feature` | LIVE | [ ] |
| seller-shop-edit-store | Seller | Shop setup | Stores -> Edit store | Edit an existing store | `docs/flows/seller/shop-setup/edit-store.feature` | LIVE | [ ] |
| seller-shop-store-fssai | Seller | Shop setup | Stores -> FSSAI certificate | Upload or replace a store FSSAI certificate | `docs/flows/seller/shop-setup/store-upload-fssai.feature` | LIVE | [ ] |
| seller-shop-store-drug-licence | Seller | Shop setup | Stores -> Drug licence | Upload or replace a store drug licence | `docs/flows/seller/shop-setup/store-upload-drug-licence.feature` | LIVE | [ ] |
| seller-shop-store-hours | Seller | Shop setup | Stores -> Opening hours and service options | Set opening hours, instant delivery, scheduled orders and time slots | `docs/flows/seller/shop-setup/store-hours-and-service.feature` | LIVE | [ ] |
| seller-shop-view-status | Seller | Shop setup | Seller portal -> Shop status | Open the shop status page | `docs/flows/seller/shop-setup/view-shop-status.feature` | LIVE | [ ] |
| seller-shop-toggle-accepting | Seller | Shop setup | Shop status -> "Accepting orders" | Pause or resume accepting orders | `docs/flows/seller/shop-setup/toggle-accepting-orders.feature` | LIVE | [ ] |
| seller-shop-closure-reason | Seller | Shop setup | Shop status -> closure reason | Choose why the shop is closed | `docs/flows/seller/shop-setup/set-closure-reason.feature` | LIVE | [ ] |
| seller-shop-hours-override | Seller | Shop setup | Shop status -> Hours override | Open or close outside the normal opening hours | `docs/flows/seller/shop-setup/set-hours-override.feature` | LIVE | [ ] |
| seller-shop-kitchen-rush | Seller | Shop setup | Shop status -> Kitchen Rush | Add a food-shop prep buffer during a rush | `docs/flows/seller/shop-setup/set-kitchen-rush.feature` | LIVE | [ ] |
| seller-shop-inventory-shortcut | Seller | Shop setup | `/seller/inventory` deep link | Open a legacy inventory link and land on the right catalog page | `docs/flows/seller/shop-setup/inventory-deep-link.feature` | LIVE | [ ] |
| seller-shop-rush-hour-shortcut | Seller | Shop setup | `/seller/rush-hour` deep link | Open a retired Rush Hour link and land on Shop status | `docs/flows/seller/shop-setup/retired-rush-hour-link.feature` | LIVE | [ ] |
| seller-catalog-view-menus | Seller | Catalog | Seller portal -> Menus | Open the menus and dishes screen | `docs/flows/seller/catalog/view-menus.feature` | LIVE | [ ] |
| seller-catalog-add-dish | Seller | Catalog | Menus -> Add dish | Create a dish for a food shop | `docs/flows/seller/catalog/add-dish.feature` | LIVE | [ ] |
| seller-catalog-edit-dish | Seller | Catalog | Menus -> Edit dish | Edit an existing dish | `docs/flows/seller/catalog/edit-dish.feature` | LIVE | [ ] |
| seller-catalog-dish-image | Seller | Catalog | Menus -> Dish image | Upload a dish image | `docs/flows/seller/catalog/upload-dish-image.feature` | LIVE | [ ] |
| seller-catalog-create-addon | Seller | Catalog | Menus -> Add-on | Create a menu add-on | `docs/flows/seller/catalog/create-addon.feature` | LIVE | [ ] |
| seller-catalog-toggle-dish-visibility | Seller | Catalog | Menus -> Hide or submit dish | Hide a dish or send it for review | `docs/flows/seller/catalog/toggle-dish-visibility.feature` | LIVE | [ ] |
| seller-catalog-toggle-dish-stock | Seller | Catalog | Menus -> Stock | Mark a dish sold out or back in stock | `docs/flows/seller/catalog/toggle-dish-stock.feature` | LIVE | [ ] |
| seller-catalog-remove-dish | Seller | Catalog | Menus -> Remove dish | Remove a dish from the menu | `docs/flows/seller/catalog/remove-dish.feature` | LIVE | [ ] |
| seller-catalog-change-addon | Seller | Catalog | Menus -> Add-on availability | Change an add-on | `docs/flows/seller/catalog/change-addon.feature` | LIVE | [ ] |
| seller-catalog-view-products | Seller | Catalog | Seller portal -> Products | Open the products screen | `docs/flows/seller/catalog/view-products.feature` | LIVE | [ ] |
| seller-catalog-new-product | Seller | Catalog | Products -> New product | Open the new product form | `docs/flows/seller/catalog/view-new-product.feature` | LIVE | [ ] |
| seller-catalog-submit-product | Seller | Catalog | New product -> Submit | Submit a new product listing for review | `docs/flows/seller/catalog/submit-new-product.feature` | LIVE | [ ] |
| seller-catalog-edit-product | Seller | Catalog | Products -> Edit product | Open and edit an existing product | `docs/flows/seller/catalog/edit-product.feature` | LIVE | [ ] |
| seller-catalog-refresh-products | Seller | Catalog | Products -> Refresh | Refresh the product list | `docs/flows/seller/catalog/refresh-products.feature` | LIVE | [ ] |
| seller-catalog-batch-details | Seller | Catalog | Products -> Batch details | Save batch details for a product | `docs/flows/seller/catalog/save-batch-details.feature` | LIVE | [ ] |
| seller-catalog-stock-counts | Seller | Catalog | Products -> Stock | Save stock counts | `docs/flows/seller/catalog/save-stock-counts.feature` | LIVE | [ ] |
| seller-catalog-toggle-product-stock | Seller | Catalog | Products -> Out of stock / Back in stock | Mark a product out of stock or back in stock | `docs/flows/seller/catalog/toggle-product-stock.feature` | LIVE | [ ] |
| seller-catalog-trash-product | Seller | Catalog | Products -> Trash | Move a product to Trash | `docs/flows/seller/catalog/move-product-to-trash.feature` | LIVE | [ ] |
| seller-catalog-view-trash | Seller | Catalog | Products -> Trash | Open the Trash list | `docs/flows/seller/catalog/view-product-trash.feature` | LIVE | [ ] |
| seller-catalog-restore-product | Seller | Catalog | Products -> Trash -> Restore | Restore a trashed listing | `docs/flows/seller/catalog/restore-product.feature` | LIVE | [ ] |
| seller-catalog-view-pricing | Seller | Catalog | Seller portal -> Pricing | Open the pricing screen | `docs/flows/seller/catalog/view-pricing.feature` | LIVE | [ ] |
| seller-catalog-bulk-price-cut | Seller | Catalog | Pricing -> Apply percentage cut | Apply a percentage price cut | `docs/flows/seller/catalog/apply-bulk-price-cut.feature` | LIVE | [ ] |
| seller-catalog-edit-price | Seller | Catalog | Pricing -> Product price | Update one product price | `docs/flows/seller/catalog/edit-product-price.feature` | LIVE | [ ] |
| seller-catalog-view-offers | Seller | Catalog | Seller portal -> Offers | Open the offers screen | `docs/flows/seller/catalog/view-offers.feature` | LIVE | [ ] |
| seller-catalog-create-offer | Seller | Catalog | Offers -> Create offer | Create an offer | `docs/flows/seller/catalog/create-offer.feature` | LIVE | [ ] |
| seller-catalog-update-offer | Seller | Catalog | Offers -> Edit offer | Update an offer | `docs/flows/seller/catalog/update-offer.feature` | LIVE | [ ] |
| seller-catalog-remove-offer | Seller | Catalog | Offers -> Remove offer | Remove an offer | `docs/flows/seller/catalog/remove-offer.feature` | LIVE | [ ] |
| seller-catalog-view-combos | Seller | Catalog | Seller portal -> Combos | Open the combos screen | `docs/flows/seller/catalog/view-combos.feature` | LIVE | [ ] |
| seller-catalog-save-combo | Seller | Catalog | Combos -> Save combo | Create or edit a combo | `docs/flows/seller/catalog/save-combo.feature` | LIVE | [ ] |
| seller-orders-view-list | Seller | Orders | Seller portal -> Orders | Open the orders list | `docs/flows/seller/orders/view-orders.feature` | LIVE | [ ] |
| seller-orders-accept | Seller | Orders | Orders -> Accept order | Accept a new order | `docs/flows/seller/orders/accept-order.feature` | LIVE | [ ] |
| seller-orders-reject | Seller | Orders | Orders -> Reject order | Reject a new order | `docs/flows/seller/orders/reject-order.feature` | LIVE | [ ] |
| seller-orders-mark-packed | Seller | Orders | Orders -> "Ready · Mark packed" | Mark an accepted order as packed | `docs/flows/seller/orders/mark-order-packed.feature` | LIVE | [ ] |
| seller-orders-advance | Seller | Orders | Orders -> Next status button | Move an order to the next fulfilment stage | `docs/flows/seller/orders/advance-order-status.feature` | LIVE | [ ] |
| seller-orders-copy-pickup-otp | Seller | Orders | Orders -> Copy pickup OTP | Copy the pickup verification code | `docs/flows/seller/orders/copy-pickup-otp.feature` | LIVE | [ ] |
| seller-orders-filter | Seller | Orders | Orders -> Status tabs and search | Filter the order list by status or search text | `docs/flows/seller/orders/filter-orders.feature` | LIVE | [ ] |
| seller-orders-view-detail | Seller | Orders | Orders -> Order detail | Open one order's detail screen | `docs/flows/seller/orders/view-order-detail.feature` | LIVE | [ ] |
| seller-orders-detail-accept | Seller | Orders | Order detail -> Accept order | Accept an order from its detail screen | `docs/flows/seller/orders/accept-order-from-detail.feature` | LIVE | [ ] |
| seller-orders-detail-reject | Seller | Orders | Order detail -> Reject order | Reject an order from its detail screen | `docs/flows/seller/orders/reject-order-from-detail.feature` | LIVE | [ ] |
| seller-orders-prescriptions | Seller | Orders | Seller portal -> Prescriptions | Open the prescriptions queue | `docs/flows/seller/orders/view-prescriptions.feature` | LIVE | [ ] |
| seller-orders-prescription-status | Seller | Orders | Prescriptions -> Change status | Update a prescription's review status | `docs/flows/seller/orders/update-prescription-status.feature` | LIVE | [ ] |
| seller-orders-prescription-quote | Seller | Orders | Prescriptions -> Priced items -> Save quote | Save a priced quote on a prescription | `docs/flows/seller/orders/save-prescription-quote.feature` | LIVE | [ ] |
| seller-orders-prescription-ready | Seller | Orders | Prescriptions -> Mark ready | Mark a quoted prescription ready and notify the customer | `docs/flows/seller/orders/mark-prescription-ready.feature` | LIVE | [ ] |
| seller-orders-view-reviews | Seller | Orders | Seller portal -> Reviews | Open customer reviews | `docs/flows/seller/orders/view-reviews.feature` | LIVE | [ ] |
| seller-orders-view-support | Seller | Orders | Seller portal -> Support | Open seller support | `docs/flows/seller/orders/view-support.feature` | LIVE | [ ] |
| seller-orders-raise-ticket | Seller | Orders | Support -> Raise ticket | Raise a support ticket | `docs/flows/seller/orders/raise-support-ticket.feature` | LIVE | [ ] |
| seller-finance-view-money | Seller | Finance | Seller portal -> Money | Open the money overview | `docs/flows/seller/finance/view-money.feature` | LIVE | [ ] |
| seller-finance-download-invoice | Seller | Finance | Money -> Download payout invoice | Download a payout invoice | `docs/flows/seller/finance/download-payout-invoice.feature` | LIVE | [ ] |
| seller-finance-email-report | Seller | Finance | Money -> Email report | Email a financial report | `docs/flows/seller/finance/email-report.feature` | LIVE | [ ] |
| seller-finance-email-invoice | Seller | Finance | Money -> Email invoice | Email a tax invoice | `docs/flows/seller/finance/email-tax-invoice.feature` | LIVE | [ ] |
| seller-finance-view-fees | Seller | Finance | Seller portal -> Fee history | Open fee history | `docs/flows/seller/finance/view-fee-history.feature` | LIVE | [ ] |
| seller-growth-view-ads | Seller | Growth | Seller portal -> Ads | Open the ads screen | `docs/flows/seller/growth/view-ads.feature` | LIVE | [ ] |
| seller-growth-create-campaign | Seller | Growth | Ads -> Create campaign | Create a sponsored campaign | `docs/flows/seller/growth/create-ad-campaign.feature` | LIVE | [ ] |
| seller-growth-edit-campaign | Seller | Growth | Ads -> Edit campaign | Edit a sponsored campaign | `docs/flows/seller/growth/edit-ad-campaign.feature` | LIVE | [ ] |
| seller-growth-restore-listing | Seller | Growth | Ads -> Restore listing | Restore a paused or rejected ad listing | `docs/flows/seller/growth/restore-ad-listing.feature` | LIVE | [ ] |
| seller-growth-view-analytics | Seller | Growth | Seller portal -> Analytics | Open seller analytics | `docs/flows/seller/growth/view-analytics.feature` | LIVE | [ ] |
| seller-growth-view-notifications | Seller | Growth | Seller portal -> Notifications | Open notifications | `docs/flows/seller/growth/view-notifications.feature` | LIVE | [ ] |
| seller-growth-view-alert-health | Seller | Growth | Seller portal -> Alert health | Open alert health | `docs/flows/seller/growth/view-alert-health.feature` | LIVE | [ ] |
| seller-settings-view | Seller | Settings | Seller portal -> Settings | Open seller settings | `docs/flows/seller/settings/view-settings.feature` | LIVE | [ ] |
| seller-settings-edit-profile | Seller | Settings | Settings -> Edit profile -> Save changes | Edit the shop profile | `docs/flows/seller/settings/edit-shop-profile.feature` | LIVE | [ ] |
| seller-settings-payout-cycle | Seller | Settings | Settings -> Payout cycle | Change the payout cycle between weekly and monthly | `docs/flows/seller/settings/change-payout-cycle.feature` | LIVE | [ ] |
| seller-settings-bank-change | Seller | Settings | Settings -> Bank details -> Submit change request | Request a bank beneficiary change | `docs/flows/seller/settings/request-bank-change.feature` | LIVE | [ ] |
| seller-settings-invite-subuser | Seller | Settings | Settings -> Invite sub-user | Invite a team member | `docs/flows/seller/settings/invite-sub-user.feature` | LIVE | [ ] |
| seller-settings-resend-invite | Seller | Settings | Settings -> Resend invite | Create a fresh accept link for a sub-user | `docs/flows/seller/settings/resend-sub-user-invite.feature` | LIVE | [ ] |
| seller-settings-revoke-subuser | Seller | Settings | Settings -> Revoke | Revoke a sub-user's access | `docs/flows/seller/settings/revoke-sub-user.feature` | LIVE | [ ] |
| seller-settings-copy-invite | Seller | Settings | Settings -> Copy accept link | Copy a sub-user's accept link | `docs/flows/seller/settings/copy-sub-user-invite-link.feature` | LIVE | [ ] |
| seller-settings-change-email | Seller | Settings | Settings -> Email | Change the sign-in email | `docs/flows/seller/settings/change-email.feature` | LIVE | [ ] |
| seller-settings-change-password | Seller | Settings | Settings -> Password | Change the seller account password | `docs/flows/seller/settings/change-password.feature` | LIVE | [ ] |
| seller-settings-sign-out-device | Seller | Settings | Settings -> Devices -> Sign out | Sign a device out of the seller account | `docs/flows/seller/settings/sign-out-device.feature` | LIVE | [ ] |

## District Admin

| Flow ID | Role | Area | Screen / Tab Path | Single User Action | Planned .feature Path | UI Status | Done |
|---|---|---|---|---|---|---|---|
| district-overview-view-home | District Admin | Overview | District Admin -> Overview | Open the district admin overview | `docs/flows/district-admin/overview/view-overview.feature` | LIVE | [ ] |
| district-overview-view-analytics | District Admin | Overview | Overview -> Analytics | Open district analytics | `docs/flows/district-admin/overview/view-analytics.feature` | LIVE | [ ] |
| district-overview-view-audit | District Admin | Overview | Overview -> Audit | Open the district audit history | `docs/flows/district-admin/overview/view-audit.feature` | LIVE | [ ] |
| district-sellers-view-list | District Admin | Sellers | District Admin -> Sellers | Open the sellers list | `docs/flows/district-admin/sellers/view-sellers.feature` | LIVE | [ ] |
| district-sellers-filter | District Admin | Sellers | Sellers -> Status filter | Filter sellers by KYC status | `docs/flows/district-admin/sellers/filter-sellers.feature` | LIVE | [ ] |
| district-sellers-view-detail | District Admin | Sellers | Sellers -> Seller detail | Open one seller's detail screen | `docs/flows/district-admin/sellers/view-seller-detail.feature` | LIVE | [ ] |
| district-sellers-verify-document | District Admin | Sellers | Seller detail -> Verify document | Verify a seller's KYC document | `docs/flows/district-admin/sellers/verify-seller-document.feature` | LIVE | [ ] |
| district-sellers-open-document | District Admin | Sellers | Seller detail -> Document | Open a seller document for review | `docs/flows/district-admin/sellers/open-seller-document.feature` | LIVE | [ ] |
| district-sellers-request-document | District Admin | Sellers | Seller detail -> Request document | Ask the seller to upload a missing or corrected document | `docs/flows/district-admin/sellers/request-seller-document.feature` | LIVE | [ ] |
| district-sellers-save-details | District Admin | Sellers | Seller detail -> Save details | Save the seller's reviewed details | `docs/flows/district-admin/sellers/save-seller-details.feature` | LIVE | [ ] |
| district-sellers-change-status | District Admin | Sellers | Seller detail -> Account status | Approve, reject or suspend a seller account | `docs/flows/district-admin/sellers/change-seller-status.feature` | LIVE | [ ] |
| district-sellers-view-customers | District Admin | Sellers | District Admin -> Customers | Open the customers list | `docs/flows/district-admin/sellers/view-customers.feature` | LIVE | [ ] |
| district-sellers-search-customers | District Admin | Sellers | Customers -> Search | Search customers | `docs/flows/district-admin/sellers/search-customers.feature` | LIVE | [ ] |
| district-catalog-view-products | District Admin | Catalog | District Admin -> Products | Open the district products list | `docs/flows/district-admin/catalog/view-products.feature` | LIVE | [ ] |
| district-catalog-view-product-queue | District Admin | Catalog | Products -> Review queue | Open the product review queue | `docs/flows/district-admin/catalog/view-product-queue.feature` | LIVE | [ ] |
| district-catalog-approve-product | District Admin | Catalog | Product queue -> Approve | Approve a product listing | `docs/flows/district-admin/catalog/approve-product-listing.feature` | LIVE | [ ] |
| district-catalog-reject-product | District Admin | Catalog | Product queue -> Reject | Reject a product listing | `docs/flows/district-admin/catalog/reject-product-listing.feature` | LIVE | [ ] |
| district-catalog-view-addons | District Admin | Catalog | District Admin -> Add-on queue | Open the add-on review queue | `docs/flows/district-admin/catalog/view-addon-queue.feature` | LIVE | [ ] |
| district-catalog-approve-addon | District Admin | Catalog | Add-on queue -> Approve | Approve a seller add-on | `docs/flows/district-admin/catalog/approve-addon.feature` | LIVE | [ ] |
| district-catalog-reject-addon | District Admin | Catalog | Add-on queue -> Reject | Reject a seller add-on | `docs/flows/district-admin/catalog/reject-addon.feature` | LIVE | [ ] |
| district-catalog-view-content | District Admin | Catalog | District Admin -> Content | Open the content screen | `docs/flows/district-admin/catalog/view-content.feature` | LIVE | [ ] |
| district-operations-view-orders | District Admin | Operations | District Admin -> Orders | Open the district orders monitor | `docs/flows/district-admin/operations/view-orders.feature` | LIVE | [ ] |
| district-operations-escalate-order | District Admin | Operations | Orders -> Escalate | Escalate an order | `docs/flows/district-admin/operations/escalate-order.feature` | LIVE | [ ] |
| district-operations-view-pricing-audit | District Admin | Operations | District Admin -> Pricing audit | Open the pricing audit screen | `docs/flows/district-admin/operations/view-pricing-audit.feature` | LIVE | [ ] |
| district-operations-send-pricing-notice | District Admin | Operations | Pricing audit -> Send notice | Send a pricing notice to a seller | `docs/flows/district-admin/operations/send-pricing-notice.feature` | LIVE | [ ] |
| district-operations-view-coupons | District Admin | Operations | District Admin -> Coupons | Open district coupons | `docs/flows/district-admin/operations/view-coupons.feature` | LIVE | [ ] |
| district-operations-issue-coupon | District Admin | Operations | Coupons -> Issue coupon | Issue a district coupon | `docs/flows/district-admin/operations/issue-district-coupon.feature` | LIVE | [ ] |
| district-operations-retire-coupon | District Admin | Operations | Coupons -> Retire | Retire or reactivate a coupon | `docs/flows/district-admin/operations/retire-district-coupon.feature` | LIVE | [ ] |
| district-operations-view-festival | District Admin | Operations | District Admin -> Festival | Open festival governance | `docs/flows/district-admin/operations/view-festival.feature` | LIVE | [ ] |
| district-operations-festival-cap | District Admin | Operations | Festival -> Discount cap | Set the district discount cap | `docs/flows/district-admin/operations/set-festival-cap.feature` | LIVE | [ ] |
| district-operations-festival-campaign | District Admin | Operations | Festival -> Campaign | Create or change a district festival campaign | `docs/flows/district-admin/operations/manage-festival-campaign.feature` | LIVE | [ ] |
| district-operations-view-blood | District Admin | Operations | District Admin -> Blood requests | Open the blood request moderation screen | `docs/flows/district-admin/operations/view-blood-requests.feature` | LIVE | [ ] |
| district-operations-remove-blood | District Admin | Operations | Blood requests -> Remove | Remove an inappropriate blood request | `docs/flows/district-admin/operations/remove-blood-request.feature` | LIVE | [ ] |
| district-delivery-view-riders | District Admin | Delivery | District Admin -> Riders | Open the delivery partner review board | `docs/flows/district-admin/delivery/view-riders.feature` | LIVE | [ ] |
| district-delivery-review-application | District Admin | Delivery | Riders -> Applications -> Application detail | Open a rider application | `docs/flows/district-admin/delivery/view-rider-application.feature` | LIVE | [ ] |
| district-delivery-verify-rider-document | District Admin | Delivery | Rider application -> Document | Verify or reject a rider document | `docs/flows/district-admin/delivery/review-rider-document.feature` | LIVE | [ ] |
| district-delivery-request-changes | District Admin | Delivery | Rider application -> Request changes | Ask the rider for a corrected document or detail | `docs/flows/district-admin/delivery/request-rider-changes.feature` | LIVE | [ ] |
| district-delivery-reject-rider | District Admin | Delivery | Rider application -> Reject | Reject a rider application | `docs/flows/district-admin/delivery/reject-rider-application.feature` | LIVE | [ ] |
| district-delivery-approve-rider | District Admin | Delivery | Rider application -> Approve | Approve a rider application | `docs/flows/district-admin/delivery/approve-rider-application.feature` | LIVE | [ ] |
| district-delivery-activate-rider | District Admin | Delivery | Active rider -> Activate | Activate a rider account | `docs/flows/district-admin/delivery/activate-rider.feature` | LIVE | [ ] |
| district-delivery-suspend-rider | District Admin | Delivery | Active rider -> Suspend | Suspend a rider account | `docs/flows/district-admin/delivery/suspend-rider.feature` | LIVE | [ ] |
| district-delivery-view-rider-location | District Admin | Delivery | Active rider -> Location | View a rider's live location | `docs/flows/district-admin/delivery/view-rider-location.feature` | LIVE | [ ] |
| district-delivery-view-controls | District Admin | Delivery | District Admin -> Delivery controls | Open delivery controls | `docs/flows/district-admin/delivery/view-controls.feature` | LIVE | [ ] |
| district-delivery-add-blackmark | District Admin | Delivery | Controls -> Add blackmark | Add a blackmark to a rider | `docs/flows/district-admin/delivery/add-rider-blackmark.feature` | LIVE | [ ] |
| district-delivery-revoke-blackmark | District Admin | Delivery | Controls -> Revoke | Revoke a rider blackmark | `docs/flows/district-admin/delivery/revoke-rider-blackmark.feature` | LIVE | [ ] |
| district-delivery-restrict-incentives | District Admin | Delivery | Controls -> Restrict 24h or Lift restriction | Restrict a rider's incentives for 24 hours or lift the restriction | `docs/flows/district-admin/delivery/restrict-rider-incentives.feature` | LIVE | [ ] |
| district-delivery-add-incentive-rule | District Admin | Delivery | Controls -> Add rule | Add a rider incentive rule | `docs/flows/district-admin/delivery/add-incentive-rule.feature` | LIVE | [ ] |
| district-delivery-view-manual-allocation | District Admin | Delivery | District Admin -> Manual allocation | Open manual rider allocation | `docs/flows/district-admin/delivery/view-manual-allocation.feature` | LIVE | [ ] |
| district-delivery-allocate-rider | District Admin | Delivery | Manual allocation -> Allocate rider | Assign a rider to an order and start the accept window | `docs/flows/district-admin/delivery/allocate-rider.feature` | LIVE | [ ] |
| district-delivery-view-payouts | District Admin | Delivery | District Admin -> Payouts | Open the delivery payout screen | `docs/flows/district-admin/delivery/view-payouts.feature` | LIVE | [ ] |
| district-delivery-payout-action | District Admin | Delivery | Payouts -> Payout action | Approve, reject or mark a rider payout paid | `docs/flows/district-admin/delivery/process-rider-payout.feature` | LIVE | [ ] |
| district-support-view | District Admin | Support | District Admin -> Support | Open the district support queue | `docs/flows/district-admin/support/view-support.feature` | LIVE | [ ] |
| district-support-action | District Admin | Support | Support -> Ticket action | Reply to or close a support ticket | `docs/flows/district-admin/support/respond-to-ticket.feature` | LIVE | [ ] |
| district-access-view-team | District Admin | Access | District Admin -> Team & Access | Open the team screen | `docs/flows/district-admin/access/view-team.feature` | LIVE | [ ] |
| district-settings-view | District Admin | Settings | District Admin -> Settings | Open district settings | `docs/flows/district-admin/settings/view-settings.feature` | LIVE | [ ] |

## Super Admin

| Flow ID | Role | Area | Screen / Tab Path | Single User Action | Planned .feature Path | UI Status | Done |
|---|---|---|---|---|---|---|---|
| super-overview-view-analytics | Super Admin | Overview | Super Admin -> Overview | Open the platform overview | `docs/flows/super-admin/overview/view-overview.feature` | LIVE | [ ] |
| super-overview-view-audit | Super Admin | Overview | Super Admin -> Audit | Open the global audit history | `docs/flows/super-admin/overview/view-audit.feature` | LIVE | [ ] |
| super-overview-view-coverage | Super Admin | Overview | Super Admin -> Coverage | Open district and zone coverage | `docs/flows/super-admin/overview/view-coverage.feature` | LIVE | [ ] |
| super-finance-view-accountings | Super Admin | Finance | Super Admin -> Accountings | Open platform accountings | `docs/flows/super-admin/finance/view-accountings.feature` | LIVE | [ ] |
| super-finance-export-accountings | Super Admin | Finance | Accountings -> Export | Export accounting data | `docs/flows/super-admin/finance/export-accountings.feature` | LIVE | [ ] |
| super-finance-switch-basis | Super Admin | Finance | Accountings -> Accounting basis | Switch the accounting basis | `docs/flows/super-admin/finance/switch-accounting-basis.feature` | LIVE | [ ] |
| super-finance-reverse-order | Super Admin | Finance | Accountings -> Reverse | Reverse an accounting order | `docs/flows/super-admin/finance/reverse-accounting-order.feature` | LIVE | [ ] |
| super-finance-downgrade-order | Super Admin | Finance | Accountings -> Downgrade | Downgrade an accounting order | `docs/flows/super-admin/finance/downgrade-accounting-order.feature` | LIVE | [ ] |
| super-finance-writeoff-order | Super Admin | Finance | Accountings -> Write off | Mark an accounting order as written off | `docs/flows/super-admin/finance/writeoff-accounting-order.feature` | LIVE | [ ] |
| super-finance-resequence-invoices | Super Admin | Finance | Accountings -> Resequence invoices | Resequence invoice numbers | `docs/flows/super-admin/finance/resequence-invoices.feature` | LIVE | [ ] |
| super-finance-bulk-windows | Super Admin | Finance | Accountings -> Bulk windows | Generate accounting windows in bulk | `docs/flows/super-admin/finance/generate-bulk-windows.feature` | LIVE | [ ] |
| super-finance-view-payouts | Super Admin | Finance | Super Admin -> Payouts | Open platform payouts | `docs/flows/super-admin/finance/view-platform-payouts.feature` | LIVE | [ ] |
| super-finance-process-payout | Super Admin | Finance | Payouts -> Payout action | Approve, reject or mark a payout paid | `docs/flows/super-admin/finance/process-payout.feature` | LIVE | [ ] |
| super-finance-view-district-payouts | Super Admin | Finance | Super Admin -> District payouts | Open district payouts | `docs/flows/super-admin/finance/view-district-payouts.feature` | LIVE | [ ] |
| super-finance-process-district-payout | Super Admin | Finance | District payouts -> Payout action | Approve, reject or mark a district payout paid | `docs/flows/super-admin/finance/process-district-payout.feature` | LIVE | [ ] |
| super-finance-view-gst-rates | Super Admin | Finance | Super Admin -> GST rates | Open GST rates | `docs/flows/super-admin/finance/view-gst-rates.feature` | LIVE | [ ] |
| super-finance-add-gst-rate | Super Admin | Finance | GST rates -> New GST rate | Add or edit a GST rate | `docs/flows/super-admin/finance/save-gst-rate.feature` | LIVE | [ ] |
| super-finance-deactivate-gst-rate | Super Admin | Finance | GST rates -> Deactivate | Deactivate a GST rate | `docs/flows/super-admin/finance/deactivate-gst-rate.feature` | LIVE | [ ] |
| super-finance-view-pricing | Super Admin | Finance | Super Admin -> Pricing | Open platform pricing controls | `docs/flows/super-admin/finance/view-pricing.feature` | LIVE | [ ] |
| super-finance-update-pricing | Super Admin | Finance | Pricing -> Save | Update a platform pricing rule | `docs/flows/super-admin/finance/update-pricing-rule.feature` | LIVE | [ ] |
| super-finance-save-tax-settings | Super Admin | Finance | GST & Tax Control -> Platform Tax Settings -> Save | Save platform GST, TCS, TDS and default fees | `docs/flows/super-admin/finance/save-platform-tax-settings.feature` | LIVE | [ ] |
| super-finance-manage-tax-rules | Super Admin | Finance | GST & Tax Control -> Tax Rule Ledger | Draft, edit and publish a versioned tax rule | `docs/flows/super-admin/finance/manage-tax-rule-ledger.feature` | LIVE | [x] |
| super-growth-manage-festival-calendar | Super Admin | Growth | Festival & Store Offers -> Calendar Envelopes | Create, toggle or delete a festival surge envelope | `docs/flows/super-admin/growth/manage-festival-calendar.feature` | LIVE | [x] |
| super-sellers-govern-store-offers | Super Admin | Sellers | Festival & Store Offers -> Store Offers Governance | Approve, reject, kill an offer or save discount caps | `docs/flows/super-admin/sellers/govern-store-offers.feature` | LIVE | [x] |
| super-sellers-manage-contract-tiers | Super Admin | Sellers | Contract Tiers -> New tier / Assign seller | Create a contract tier or assign a seller with auto-revert | `docs/flows/super-admin/sellers/manage-contract-tiers.feature` | LIVE | [x] |
| super-delivery-control-weather | Super Admin | Delivery | Fees & Tax -> Weather Control | View weather usage and create or revert a weather override | `docs/flows/super-admin/delivery/control-weather-overrides.feature` | LIVE | [x] |
| super-finance-view-maps-costs | Super Admin | Finance | Super Admin -> Maps & API Costs | Open Maps API costs | `docs/flows/super-admin/finance/view-maps-costs.feature` | LIVE | [ ] |
| super-finance-save-maps-settings | Super Admin | Finance | Maps & API Costs -> Save settings | Save Maps billing settings | `docs/flows/super-admin/finance/save-maps-settings.feature` | LIVE | [ ] |
| super-finance-save-maps-sku | Super Admin | Finance | Maps & API Costs -> SKU id -> Save | Save a Google SKU id | `docs/flows/super-admin/finance/save-maps-sku-id.feature` | LIVE | [ ] |
| super-finance-export-maps-csv | Super Admin | Finance | Maps & API Costs -> Export CSV | Export Maps cost history | `docs/flows/super-admin/finance/export-maps-costs.feature` | LIVE | [ ] |
| super-network-view-districts | Super Admin | Network | Super Admin -> Districts | Open districts | `docs/flows/super-admin/network/view-districts.feature` | LIVE | [ ] |
| super-network-add-district | Super Admin | Network | Districts -> Add district | Add a district | `docs/flows/super-admin/network/add-district.feature` | LIVE | [ ] |
| super-network-edit-district | Super Admin | Network | Districts -> Edit district | Edit a district | `docs/flows/super-admin/network/edit-district.feature` | LIVE | [ ] |
| super-network-view-district | Super Admin | Network | Districts -> District drilldown | Open one district's drilldown | `docs/flows/super-admin/network/view-district.feature` | LIVE | [ ] |
| super-network-view-zones | Super Admin | Network | Super Admin -> Zones | Open zones | `docs/flows/super-admin/network/view-zones.feature` | LIVE | [ ] |
| super-network-toggle-district | Super Admin | Network | Zones -> District active or paused | Activate or pause a district | `docs/flows/super-admin/network/toggle-district-active.feature` | LIVE | [ ] |
| super-network-toggle-zone | Super Admin | Network | Zones -> Zone live or pause | Take a zone live or pause it | `docs/flows/super-admin/network/toggle-zone-live.feature` | LIVE | [ ] |
| super-network-save-zone | Super Admin | Network | Zones -> Create or edit zone | Create or edit a zone | `docs/flows/super-admin/network/save-zone.feature` | LIVE | [ ] |
| super-network-view-hierarchy | Super Admin | Network | Super Admin -> Hierarchy | Open the district hierarchy | `docs/flows/super-admin/network/view-hierarchy.feature` | LIVE | [ ] |
| super-network-edit-hierarchy | Super Admin | Network | Hierarchy -> Save | Change the district hierarchy | `docs/flows/super-admin/network/edit-hierarchy.feature` | LIVE | [ ] |
| super-network-view-district-admins | Super Admin | Network | Super Admin -> District admins | Open district admins | `docs/flows/super-admin/network/view-district-admins.feature` | LIVE | [ ] |
| super-network-invite-district-admin | Super Admin | Network | District admins -> Invite | Invite a district admin | `docs/flows/super-admin/network/invite-district-admin.feature` | LIVE | [ ] |
| super-network-resend-admin-invite | Super Admin | Network | District admins -> Resend invite | Resend a district admin invite | `docs/flows/super-admin/network/resend-district-admin-invite.feature` | LIVE | [ ] |
| super-delivery-view-riders | Super Admin | Delivery | Super Admin -> Riders | Open the national rider review board | `docs/flows/super-admin/delivery/view-riders.feature` | LIVE | [ ] |
| super-delivery-review-rider | Super Admin | Delivery | Riders -> Application detail | Approve, reject or request changes on a rider application | `docs/flows/super-admin/delivery/review-rider-application.feature` | LIVE | [ ] |
| super-delivery-view-controls | Super Admin | Delivery | Super Admin -> Delivery controls | Open delivery controls | `docs/flows/super-admin/delivery/view-controls.feature` | LIVE | [ ] |
| super-delivery-control-action | Super Admin | Delivery | Delivery controls -> Add or change | Add a blackmark, restriction or incentive rule | `docs/flows/super-admin/delivery/change-rider-controls.feature` | LIVE | [ ] |
| super-delivery-view-payouts | Super Admin | Delivery | Super Admin -> Delivery payouts | Open delivery payouts | `docs/flows/super-admin/delivery/view-payouts.feature` | LIVE | [ ] |
| super-delivery-process-payout | Super Admin | Delivery | Delivery payouts -> Payout action | Process a delivery payout | `docs/flows/super-admin/delivery/process-payout.feature` | LIVE | [ ] |
| super-delivery-view-tips | Super Admin | Delivery | Super Admin -> Delivery tips | Open delivery tips | `docs/flows/super-admin/delivery/view-tips.feature` | LIVE | [ ] |
| super-delivery-save-tips | Super Admin | Delivery | Delivery tips -> Save | Save a delivery tip rule | `docs/flows/super-admin/delivery/save-tip-rule.feature` | LIVE | [ ] |
| super-catalog-view-categories | Super Admin | Catalog | Super Admin -> Categories | Open categories | `docs/flows/super-admin/catalog/view-categories.feature` | LIVE | [ ] |
| super-catalog-save-category | Super Admin | Catalog | Categories -> New or Edit category | Save a category or sub-category | `docs/flows/super-admin/catalog/save-category.feature` | LIVE | [ ] |
| super-catalog-toggle-category | Super Admin | Catalog | Categories -> Activate or deactivate | Activate or deactivate a category | `docs/flows/super-admin/catalog/toggle-category.feature` | LIVE | [ ] |
| super-catalog-delete-category | Super Admin | Catalog | Categories -> Delete and move listings | Move listings and delete a category | `docs/flows/super-admin/catalog/delete-category.feature` | LIVE | [ ] |
| super-catalog-restore-category | Super Admin | Catalog | Categories -> Restore | Restore a deleted category | `docs/flows/super-admin/catalog/restore-category.feature` | LIVE | [ ] |
| super-catalog-view-products | Super Admin | Catalog | Super Admin -> Products | Open the platform product list | `docs/flows/super-admin/catalog/view-products.feature` | LIVE | [ ] |
| super-catalog-view-product-views | Super Admin | Catalog | Super Admin -> Product views | Open product view analytics | `docs/flows/super-admin/catalog/view-product-views.feature` | LIVE | [ ] |
| super-catalog-view-menus | Super Admin | Catalog | Super Admin -> Menus | Open the master menu screen | `docs/flows/super-admin/catalog/view-menus.feature` | LIVE | [ ] |
| super-catalog-view-food-master | Super Admin | Catalog | Super Admin -> Food master | Open the food master list | `docs/flows/super-admin/catalog/view-food-master.feature` | LIVE | [ ] |
| super-catalog-search-food-master | Super Admin | Catalog | Food master -> Search | Search the food master | `docs/flows/super-admin/catalog/search-food-master.feature` | LIVE | [ ] |
| super-growth-view-ads | Super Admin | Growth | Super Admin -> Ads | Open platform ads | `docs/flows/super-admin/growth/view-ads.feature` | LIVE | [ ] |
| super-growth-save-ad-rate | Super Admin | Growth | Ads -> Rate card -> Save | Update an ad rate | `docs/flows/super-admin/growth/update-ad-rate.feature` | LIVE | [ ] |
| super-growth-edit-campaign | Super Admin | Growth | Ads -> Edit campaign | Update a platform ad campaign | `docs/flows/super-admin/growth/update-ad-campaign.feature` | LIVE | [ ] |
| super-growth-view-coupons | Super Admin | Growth | Super Admin -> Coupons | Open global coupons | `docs/flows/super-admin/growth/view-coupons.feature` | LIVE | [ ] |
| super-growth-issue-coupon | Super Admin | Growth | Coupons -> Issue global coupon | Issue a global coupon | `docs/flows/super-admin/growth/issue-global-coupon.feature` | LIVE | [ ] |
| super-growth-toggle-coupon | Super Admin | Growth | Coupons -> Retire or reactivate | Retire or reactivate a coupon | `docs/flows/super-admin/growth/toggle-global-coupon.feature` | LIVE | [ ] |
| super-growth-view-festival | Super Admin | Growth | Super Admin -> Festival governance | Open festival governance | `docs/flows/super-admin/growth/view-festival.feature` | LIVE | [ ] |
| super-growth-festival-cap | Super Admin | Growth | Festival governance -> Discount cap | Set the global discount cap | `docs/flows/super-admin/growth/set-global-festival-cap.feature` | LIVE | [ ] |
| super-growth-view-referrals | Super Admin | Growth | Super Admin -> Referrals | Open referral settings | `docs/flows/super-admin/growth/view-referrals.feature` | LIVE | [ ] |
| super-growth-view-rewards | Super Admin | Growth | Super Admin -> Rewards | Open the rewards program | `docs/flows/super-admin/growth/view-rewards.feature` | LIVE | [ ] |
| super-growth-save-rewards | Super Admin | Growth | Rewards -> Save | Update the rewards program | `docs/flows/super-admin/growth/update-rewards-program.feature` | LIVE | [ ] |
| super-sellers-view-list | Super Admin | Sellers | Super Admin -> Sellers | Open the platform sellers list | `docs/flows/super-admin/sellers/view-sellers.feature` | LIVE | [ ] |
| super-sellers-view-detail | Super Admin | Sellers | Sellers -> Seller detail | Open one seller's detail screen | `docs/flows/super-admin/sellers/view-seller-detail.feature` | LIVE | [ ] |
| super-sellers-kyc-action | Super Admin | Sellers | Seller detail -> KYC action | Verify, reject or request a seller document | `docs/flows/super-admin/sellers/review-seller-document.feature` | LIVE | [ ] |
| super-sellers-change-status | Super Admin | Sellers | Seller detail -> Status | Approve, reject or suspend a seller | `docs/flows/super-admin/sellers/change-seller-status.feature` | LIVE | [ ] |
| super-sellers-view-change-requests | Super Admin | Sellers | Super Admin -> Seller change requests | Open seller change requests | `docs/flows/super-admin/sellers/view-change-requests.feature` | LIVE | [ ] |
| super-sellers-approve-change | Super Admin | Sellers | Change requests -> Approve or reject | Approve or reject a seller change request | `docs/flows/super-admin/sellers/review-seller-change-request.feature` | LIVE | [ ] |
| super-sellers-view-drafts | Super Admin | Sellers | Super Admin -> Sell-with-us drafts | Open seller application drafts | `docs/flows/super-admin/sellers/view-application-drafts.feature` | LIVE | [ ] |
| super-sellers-draft-action | Super Admin | Sellers | Sell-with-us drafts -> Draft action | Review, resume or delete a seller application draft | `docs/flows/super-admin/sellers/review-application-draft.feature` | LIVE | [ ] |
| super-sellers-view-approvals | Super Admin | Sellers | Super Admin -> Approvals | Open pending approvals | `docs/flows/super-admin/sellers/view-approvals.feature` | LIVE | [ ] |
| super-access-view-users | Super Admin | Access | Super Admin -> Users | Open the users list | `docs/flows/super-admin/access/view-users.feature` | LIVE | [ ] |
| super-access-search-users | Super Admin | Access | Users -> Search and filters | Search or filter users | `docs/flows/super-admin/access/search-users.feature` | LIVE | [ ] |
| super-access-view-user | Super Admin | Access | Users -> User 360 | Open a user's 360 profile | `docs/flows/super-admin/access/view-user-profile.feature` | LIVE | [ ] |
| super-access-user-action | Super Admin | Access | User 360 -> Account action | Change a user's role or access | `docs/flows/super-admin/access/change-user-access.feature` | LIVE | [ ] |
| super-access-view-credentials | Super Admin | Access | Super Admin -> Credentials | Open account credentials | `docs/flows/super-admin/access/view-credentials.feature` | LIVE | [ ] |
| super-access-update-credential | Super Admin | Access | Credentials -> Update | Update an account credential | `docs/flows/super-admin/access/update-credential.feature` | LIVE | [ ] |
| super-access-reset-password | Super Admin | Access | Credentials -> Reset password | Reset an account password | `docs/flows/super-admin/access/reset-account-password.feature` | LIVE | [ ] |
| super-content-view-notifications | Super Admin | Content | Super Admin -> Notifications | Open notification operations | `docs/flows/super-admin/content/view-notifications.feature` | LIVE | [ ] |
| super-content-send-notification | Super Admin | Content | Notifications -> Send | Send a platform notification | `docs/flows/super-admin/content/send-platform-notification.feature` | LIVE | [ ] |
| super-content-view-sdui | Super Admin | Content | Super Admin -> SDUI | Open screen layout controls | `docs/flows/super-admin/content/view-sdui.feature` | LIVE | [ ] |
| super-content-publish-sdui | Super Admin | Content | SDUI -> Publish | Publish a screen layout change | `docs/flows/super-admin/content/publish-sdui.feature` | LIVE | [ ] |
| super-content-rollback-sdui | Super Admin | Content | SDUI -> Rollback | Roll back a screen layout version | `docs/flows/super-admin/content/rollback-sdui.feature` | LIVE | [ ] |
| super-content-reset-sdui | Super Admin | Content | SDUI -> Restore shipped layout | Restore the shipped layout | `docs/flows/super-admin/content/reset-sdui-layout.feature` | LIVE | [ ] |
| super-content-view-layouts | Super Admin | Content | Super Admin -> Layouts | Open layout versions | `docs/flows/super-admin/content/view-layouts.feature` | LIVE | [ ] |
| super-content-rollback-layout | Super Admin | Content | Layouts -> Rollback | Roll back a layout version | `docs/flows/super-admin/content/rollback-layout.feature` | LIVE | [ ] |
| super-content-view-legal | Super Admin | Content | Super Admin -> Legal | Open legal documents | `docs/flows/super-admin/content/view-legal.feature` | LIVE | [ ] |
| super-content-edit-legal | Super Admin | Content | Legal -> Save | Save a new legal document version | `docs/flows/super-admin/content/save-legal-document.feature` | LIVE | [ ] |
| super-content-view-orders | Super Admin | Content | Super Admin -> Orders | Open platform orders | `docs/flows/super-admin/content/view-orders.feature` | LIVE | [ ] |
| super-content-view-order | Super Admin | Content | Orders -> Order detail | Open one platform order | `docs/flows/super-admin/content/view-order-detail.feature` | LIVE | [ ] |
| super-settings-view-config | Super Admin | Settings | Super Admin -> App config | Open app configuration | `docs/flows/super-admin/settings/view-app-config.feature` | LIVE | [ ] |
| super-settings-save-config | Super Admin | Settings | App config -> New or Edit config key | Create or update an app configuration key | `docs/flows/super-admin/settings/save-app-config.feature` | LIVE | [ ] |
| super-settings-remove-config | Super Admin | Settings | App config -> Remove | Remove an app configuration key | `docs/flows/super-admin/settings/remove-app-config.feature` | LIVE | [ ] |
| super-settings-update-upi-qr | Super Admin | Settings | App config -> Delivery UPI QR | Update or clear the delivery UPI QR | `docs/flows/super-admin/settings/update-delivery-upi-qr.feature` | LIVE | [ ] |
| super-settings-view-velocity | Super Admin | Settings | Super Admin -> Velocity | Open velocity controls | `docs/flows/super-admin/settings/view-velocity.feature` | LIVE | [ ] |
| super-settings-save-velocity | Super Admin | Settings | Velocity -> Save | Save a velocity rule | `docs/flows/super-admin/settings/save-velocity-rule.feature` | LIVE | [ ] |
| super-settings-view-platform-settings | Super Admin | Settings | Super Admin -> Settings | Open platform settings | `docs/flows/super-admin/settings/view-settings.feature` | LIVE | [ ] |
| super-settings-save-platform-settings | Super Admin | Settings | Settings -> Save | Save platform settings | `docs/flows/super-admin/settings/save-platform-settings.feature` | LIVE | [ ] |

## Backend Capabilities With No Web UI

No open `MISSING-UI` findings remain. The six findings from the pricing control-plane inventory
(festival calendar, platform tax settings, weather override, weather usage, store offers,
contract tiers) are now backed by portal screens and are tracked in the main table above as
`super-growth-manage-festival-calendar`, `super-finance-save-tax-settings`,
`super-delivery-control-weather`, `super-sellers-govern-store-offers` and
`super-sellers-manage-contract-tiers`.

| Flow ID | Role | Area | Screen / Tab Path | Single User Action | Planned .feature Path | UI Status | Done |
|---|---|---|---|---|---|---|---|

## Legacy Catch-All Stubs to Replace

None found under `docs/flows/`. The existing flow files are domain-oriented specs (`checkout/place-order.md`, `delivery/fulfillment-lifecycle.md`, `notifications/push-outbox.md`, `platform/auth-rbac.md`, `sellers/public-application.md`, `checkout/cancel-refund.md`) rather than role-console catch-all stubs. They can stay as domain references while the UI-first `.feature` files are added.
