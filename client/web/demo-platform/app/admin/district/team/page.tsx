import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "District team",
  "Create and manage district sub-admins with scoped, expiring permissions.",
);

export default function Page() {
  return <PageClient />;
}
