import { createFileRoute } from "@tanstack/react-router";
import { SellerRegistration } from "@/components/sell-with-us/seller-registration";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { seoHead } from "@/lib/seo";

const title = "Sell on Faazio";
const description =
  "Apply to sell on Faazio. Add your business, shop, KYC and payout details for review.";
const keywords =
  "sell on Faazio, become a Faazio partner, Faazio seller application, grocery partner Karaikal, restaurant partner Karaikal, pharmacy partner Karaikal";

export const Route = createFileRoute("/sell-with-us")({
  component: SellWithUs,
  head: () => seoHead({ path: "/sell-with-us", title, description, keywords }),
});

function SellWithUs() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <section className="section sell-section" aria-labelledby="sell-title">
          <div className="page-width sell-application-width">
            <h1 id="sell-title" className="sell-title">
              Sell on Faazio
            </h1>
            <SellerRegistration />
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
