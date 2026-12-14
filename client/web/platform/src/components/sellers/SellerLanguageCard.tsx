"use client";
/**
 * The seller console's language card. It sits on `/seller/money` (not in the top header and not in
 * `StoreSwitcher`), so a seller changes the whole portal's language in one tap from the tab they visit
 * for money, and a mobile header stays a header instead of a settings menu.
 *
 * Choosing a row writes `useSellerLocale().setLanguage` (localStorage `faazio:sellerLanguage`), which
 * re-renders the shell and every page below it — no reload, and writes the same choice onto the
 * seller's portal account (`PUT /auth/portal/preferences`, migration 0214) so it follows them to
 * another device. Currency, order numbers, timestamps, GST/FSSAI codes and SKUs are never translated:
 * they are data, and the rows that show them keep their own number/locale formatting.
 */
import { useEffect } from "react";
import { Card, SectionTitle } from "@/components/sellers/kit";
import { isSellerLanguage, SELLER_LANGUAGES, useSellerLocale, useSellerT } from "@/lib/i18n/seller";
import { fetchPortalLanguage, savePortalLanguage } from "@/lib/portal/auth";

export function SellerLanguageCard() {
  const { language, setLanguage } = useSellerLocale();
  const t = useSellerT();

  // The device copy paints first; the account's own choice is the truth across devices, so it is read
  // once and applied. A failed read leaves the device's language alone instead of resetting it.
  useEffect(() => {
    let live = true;
    void fetchPortalLanguage().then((saved) => {
      if (live && saved && isSellerLanguage(saved)) setLanguage(saved);
    });
    return () => {
      live = false;
    };
  }, [setLanguage]);

  const choose = (id: string) => {
    setLanguage(id);
    // Best-effort: the device keeps the choice even when the profile write fails.
    void savePortalLanguage(id).catch(() => undefined);
  };

  return (
    <>
      <SectionTitle>{t("App language")}</SectionTitle>
      <Card className="p-0">
        {SELLER_LANGUAGES.map((option) => {
          const selected = option.id === language;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => choose(option.id)}
              aria-pressed={selected}
              className="flex w-full items-center justify-between gap-3 border-b border-border px-4 py-3 text-left last:border-0"
            >
              <span className="min-w-0 truncate text-sm font-medium">
                {option.id === "en" ? option.native : `${option.native} (${option.english})`}
              </span>
              {selected ? (
                <span aria-hidden className="shrink-0 text-sm font-bold">
                  ✓
                </span>
              ) : null}
            </button>
          );
        })}
      </Card>
    </>
  );
}

export default SellerLanguageCard;
