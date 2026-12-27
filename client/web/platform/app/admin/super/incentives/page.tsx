import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Delivery incentives",
  "Create, edit, pause and archive rider incentive rules.",
);

export default function Page() {
  return <PageClient />;
}
