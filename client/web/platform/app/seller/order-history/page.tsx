import { redirect } from "next/navigation";

// Order history was a filtered subset of the Orders screen. Orders keeps every order in scope, so
// the duplicate page forwards back to it.
export default function Page() {
  redirect("/seller/orders");
}
