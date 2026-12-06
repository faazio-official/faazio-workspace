import { createFileRoute } from "@tanstack/react-router";
import {
  HiArrowRight as ArrowRight,
  HiOutlineBanknotes,
  HiOutlineCheckCircle,
  HiOutlineClipboardDocumentCheck,
  HiOutlineIdentification,
  HiOutlineInformationCircle,
  HiOutlineMapPin,
  HiOutlineSparkles,
  HiOutlineUserGroup,
} from "react-icons/hi2";
import { SellerRegistration } from "@/components/sell-with-us/seller-registration";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { seoHead } from "@/lib/seo";

const title = "Sell with us — list your shop on Faazio in Karaikal";
const description =
  "Own a grocery store, restaurant or medical shop in Karaikal? Apply online in two steps — verify your mobile number, then your account and shop details. A district admin reviews it and the partner team calls you.";
const keywords =
  "sell with Faazio, become a Faazio partner, list my shop Faazio, Faazio seller Karaikal, grocery partner Karaikal, restaurant partner Karaikal, pharmacy partner Karaikal";

export const Route = createFileRoute("/sell-with-us")({
  component: SellWithUs,
  head: () => seoHead({ path: "/sell-with-us", title, description, keywords }),
});

const benefits = [
  {
    icon: HiOutlineMapPin,
    title: "Be found nearby",
    copy: "Shoppers across Karaikal find your shop in the Faazio app — no advertising budget needed.",
  },
  {
    icon: HiOutlineUserGroup,
    title: "Bring in repeat buyers",
    copy: "Turn a walk-in customer into a regular who orders from you every week.",
  },
  {
    icon: HiOutlineSparkles,
    title: "Apply right here",
    copy: "Two steps on this page, no app install needed. Keep your rates, catalogue and terms; the app handles the rest.",
  },
];

const steps = [
  {
    title: "Verify your mobile number",
    copy: "A one-time code proves the number is yours. Nothing is sent until it is verified.",
  },
  {
    title: "Fill in step 1 and step 2",
    copy: "Your account (PAN, bank details, passbook) and your shop (category, licence, photos and a pin on the shop).",
  },
  {
    title: "The partner team reviews it",
    copy: "A district admin checks the documents and calls the owner number. Approved shops go live in the Faazio app.",
  },
];

const needs = [
  { icon: HiOutlineIdentification, lead: "PAN card", copy: "of the owner or the business" },
  {
    icon: HiOutlineClipboardDocumentCheck,
    lead: "A shop address and a phone",
    copy: "the number that receives the OTP",
  },
  { icon: HiOutlineBanknotes, lead: "Bank passbook", copy: "for payouts" },
  {
    icon: HiOutlineCheckCircle,
    lead: "GSTIN, if you have one",
    copy: "optional, but it speeds up verification",
  },
];

const faqs = [
  {
    q: "Is this the whole application?",
    a: "Yes. This page takes the same two-step application as the Faazio app — account details, then shop details — and files it for review. There is no separate form to finish later.",
  },
  {
    q: "What happens after I submit?",
    a: "The application goes to a district admin with the other new applications. They check your documents, then the partner team calls the owner number to talk through rates and the platform fee.",
  },
  {
    q: "Do I need the app first?",
    a: "No. Everything can be done here. Once your shop is approved, you install the Faazio Seller Partner app to manage orders, catalogue and payouts.",
  },
  {
    q: "What if I don't have a shop location yet?",
    a: "A registered shop address is required to list, and the form will not submit without a pin inside a Faazio district. If you're still setting up, call or email us and we'll explain what you'll need.",
  },
  {
    q: "Is there a fee to list?",
    a: "Listing is free. Faazio earns a commission on delivered orders, at the platform fee shown in step 2 and confirmed with the partner team.",
  },
];

function SellWithUs() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <section className="page-hero" aria-labelledby="sell-title">
          <div className="page-width">
            <p className="eyebrow">Sell with us</p>
            <h1 id="sell-title">Your shop, reachable by the whole neighbourhood.</h1>
            <p className="page-lead">
              Apply in two steps — verify your mobile number, then your account and your shop.
              Groceries, food or pharmacy; the partner team reviews it and calls you.
            </p>
          </div>
        </section>

        <section className="section" aria-label="Why sell on Faazio">
          <div className="page-width">
            <div className="benefits-grid">
              {benefits.map(({ icon: Icon, title: benefitTitle, copy }) => (
                <div key={benefitTitle} className="benefit">
                  <span className="benefit-icon">
                    <Icon aria-hidden="true" />
                  </span>
                  <h3>{benefitTitle}</h3>
                  <p>{copy}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="apply-title">
          <div className="page-width">
            <div className="sell-intro">
              <h2 id="apply-title">Apply to sell on Faazio</h2>
              <p>
                Two steps and a pin on your shop. The pin sets the address, the district your
                application is filed under and the delivery radius — it takes a few minutes.
              </p>
            </div>

            <aside className="sell-note" aria-labelledby="sell-note-title">
              <HiOutlineInformationCircle aria-hidden="true" className="sell-note-icon" />
              <div>
                <h2 id="sell-note-title">Have these ready</h2>
                <p>
                  The owner&apos;s PAN, the shop&apos;s address and a pin on it, your bank details
                  and a passbook photo, a licence for food or pharmacy shops, and one shop photo.
                  Already applied in the app?{" "}
                  <a href="/help-centre" className="sell-inline-link">
                    See the seller help centre <ArrowRight aria-hidden="true" />
                  </a>
                </p>
              </div>
            </aside>

            <div className="sell-expect">
              <div className="sell-panel">
                <h2>What happens next</h2>
                <ol className="sell-steps">
                  {steps.map((step) => (
                    <li key={step.title}>
                      <strong>{step.title}.</strong> {step.copy}
                    </li>
                  ))}
                </ol>
              </div>
              <div className="sell-panel">
                <h2>What you&apos;ll need</h2>
                <ul className="sell-needs">
                  {needs.map(({ icon: Icon, lead, copy }) => (
                    <li key={lead}>
                      <Icon aria-hidden="true" />
                      <span>
                        <strong>{lead}</strong> — {copy}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <SellerRegistration />
          </div>
        </section>

        <section className="section" aria-labelledby="sell-faq-title">
          <div className="page-width sell-faq">
            <h2 id="sell-faq-title">Before you ask</h2>
            <div className="sell-faq-list">
              {faqs.map((item) => (
                <div key={item.q} className="sell-faq-q">
                  <h3>{item.q}</h3>
                  <p>{item.a}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
