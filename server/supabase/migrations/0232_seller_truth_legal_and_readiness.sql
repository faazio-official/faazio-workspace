-- 0232 — Seller truth: one phone per shop/account, DB-backed legal documents and setup readiness.
-- Authority: docs/architecture/db-schema.md §12 (sellers), monolith-breakdown.md §1 (sellers context).
--
-- Why:
--   1. A shop phone, an owner phone and an email must map 1:1 to one seller account. Two accounts
--      claiming the same number is how duplicate shops appeared on the review queue, so the shop
--      phone gets the same partial unique index the owner phone already has (0197).
--   2. The legal texts every seller signs are versioned rows, not copy baked into a landing page:
--      Super Admin reviews and updates them in the portal, and a seller's acceptance records the
--      exact version accepted (legal_versions_accepted) so a later update re-opens signing.
--   3. setup_completed_at records the moment the seller finished "Set up your shop" (details, KYC
--      documents, phone OTP and every active agreement), which is what the product/menu gates read.
--
-- Re-runnable: the dedupe steps only clear a colliding phone, every column is guarded with
-- if not exists, the documents seed with on conflict do nothing.

-- ---------------------------------------------------------------- one active shop per phone
-- Two live shops sharing a number (a merchant who submitted twice before the guard existed) would
-- refuse the unique index below. Keep the shop that advanced furthest through review and clear the
-- phone on the losers: the row, its listings and its history stay.
with ranked as (
  select id,
         row_number() over (
           partition by right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10)
           order by case approval_status
                      when 'ACTIVE' then 0
                      when 'PENDING_REVIEW' then 1
                      when 'SUSPENDED' then 2
                      else 3
                    end,
                    updated_at desc nulls last,
                    id
         ) as rn
    from directory.stores
   where phone is not null
     and length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 10
     and approval_status <> 'REJECTED'::seller_status
)
update directory.stores st
   set phone = null,
       updated_at = now()
  from ranked r
 where st.id = r.id
   and r.rn > 1;

create unique index if not exists stores_phone_active_uniq
  on directory.stores (right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10))
  where phone is not null
    and length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 10
    and approval_status <> 'REJECTED'::seller_status;

comment on index directory.stores_phone_active_uniq is
  'One non-rejected shop per phone number, compared on the trailing ten digits (0232). A shop phone identifies one account, so no two shops can claim it.';

-- ---------------------------------------------------------------- owner phone index, digit-normalised
-- 0197 keyed the index on right(phone, 10), which only holds while every value is canonical. The
-- guard writes "+91XXXXXXXXXX", but a legacy or operator-typed value may carry spaces, dashes or
-- brackets, so the key is the digits themselves — the same expression the duplicate guard reads.
with ranked_owner as (
  select seller_id,
         row_number() over (
           partition by right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10)
           order by case status
                      when 'ACTIVE' then 0
                      when 'SUSPENDED' then 1
                      when 'PENDING_REVIEW' then 2
                      else 3
                    end,
                    updated_at desc nulls last,
                    created_at desc nulls last
         ) as rn
    from sellers.sellers
   where phone is not null
     and length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 10
     and status not in ('REJECTED'::seller_status, 'PENDING_DELETION'::seller_status)
)
update sellers.sellers s
   set phone = null,
       updated_at = now()
  from ranked_owner r
 where s.seller_id = r.seller_id
   and r.rn > 1;

drop index if exists sellers_phone_active_uniq;
create unique index if not exists sellers_phone_active_uniq
  on sellers.sellers (right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10))
  where phone is not null
    and length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 10
    and status not in ('REJECTED'::seller_status, 'PENDING_DELETION'::seller_status);

-- ---------------------------------------------------------------- setup readiness columns
alter table sellers.sellers
  add column if not exists legal_versions_accepted jsonb not null default '{}'::jsonb;
alter table sellers.sellers
  add column if not exists setup_completed_at timestamptz;

comment on column sellers.sellers.legal_versions_accepted is
  'Map of legal document slug -> version the seller last accepted (0232). A row whose version lags the active admins.legal_documents.version re-opens signing.';
comment on column sellers.sellers.setup_completed_at is
  'When "Set up your shop" was completed in full (details, KYC documents, phone OTP, active agreements). Readiness is recomputed on every read; this records the moment it first held.';

-- ---------------------------------------------------------------- legal documents (versioned, portal-managed)
create schema if not exists admins;

create table if not exists admins.legal_documents (
  slug         text primary key,                      -- SELLER_TERMS | PARTNER_AGREEMENT | IP_LICENSE | CUSTOMER_TERMS | PRIVACY_POLICY
  audience     text not null check (audience in ('SELLER', 'CUSTOMER', 'ALL')),
  title        text not null,
  summary      text not null default '',
  body_md      text not null,
  version      int not null default 1,
  updated_by   text not null default '',
  updated_at   timestamptz not null default now()
);

