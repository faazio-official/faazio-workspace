"use client";
/**
 * The seller console's five-language chrome: English (the source), Tamil, Kannada, Hindi and Malayalam.
 *
 * Zero-dependency on purpose — a React context plus one hook, so a seller page imports one thing and a
 * server component never pulls a client library into the bundle. English stays the source language: every
 * dictionary key is the English string exactly as authored, so a missing entry falls back to English
 * instead of leaving a blank label, and keys are never invented for copy a page does not render.
 *
 * Server copy (shop, product, dish and category names) is NOT here: those arrive translated from the
 * gateway (`translations` on each row) and are read per language by the page that shows them. This
 * module only covers chrome the console itself authors — nav, buttons, empty/error states, field labels.
 *
 * The choice persists in `localStorage` under `faazio:sellerLanguage` and is scoped to the seller
 * portal, so a seller who also shops never shares a language with the customer app.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export const SELLER_LANGUAGES = [
  { id: "en", native: "English", english: "English" },
  { id: "ta", native: "தமிழ்", english: "Tamil" },
  { id: "kn", native: "ಕನ್ನಡ", english: "Kannada" },
  { id: "hi", native: "हिन्दी", english: "Hindi" },
  { id: "ml", native: "മലയാളം", english: "Malayalam" },
] as const;

export type SellerLanguage = (typeof SELLER_LANGUAGES)[number]["id"];

/** The four translated languages, in the order the dictionary tuples below hold them. */
export const TRANSLATED_SELLER_LANGUAGES = ["ta", "kn", "hi", "ml"] as const;

export const SELLER_LANGUAGE_STORAGE_KEY = "faazio:sellerLanguage";

/** True when `id` is one of the five shipped languages (anything else reads as English). */
export function isSellerLanguage(id: string | undefined | null): id is SellerLanguage {
  return SELLER_LANGUAGES.some((language) => language.id === id);
}

/** Normalise a stored or server-supplied value to a shipped language, defaulting to English. */
export function normalizeSellerLanguage(id: string | undefined | null): SellerLanguage {
  const value = (id ?? "").trim().toLowerCase();
  return isSellerLanguage(value) ? value : "en";
}

/** Display label for a language, e.g. "தமிழ் (Tamil)" or "English". */
export function sellerLanguageLabel(id: string): string {
  const match = SELLER_LANGUAGES.find((language) => language.id === id);
  if (!match) return "English";
  return match.id === "en" ? match.native : `${match.native} (${match.english})`;
}

/**
 * One entry per English string: [Tamil, Kannada, Hindi, Malayalam]. A tuple rather than four maps so
 * the five languages of one label can never drift apart, and one lookup covers every language.
 */
