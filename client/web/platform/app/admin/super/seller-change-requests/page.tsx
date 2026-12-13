import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Seller change requests",
  "Review seller-filed bank-account, cash-on-delivery and shop-detail changes before they apply.",
);

export default function Page() {
  return <PageClient />;
}