comment on table admins.legal_documents is
  'Versioned legal texts served at GET /public/legal and updated by Super Admin at PUT /admin/legal/{slug} (view and update only — no create, no delete). Sellers sign the active SELLER/ALL versions.';

insert into admins.legal_documents (slug, audience, title, summary, body_md, version)
values
  (
    'SELLER_TERMS',
    'SELLER',
    'Seller & Partner Terms',
    'The merchant agreement for selling on Faazio — contract tier and commission, payouts, KYC and compliance, the content and IP licence, and how the partnership can end.',
    $md$# Seller & Partner Terms

## 1. Acceptance and parties

These Seller & Partner Terms ("Partner Terms") are a legal agreement between you (the business that applies to sell on Faazio) and Faazio ("Faazio", "we", "us", or "our"), which operates the Faazio apps and the website at https://faazio.com.

They apply to every shop you operate on Faazio Mart, Faazio Food, and Faazio Pharma. By applying to become a Partner you agree to these Partner Terms, our Terms & Conditions, our Privacy Policy, and the Content & IP Licence in section 9.

The binding acceptance happens in the Faazio Seller portal: you tick each acceptance separately and our server records the date and time, a hashed form of the connecting IP address, the account that accepted, and the version of the document you accepted. If you do not agree, do not submit an application.

You confirm that you are at least 18 years old and authorised to bind the business you are applying for.

## 2. Your application and account

A Faazio Partner account may own one or more shops. Each shop is listed with its own app, category, address, map pin, and any licence that applies to it. You are responsible for every shop under your account, including the people who help you run it.

One phone number and one email address identify one Faazio Partner account. Do not create a second account to operate the same business or to claim a phone number that is already registered to another shop.

## 3. Your shops and listings

Everything you list must be accurate, legal and available. Prices, pack sizes, stock, photographs, ingredients, dietary information and opening hours must match what a customer receives. You may not list prescription medicines without a valid drug licence, and you may not list food without the FSSAI registration that applies to your business.

## 4. Verification, KYC, and compliance

You provide the business details, bank details, tax identifiers and documents we ask for, and you keep them current. We may verify them with a provider or an operator. A shop cannot sell until its details, documents, phone verification and agreements are complete. We may suspend a shop whose licences expire, whose details cannot be verified, or whose conduct puts customers at risk.

## 5. Contract tier, commission, and fees

Your rate card (contract tier) is the commission and settlement terms you accept at registration and is recorded against your account. We may change the rate card with written notice; a change applies to orders placed after the notice takes effect.

Commission is charged on each delivered order. Applicable taxes are collected and remitted as required by law, and statutory deductions (including TCS and TDS where they apply) are withheld from your payouts and reflected on your statements.

## 6. Payouts and settlement

Payouts settle after delivery, net of commission, taxes and deductions, on the cycle of your rate card. Payouts are made to the bank account or UPI ID you registered. A change of payout destination is reviewed before it takes effect, and we are not responsible for a payment made to details you failed to keep current.

## 7. Your obligations and service standards

You pack and hand over orders to the agreed standard, honour the orders you accept, keep your kitchen or counter clean and compliant, and staff your shop during the hours you publish. Repeated late hand-overs, cancellations after acceptance, or wrong items may lead to a lower search placement or suspension.

## 8. Customer information

You receive customer information only to fulfil an order. You may not use it for marketing, share it with anyone else, or retain it after the order is complete.

## 9. Content and IP licence

You grant Faazio a royalty-free, worldwide licence to use your brand name, logo, product images, menus and other material you upload, for the apps, the website and marketing campaigns, for as long as your account is active and the agreement continues. You confirm you own or control everything you upload, and you indemnify us against a claim that they do not.

## 10. Suspension and termination

Either side may end this agreement with written notice. We may suspend a shop immediately for a breach of these Partner Terms, a food-safety or licensing failure, fraud, or a legal requirement. On termination we settle the orders already delivered and remove your listings; your records remain available for the period the law requires.

## 11. Responsibility and liability

You are responsible for the goods you sell, the licences you hold and the taxes you owe. To the extent permitted by law, Faazio's liability to you in connection with an order is limited to the commission we earned on that order.

## 12. Governing law and disputes

These Partner Terms are governed by the laws of India, and the courts at our registered place of business have exclusive jurisdiction, without prejudice to any remedy you may have under consumer or competition law.

## 13. Changes and contact

We may update these Partner Terms and will publish a new version here. Continued use of the seller portal after a version is published requires you to accept it. Questions about these Partner Terms can be sent to our partner support address.$md$,
    1
  ),
  (
    'PARTNER_AGREEMENT',
    'SELLER',
    'Seller / Partner Agreement',
    'What you commit to as a Faazio seller partner — accurate business details, licences, service standards, and the review rights Faazio keeps.',
    $md$# Seller / Partner Agreement

## 1. What you commit to

As a Faazio seller partner you commit to the following, for every shop you operate on Faazio Mart, Faazio Food and Faazio Pharma.

## 2. Accurate details

Your business name, owner details, PAN, GSTIN, FSSAI or drug licence, bank account, shop address and map pin are accurate and belong to the business that is applying. You will update them in the seller portal when they change.

## 3. Licences and compliance

You hold every licence the goods you sell require, you display the licence number on your shop profile where the law or our policy requires it, and you will not sell a regulated product once the licence has lapsed or been cancelled.

## 4. Service standards

You keep prices, stock and opening hours up to date, accept and prepare orders within the time you publish, pack them so they arrive as described, and hand them over to the delivery partner at the counter.

## 5. Menu and listing quality

Every listing carries a real photograph, an accurate name and description, a truthful price and, where it applies, the correct dietary mark. You may not list a product that is not for sale, or duplicate a listing to win search placement.

## 6. Review and removal

Faazio may review your shops, listings, licences and documents at any time and may remove or delist a listing, or suspend a shop, that breaks these commitments or the Seller & Partner Terms.

## 7. One account per business

You will not create a second Faazio partner account for the same business, or register a phone number or email that already belongs to another Faazio partner account, to obtain a second listing or a second rate card.

## 8. Effect

This agreement takes effect when you accept it in the seller portal, and continues for as long as your account is active. Accepting this agreement does not limit any obligation you have under the Seller & Partner Terms, which prevail over this summary where they differ.$md$,
    1
  ),
  (
    'IP_LICENSE',
    'SELLER',
    'Content & IP Licence',
    'How Faazio may use your brand name, logo, product images and menus while your shop sells on Faazio.',
    $md$# Content & IP Licence

## 1. Licence you grant

You grant Faazio a royalty-free, worldwide, non-exclusive licence to use, reproduce, resize, crop, display and distribute the brand name, logo, shop-front photographs, product images, menus, descriptions and other material you upload, for the purpose of operating the Faazio apps and the website at https://faazio.com, and for promoting your shop on our own channels and marketing campaigns.

## 2. Where the material may appear

The licence covers the Faazio customer apps (Mart, Food, Pharma, and community features), the Faazio website, order confirmations, receipts, search and recommendation surfaces, and promotional material Faazio produces for its own channels.

## 3. Duration

The licence lasts while your partner account is active and ends when the Seller & Partner Terms end, except that Faazio may keep a copy for the period it is required to retain business records, and may continue to show material in a cached page or an already-printed campaign for a reasonable period.

## 4. Your warranties

You confirm that you own or control every piece of material you upload, that it does not infringe anyone else's rights, and that you have the consent of any person shown in it. You indemnify Faazio against a claim that the material you uploaded infringes a third party's rights.

## 5. Our marks

Faazio's name, logos, app icons and interface designs remain Faazio's property. You may not use them outside the tools we provide, or in a way that suggests you are Faazio or an endorsed agent of Faazio rather than an independent partner.$md$,
    1
  ),
  (
    'CUSTOMER_TERMS',
    'CUSTOMER',
    'Terms & Conditions',
    'The terms that govern your use of Faazio — orders and payments, deliveries, prescription medicines, returns and refunds, acceptable use, and how disputes are handled.',
    $md$# Terms & Conditions

## 1. Acceptance of these terms

These Terms & Conditions ("Terms") are a legal agreement between you and Faazio ("Faazio", "we", "us", or "our"), which operates the Faazio apps (Mart, Food, Pharma, and community features) and the website at https://faazio.com.

By creating an account, placing an order, or otherwise using the Service, you agree to these Terms and to our Privacy Policy. If you do not agree, please do not use the Service.

## 2. Who can use Faazio

You must be at least 18 years old, or old enough to place the order you are placing under the law that applies to you, and you must give accurate contact and delivery details. You are responsible for activity on your account.

## 3. What Faazio does

Faazio is a marketplace. The shops, restaurants and pharmacies on Faazio are independent businesses, and the delivery partners are independent riders. We connect you to them, run the ordering and payment flow and apply our service standards, but the goods are supplied by the seller.

## 4. Orders and payments

An order is accepted by the seller, not by Faazio, and a confirmation appears in the app once it is accepted. Prices are shown in Indian rupees and include the taxes the seller is required to charge. Payment is collected by Faazio on behalf of the seller and settled to the seller after delivery.

## 5. Deliveries and fulfilment

Delivery estimates are estimates, not guarantees, and depend on the shop, the distance and conditions. A seller or a rider may be replaced if the original cannot complete the order. We may cancel an order and refund it in full if no seller or rider can fulfil it.

## 6. Prescription medicines (Pharma)

A prescription medicine is sold only against a valid prescription, which a licensed pharmacy must verify. You upload a clear prescription, and the pharmacy decides whether to accept it. We do not provide medical advice; the disclaimer on our website forms part of these Terms.

## 7. Returns, refunds, and cancellations

Refunds are governed by our Refund Policy, which explains what may be returned or refunded in Mart, Food and Pharma, how to raise a request, and how long it takes. A cancellation after a shop has started preparing the order may attract a partial charge.

## 8. Your conduct

You will not place an order in bad faith, misuse a refund, upload unlawful or misleading content, abuse a seller, a rider or our staff, or attempt to break the security of the Service.

## 9. Intellectual property

Faazio's name, logos, app icons and interface designs belong to Faazio. The content of a shop or a product belongs to that seller and is used under the licence that seller granted us.

## 10. Disclaimers and limitation of liability

The Service is provided on an "as available" basis. To the extent permitted by law, Faazio's liability in connection with an order is limited to the amount you paid for it, and we are not liable for an indirect loss.

## 11. Suspension and termination

We may suspend or close an account that breaches these Terms or the law. You may delete your account at any time from the app; the Privacy Policy explains what happens to your data.

## 12. Delivery partner terms

A delivery partner is independent and is bound by the separate terms they accept before they start delivering. A rider may not open the sealed pack they carry.

## 13. Governing law and disputes

These Terms are governed by the laws of India. Before going to court, please raise the dispute with our support team so we can try to resolve it.

## 14. Changes to these terms

We may update these Terms and will publish a new version here. Continued use of the Service after a new version is published means you accept it.

## 15. Contact us

Questions about these Terms can be sent to our support address shown on the website.$md$,
    1
  ),
  (
    'PRIVACY_POLICY',
    'ALL',
    'Privacy Policy',
    'What information Faazio collects, how we use and share it, how long we keep it, and how to delete your account or exercise your rights.',
    $md$# Privacy Policy

## 1. Who we are and what this policy covers

This policy explains how Faazio ("Faazio", "we", "us", or "our") collects, uses and shares your information when you use the Faazio apps (Mart, Food, Pharma, and community features) and the website at https://faazio.com. It applies to customers, sellers and delivery partners.

## 2. Information we collect

We collect the information you give us (name, phone number, email address, delivery addresses, the details and documents of a seller or delivery partner application, prescriptions you upload), the information a transaction produces (orders, payments, refunds, reviews), the location of your device while you use the Service (including the pin of a shop address a seller saves), and technical information such as the device model, app version and crash reports.

## 3. How we use your information

We use it to create your account and sign you in, to show the shops and products near you, to place and fulfil an order, to collect payment and settle a seller, to verify a seller or a delivery partner, to prevent fraud, and to improve the Service.

## 4. How we share your information

We share with the shop or restaurant that fulfils your order the details it needs to prepare and deliver it (the order, delivery address and a masked phone number). We share with a delivery partner the pickup and drop details for their trip. We share with the service providers that run the payment, mapping, storage, notification and crash-reporting parts of the Service, and with a regulator or a court where the law requires it. We do not sell your personal information.

## 5. How long we keep your information

We keep your account information while your account is active, the records of an order for as long as accounting and tax law requires, and a seller's KYC documents for as long as the account exists and the law requires after it ends.

## 6. Delete your account

You can delete your account from the app. When you do, we remove or de-identify the personal information we are not required to keep, and we tell you what remains and why (an outstanding order, an unpaid balance, or a record a tax law requires us to keep).

## 7. Your rights and choices

You may ask for a copy of your information, correct it, ask us to delete it, withdraw consent for a notification or for a location permission (in your device settings), or complain to a data protection authority. The app also lets you request a copy or the deletion of your data from your account screen.

## 8. Children's privacy

The Service is not for children. We do not knowingly collect information from a child; if you believe a child has used the Service, contact us and we will act.

## 9. How we protect your information

We use encryption in transit, restrict access to personal information to the people and systems that need it, keep payment credentials with the payment processor (we never store a card number), and store KYC documents in a private bucket accessible only through short-lived signed links.

## 10. Changes to this policy

We may update this policy and will publish a new version here. The version date is shown at the top of the page.

## 11. Contact us

Questions, requests or complaints about your information can be sent to our privacy address shown on the website.$md$,
    1
  )
on conflict (slug) do nothing;
