import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Order pricing",
  "Every number a customer sees on the bill — menu markup, delivery and pickup charges, the delivery card, rain surge and offers — in one editable place.",
);

export default function Page() {
  return <PageClient />;
}