const DICTIONARY: Record<string, readonly [string, string, string, string]> = {
  // Navigation and shell chrome
  Orders: ["ஆர்டர்கள்", "ಆರ್ಡರ್‌ಗಳು", "ऑर्डर", "ഓർഡറുകൾ"],
  Shop: ["கடை", "ಅಂಗಡಿ", "दुकान", "കട"],
  Money: ["பணம்", "ಹಣ", "पैसा", "പണം"],
  Notifications: ["அறிவிப்புகள்", "ಅಧಿಸೂಚನೆಗಳು", "सूचनाएँ", "അറിയിപ്പുകൾ"],
  Dashboard: ["டாஷ்போர்டு", "ಡ್ಯಾಶ್‌ಬೋರ್ಡ್", "डैशबोर्ड", "ഡാഷ്ബോർഡ്"],
  Account: ["கணக்கு", "ಖಾತೆ", "खाता", "അക്കൗണ്ട്"],
  More: ["மேலும்", "ಇನ್ನಷ್ಟು", "अधिक", "കൂടുതൽ"],
  Language: ["மொழி", "ಭಾಷೆ", "भाषा", "ഭാഷ"],
  "App language": ["செயலி மொழி", "ಆಪ್ ಭಾಷೆ", "ऐप भाषा", "ആപ്പ് ഭാഷ"],
  "Choose your language": [
    "உங்கள் மொழியைத் தேர்ந்தெடுங்கள்",
    "ನಿಮ್ಮ ಭಾಷೆಯನ್ನು ಆಯ್ಕೆಮಾಡಿ",
    "अपनी भाषा चुनें",
    "നിങ്ങളുടെ ഭാഷ തിരഞ്ഞെടുക്കുക",
  ],
  "Signed in as": ["உள்நுழைந்தவர்", "ಸೈನ್ ಇನ್ ಆಗಿರುವವರು", "साइन इन:", "സൈൻ ഇൻ ചെയ്തത്"],
  "Sign out": ["வெளியேறு", "ಸೈನ್ ಔಟ್", "साइन आउट", "സൈൻ ഔട്ട്"],
  "Open in Settings": ["அமைப்புகளில் திற", "ಸೆಟ್ಟಿಂಗ್‌ಗಳಲ್ಲಿ ತೆರೆಯಿರಿ", "सेटिंग्स में खोलें", "സെറ്റിംഗ്സിൽ തുറക്കുക"],
  Settings: ["அமைப்புகள்", "ಸೆಟ್ಟಿಂಗ್‌ಗಳು", "सेटिंग्स", "സെറ്റിംഗ്സ്"],
  // Page titles and section headings — rendered by SellerPageFrame / PageHeader / SectionTitle.
  Products: ["தயாரிப்புகள்", "ಉತ್ಪನ್ನಗಳು", "उत्पाद", "ഉൽപ്പന്നങ്ങൾ"],
  Inventory: ["இருப்பு", "ದಾಸ್ತಾನು", "इन्वेंटरी", "ഇൻവെന്ററി"],
  Menus: ["மெனுக்கள்", "ಮೆನುಗಳು", "मेन्यू", "മെനുക്കൾ"],
  Offers: ["சலுகைகள்", "ಕೊಡುಗೆಗಳು", "ऑफ़र", "ഓഫറുകൾ"],
  Pricing: ["விலை நிர்ணயம்", "ಬೆಲೆ ನಿಗದಿ", "मूल्य निर्धारण", "വില നിർണ്ണയം"],
  Stores: ["கடைகள்", "ಅಂಗಡಿಗಳು", "दुकानें", "കടകൾ"],
  Returns: ["திருப்பம்", "ಮರಳಿಸುವಿಕೆ", "वापसी", "തിരികെ നൽകൽ"],
  Prescriptions: ["மருந்துச் சீட்டுகள்", "ಔಷಧ ಚೀಟಿಗಳು", "नुस्खे", "കുറിപ്പടികൾ"],
  Promotions: ["விளம்பரங்கள்", "ಪ್ರಚಾರಗಳು", "प्रचार", "പ്രമോഷനുകൾ"],
  Advertisements: ["விளம்பரங்கள்", "ಜಾಹೀರಾತುಗಳು", "विज्ञापन", "പരസ്യങ്ങൾ"],
  Onboarding: ["தொடக்கம்", "ಆನ್‌ಬೋರ್ಡಿಂಗ್", "ऑनबोर्डिंग", "ഓൺബോർഡിംഗ്"],
  "New product": ["புதிய தயாரிப்பு", "ಹೊಸ ಉತ್ಪನ್ನ", "नया उत्पाद", "പുതിയ ഉൽപ്പന്നം"],
  "Edit product": ["தயாரிப்பைத் திருத்து", "ಉತ್ಪನ್ನ ಸಂಪಾದಿಸಿ", "उत्पाद संपादित करें", "ഉൽപ്പന്നം തിരുത്തുക"],
  "Order details": ["ஆர்டர் விவரங்கள்", "ಆರ್ಡರ್ ವಿವರಗಳು", "ऑर्डर विवरण", "ഓർഡർ വിശദാംശങ്ങൾ"],
  "Shop status": ["கடை நிலை", "ಅಂಗಡಿ ಸ್ಥಿತಿ", "दुकान की स्थिति", "കടയുടെ നില"],
  Trash: ["குப்பை", "ಕಸ", "कचरा", "ട്രാഷ്"],
  "Fee history": ["கட்டண வரலாறு", "ಶುಲ್ಕ ಇತಿಹಾಸ", "शुल्क इतिहास", "ഫീ ചരിത്രം"],
  "Fee changes": ["கட்டண மாற்றங்கள்", "ಶುಲ್ಕ ಬದಲಾವಣೆ", "शुल्क परिवर्तन", "ഫീ മാറ്റങ്ങൾ"],

  // Verbs and controls
  Save: ["சேமி", "ಉಳಿಸಿ", "सहेजें", "സേവ് ചെയ്യുക"],
  Cancel: ["ரத்துசெய்", "ರದ್ದುಮಾಡಿ", "रद्द करें", "റദ്ദാക്കുക"],
  Continue: ["தொடரவும்", "ಮುಂದುವರಿಸಿ", "जारी रखें", "തുടരുക"],
  Back: ["பின்செல்", "ಹಿಂದೆ", "पीछे", "പിന്നോട്ട്"],
  Next: ["அடுத்து", "ಮುಂದೆ", "अगला", "അടുത്തത്"],
  Close: ["மூடு", "ಮುಚ್ಚಿ", "बंद करें", "അടയ്ക്കുക"],
  Search: ["தேடு", "ಹುಡುಕಿ", "खोजें", "തിരയുക"],
  Filter: ["வடிகட்டி", "ಫಿಲ್ಟರ್", "फ़िल्टर", "ഫിൽട്ടർ"],
  Filters: ["வடிகட்டிகள்", "ಫಿಲ್ಟರ್‌ಗಳು", "फ़िल्टर", "ഫിൽട്ടറുകൾ"],
  Reset: ["மீட்டமை", "ಮರುಹೊಂದಿಸಿ", "रीसेट करें", "പുനഃസജ്ജമാക്കുക"],
  Edit: ["திருத்து", "ಸಂಪಾದಿಸಿ", "संपादित करें", "തിരുത്തുക"],
  Delete: ["நீக்கு", "ಅಳಿಸಿ", "हटाएँ", "നീക്കം ചെയ്യുക"],
  Add: ["சேர்", "ಸೇರಿಸಿ", "जोड़ें", "ചേർക്കുക"],
  View: ["பார்", "ನೋಡಿ", "देखें", "കാണുക"],
  "View all": ["அனைத்தையும் பார்", "ಎಲ್ಲವನ್ನೂ ನೋಡಿ", "सभी देखें", "എല്ലാം കാണുക"],
  "See all": ["அனைத்தையும் பார்", "ಎಲ್ಲವನ್ನೂ ನೋಡಿ", "सभी देखें", "എല്ലാം കാണുക"],
  "Loading…": ["ஏற்றப்படுகிறது…", "ಲೋಡ್ ಆಗುತ್ತಿದೆ…", "लोड हो रहा है…", "ലോഡ് ചെയ്യുന്നു…"],
  Retry: ["மீண்டும் முயற்சி", "ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ", "फिर कोशिश करें", "വീണ്ടും ശ്രമിക്കുക"],
  "Try again": ["மீண்டும் முயற்சிக்கவும்", "ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ", "फिर कोशिश करें", "വീണ്ടും ശ്രമിക്കുക"],
  "No results": ["முடிவுகள் இல்லை", "ಫಲಿತಾಂಶಗಳಿಲ್ಲ", "कोई परिणाम नहीं", "ഫലങ്ങൾ ഇല്ല"],
  "Not found": ["கிடைக்கவில்லை", "ಸಿಗಲಿಲ್ಲ", "नहीं मिला", "കണ്ടെത്തിയില്ല"],
  "Could not load this": ["இதை ஏற்ற முடியவில்லை", "ಇದನ್ನು ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಿಲ್ಲ", "यह लोड नहीं हो सका", "ഇത് ലോഡ് ചെയ്യാനായില്ല"],

  // Money tab
  Earnings: ["வருவாய்", "ಗಳಿಕೆ", "कमाई", "വരുമാനം"],
  Payouts: ["பணப்பங்குகள்", "ಪಾವತಿಗಳು", "भुगतान", "പേഔട്ടുകൾ"],
  Payments: ["கட்டணங்கள்", "ಪಾವತಿಗಳು", "भुगतान", "പേയ്‌മെന്റുകൾ"],
  Ledger: ["லெட்ஜர்", "ಲೆಡ್ಜರ್", "लेजर", "ലെഡ്ജർ"],
  Settlement: ["தீர்வு", "ಸೆಟಲ್ಮೆಂಟ್", "सेटलमेंट", "സെറ്റിൽമെന്റ്"],
  "Tax documents": ["வரி ஆவணங்கள்", "ತೆರಿಗೆ ದಾಖಲೆಗಳು", "कर दस्तावेज़", "നികുതി രേഖകൾ"],
  "Ad spend": ["விளம்பர செலவு", "ಜಾಹೀರಾತು ವೆಚ್ಚ", "विज्ञापन खर्च", "പരസ്യ ചെലവ്"],
  Analytics: ["பகுப்பாய்வு", "ವಿಶ್ಲೇಷಣೆ", "विश्लेषण", "വിശകലനം"],
  Reviews: ["மதிப்புரைகள்", "ವಿಮರ್ಶೆಗಳು", "समीक्षाएँ", "അവലോകനങ്ങൾ"],
  Support: ["ஆதரவு", "ಬೆಂಬಲ", "सहायता", "പിന്തുണ"],
  "Sales, categories and top products": [
    "விற்பனை, வகைகள் மற்றும் சிறந்த பொருட்கள்",
    "ಮಾರಾಟ, ವರ್ಗಗಳು ಮತ್ತು ಪ್ರಮುಖ ಉತ್ಪನ್ನಗಳು",
    "बिक्री, श्रेणियाँ और शीर्ष उत्पाद",
    "വിൽപ്പന, വിഭാഗങ്ങൾ, മികച്ച ഉൽപ്പന്നങ്ങൾ",
  ],
  "Ratings, complaints and replies": [
    "மதிப்பீடுகள், புகார்கள் மற்றும் பதில்கள்",
    "ರೇಟಿಂಗ್‌ಗಳು, ದೂರುಗಳು ಮತ್ತು ಪ್ರತ್ಯುತ್ತರಗಳು",
    "रेटिंग, शिकायतें और जवाब",
    "റേറ്റിംഗുകൾ, പരാതികൾ, മറുപടികൾ",
  ],
  "Everything the platform told you": [
    "தளம் உங்களுக்குச் சொன்ன அனைத்தும்",
    "ವೇದಿಕೆ ನಿಮಗೆ ತಿಳಿಸಿದ ಎಲ್ಲವೂ",
    "प्लेटफ़ॉर्म ने आपको जो बताया, सब कुछ",
    "പ്ലാറ്റ്ഫോം നിങ്ങളോട് പറഞ്ഞതെല്ലാം",
  ],
  "Profile, bank, team and security": [
    "சுயவிவரம், வங்கி, குழு மற்றும் பாதுகாப்பு",
    "ಪ್ರೊಫೈಲ್, ಬ್ಯಾಂಕ್, ತಂಡ ಮತ್ತು ಭದ್ರತೆ",
    "प्रोफ़ाइल, बैंक, टीम और सुरक्षा",
    "പ്രൊഫൈൽ, ബാങ്ക്, ടീം, സുരക്ഷ",
  ],
  "Raise a ticket with partner support": [
    "கூட்டாளர் ஆதரவில் புகார் பதிவு செய்யுங்கள்",
    "ಪಾಲುದಾರ ಬೆಂಬಲದೊಂದಿಗೆ ಟಿಕೆಟ್ ಎತ್ತಿ",
    "पार्टनर सहायता के साथ टिकट उठाएँ",
    "പങ്കാളി പിന്തുണയിൽ ടിക്കറ്റ് ഉയർത്തുക",
  ],

  // Shop status lines the shell and the status page share
  "Accepting orders": ["ஆர்டர்களை ஏற்கிறது", "ಆರ್ಡರ್ ಸ್ವೀಕರಿಸುತ್ತಿದೆ", "ऑर्डर स्वीकार कर रहे हैं", "ഓർഡറുകൾ സ്വീകരിക്കുന്നു"],
  "Paused by you": ["நீங்கள் இடைநிறுத்தியுள்ளீர்கள்", "ನೀವು ವಿರಾಮಗೊಳಿಸಿದ್ದೀರಿ", "आपने रोका है", "നിങ്ങൾ താൽക്കാലികമായി നിർത്തി"],
  "Not live yet": ["இன்னும் செயலில் இல்லை", "ಇನ್ನೂ ಲೈವ್ ಆಗಿಲ್ಲ", "अभी लाइव नहीं", "ഇതുവരെ ലൈവ് അല്ല"],
};

