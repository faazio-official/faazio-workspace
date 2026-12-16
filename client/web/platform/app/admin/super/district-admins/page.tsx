import { redirect } from "next/navigation";

// The district-admin roster moved into the unified Team & Access console. Keep old bookmarks
// working by redirecting straight to the District tier filter.
export default function Page() {
  redirect("/admin/super/hierarchy?tier=DISTRICT_ADMIN");
}
