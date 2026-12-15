import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Legal & policies",
  "Review and update the seller and customer legal agreements every Faazio user signs — versioned in the database and served everywhere.",
);

export default function Page() {
  return <PageClient />;
}