/**
 * Translate one chrome string into `language`. English — and any string the dictionary does not carry —
 * is returned unchanged, which is the documented fallback, never a blank label.
 */
export function translateSeller(text: string, language: SellerLanguage): string {
  if (language === "en") return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  const entry = DICTIONARY[trimmed];
  if (!entry) return text;
  const index = TRANSLATED_SELLER_LANGUAGES.indexOf(
    language as (typeof TRANSLATED_SELLER_LANGUAGES)[number],
  );
  const translated = entry[index] ?? text;
  const leading = text.slice(0, text.indexOf(trimmed));
  const trailing = text.slice(text.indexOf(trimmed) + trimmed.length);
  return leading + translated + trailing;
}

interface LocaleValue {
  language: SellerLanguage;
  setLanguage: (id: string) => void;
}

const PLACEHOLDER: LocaleValue = { language: "en", setLanguage: () => {} };

const SellerLocaleContext = createContext<LocaleValue>(PLACEHOLDER);

/**
 * Holds the console's language. The seller layout mounts it once, so every page below reads the same
 * value without a per-page hook, and a switch re-renders the shell (nav labels included) immediately.
 */
export function SellerLocaleProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<SellerLanguage>("en");

  // Device-local, read after mount so the server-rendered frame and the client agree (no hydration
  // mismatch): the first paint is English and a stored choice lands on the next frame.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(SELLER_LANGUAGE_STORAGE_KEY);
      if (stored) setLanguageState(normalizeSellerLanguage(stored));
    } catch {
      // Storage disabled (private mode): the console stays in English.
    }
  }, []);

  const setLanguage = useCallback((id: string) => {
    const next = normalizeSellerLanguage(id);
    setLanguageState(next);
    try {
      window.localStorage.setItem(SELLER_LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Storage disabled: the choice still applies to this session.
    }
  }, []);

  const value = useMemo(() => ({ language, setLanguage }), [language, setLanguage]);
  return <SellerLocaleContext.Provider value={value}>{children}</SellerLocaleContext.Provider>;
}

/** The console's language and its setter (used by the picker on `/seller/money`). */
export function useSellerLocale(): LocaleValue {
  return useContext(SellerLocaleContext);
}

/**
 * The console's translate function, bound to the selected language: `const t = useSellerT(); t("Save")`.
 * Inline copy can also render `<SellerText>Save</SellerText>`, which needs no hook.
 */
export function useSellerT(): (text: string) => string {
  const { language } = useContext(SellerLocaleContext);
  return useCallback((text: string) => translateSeller(text, language), [language]);
}

/**
 * Renders one chrome string in the selected language. A page that is already a client component uses
 * this instead of a bare literal, so a new label is one wrap away instead of a hook call.
 */
export function SellerText({ children }: { children: string }) {
  const t = useSellerT();
  return <>{t(children)}</>;
}
