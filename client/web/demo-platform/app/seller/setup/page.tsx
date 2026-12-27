import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Set up your shop",
  "Complete every missing detail, upload the documents Faazio needs, verify your phone and sign the seller agreements.",
);

export default function Page() {
  return <PageClient />;
}
