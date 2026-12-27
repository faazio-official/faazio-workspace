import { describe, expect, it } from "vitest";
import {
  LOCALIZED_LANGUAGES,
  localizedFieldError,
  localizedTranslations,
} from "@/lib/translationFields";

describe("five-language fields", () => {
  it("posts the name and description of each authored language", () => {
    expect(
      localizedTranslations(
        { ta: "பால் பொடி", kn: "ಹಾಲು ಪುಡಿ", hi: "दूध पाउडर", ml: "" },
        { ta: "சுவையான பால்", kn: "ರುಚಿಕರವಾದ ಹಾಲು", hi: "", ml: "രുചിയുള്ള പാൽ" },
      ),
    ).toEqual({
      ta: { name: "பால் பொடி", desc: "சுவையான பால்" },
      kn: { name: "ಹಾಲು ಪುಡಿ", desc: "ರುಚಿಕರವಾದ ಹಾಲು" },
      hi: { name: "दूध पाउडर" },
      ml: { desc: "രുചിയുള്ള പാൽ" },
    });
  });

  it("leaves a blank language out so nothing overwrites an authored spelling", () => {
    expect(localizedTranslations({ ta: "  " }, { ta: "" })).toEqual({});
    expect(localizedTranslations({}, { hi: "   " })).toEqual({});
  });

  it("checks each language in its own script, and allows blank", () => {
    expect(localizedFieldError("kn", "ಹಾಲು ಪುಡಿ", 4000)).toBeNull();
    expect(localizedFieldError("hi", "Milk", 4000)).toBe("Hindi text: use Hindi letters only.");
    for (const language of LOCALIZED_LANGUAGES) {
      expect(localizedFieldError(language, "", 4000)).toBeNull();
    }
  });
});
