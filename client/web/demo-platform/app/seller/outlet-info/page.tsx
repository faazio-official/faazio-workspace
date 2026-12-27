import { redirect } from "next/navigation";

// Outlet info was a read-only echo of the shop profile. Stores owns those facts and lets the seller
// edit them, so the old route forwards there.
export default function Page() {
  redirect("/seller/stores");
}
