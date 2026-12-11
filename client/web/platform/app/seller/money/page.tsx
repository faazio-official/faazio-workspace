import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Money",
  "Earnings, payout cycles, tax documents and every account surface for your shop.",
);

export default function Page() {
  return <PageClient />;
}
