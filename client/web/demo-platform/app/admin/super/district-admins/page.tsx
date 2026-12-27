import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "District Admins",
  "One admin per district, with the apps they can run.",
);

// This board is the Team & Access console opened on the District Admin tier chip, so both routes
// read the same rows from the same endpoint. Old deep links (?email=&role=...&district=, and the
// older ?tier=) still land on the matching row.
export default function Page() {
  return <PageClient />;
}
