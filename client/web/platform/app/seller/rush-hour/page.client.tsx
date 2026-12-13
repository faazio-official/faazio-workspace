"use client";
// /seller/rush-hour is retired: 0199 overloaded ONE column with two unrelated ideas, so this page
// offered a MART or Pharma shop a "rush window" that was really an hours override, and offered a Food
// kitchen a prep buffer it could not tell apart from staying open late. 0213 splits them, and both
// controls now live on /seller/restaurant-status — the Hours override for every sector and the Kitchen
// Rush sheet for Food shops only. The route stays as a redirect so an old bookmark, a push or a cached
// link never lands on a dead page.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { SellerPageFrame } from "@/components/sellers/frame";
import { Card } from "@/components/sellers/kit";

const DESTINATION = "/seller/restaurant-status";

export function RushHour() {
  const router = useRouter();

  useEffect(() => {
    router.replace(DESTINATION);
  }, [router]);

  return (
    <SellerPageFrame title="Shop status" back>
      <Card className="text-xs leading-relaxed text-muted-foreground">
        <p className="text-sm font-semibold text-foreground">Hours and Kitchen Rush moved</p>
        <p className="mt-1">
          Opening outside your hours and adding prep time during a rush are two different switches, so
          both live on your shop status page now.
        </p>
        {/* A real link, not only the redirect: it works before hydration and if the router is busy. */}
        <a
          href={DESTINATION}
          className="mt-2 inline-flex min-h-9 items-center rounded-md border border-border px-2.5 text-xs font-semibold text-info"
        >
          Go to shop status
        </a>
      </Card>
    </SellerPageFrame>
  );
}

export default RushHour;
