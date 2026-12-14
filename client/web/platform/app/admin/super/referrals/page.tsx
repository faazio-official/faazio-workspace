import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Referrals",
  "Referral conversions: who shared a code, who signed up, and the 50-coin payouts that landed.",
);

export default function Page() {
  return <PageClient />;
}
