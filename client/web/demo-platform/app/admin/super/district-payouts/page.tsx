import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "District payouts",
  "Bank and UPI payout accounts submitted by districts, with verify and reject actions.",
);

export default function Page() {
  return <PageClient />;
}
