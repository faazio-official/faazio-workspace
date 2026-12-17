import { Suspense } from "react";
import { pageMetadata } from "@/lib/seo";
import PageClient from "./page.client";

export const metadata = pageMetadata(
  "Food dish queue",
  "Review every submitted Food dish: approve it, request changes or reject it with a note.",
);

export default function Page() {
  return (
    <Suspense fallback={null}>
      <PageClient />
    </Suspense>
  );
}
