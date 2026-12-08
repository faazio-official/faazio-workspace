import { redirect } from "next/navigation";

// Promotions and Offers are one surface (festival opt-ins per product). Keep the old route
// working by forwarding to the single owner instead of rendering a duplicate page.
export default function Page() {
  redirect("/seller/offers");
}
