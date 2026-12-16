import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Team & Access",
  "Create and manage every admin tier with scoped, expiring permissions.",
);

export default function Page() {
  return <PageClient />;
}
