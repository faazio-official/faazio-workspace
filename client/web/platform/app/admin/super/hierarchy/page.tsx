import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Hierarchy",
  "Create and manage delegated super and zonal admins with scoped, expiring permissions.",
);

export default function Page() {
  return <PageClient />;
}
