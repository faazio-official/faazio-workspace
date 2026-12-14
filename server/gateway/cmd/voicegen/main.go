// Command voicegen builds the phonetic food dictionary used by the voice-search
// pipeline. It streams the ai4bharat/Aksharantar transliteration corpora for
// Tamil, Malayalam, Telugu and Hindi, keeps only rows whose romanization maps to
// a known Indian food word, and emits a compact JSON keyed by the canonical
// English dish name.
//
//	voicegen -src /tmp/aksharantar -csv ../../../archive/indian_food.csv \
//	         -vocab ../internal/voice/catalog_vocab.txt \
//	         -out ../internal/voice/food_phonetics.json \
//	         -vocab-out ../internal/voice/food_vocab.txt
//
// -vocab adds the live catalog's own vocabulary (Mart/Food/Pharma product and
// menu names, dumped by `cmd/voicebackfill -vocab-out`) to the curated food
// list. Those words are not hand-checked, so they get a smaller alias budget per
// entry than the curated dishes, and -max-bytes aborts the run if the embedded
// artifact grows past its budget.
//
// -src may hold either the extracted `<lang>_train.json` files or the original
// `<lang>.zip` archives from
// https://huggingface.co/datasets/ai4bharat/Aksharantar/tree/main — the raw
// corpus is never imported into Postgres or Valkey, only the filtered artifact.
package main

import (
	"archive/zip"
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

type aksharantarRow struct {
	Native  string `json:"native word"`
	English string `json:"english word"`
	Source  string `json:"source"`
}

type langEntry struct {
	Roman []string `json:"roman"`
	TA    []string `json:"ta,omitempty"`
	KN    []string `json:"kn,omitempty"`
	ML    []string `json:"ml,omitempty"`
	TE    []string `json:"te,omitempty"`
	HI    []string `json:"hi,omitempty"`
}

type dictionary struct {
	Version       int                  `json:"version"`
	Source        string               `json:"source"`
	GeneratedFrom string               `json:"generatedFrom"`
	Words         map[string]langEntry `json:"words"`
}

// languages are the Aksharantar archives this build streams. Kannada is absent from the corpus, so
// its `kn` spellings come from curatedNative alone — every other entry is spelled at load time by
// voice.SpellKannada, which is why the artifact stays truthful about what it actually carries.
var languages = []struct {
	code string
	zip  string
	key  string
}{
	{"ta", "tam", "TA"},
	{"kn", "kan", "KN"},
	{"ml", "mal", "ML"},
	{"te", "tel", "TE"},
	{"hi", "hin", "HI"},
}

// curatedVariants lists the English spellings that people and STT engines
// actually produce for each canonical dish. Aksharantar romanization is not
// uniform, so the canonical spelling alone under-matches badly.
var curatedVariants = map[string][]string{
	"biryani":      {"biryani", "biriyani", "briyani", "biryaani", "biriani", "biriyani", "buriyani"},
	"dosa":         {"dosa", "dosai", "dhosa", "dose", "dosha", "dosay", "thosa", "dosaa"},
	"idli":         {"idli", "idly", "idlee", "iddli", "idlly"},
	"vada":         {"vada", "vadai", "vade", "wada", "vadai", "vadaa"},
	"sambar":       {"sambar", "sambhar", "sambaar", "shambar", "saambar"},
	"rasam":        {"rasam", "rasum", "rassam", "rasam"},
	"kuzhambu":     {"kuzhambu", "kozhambu", "kulambu", "kuzhambhu", "kozambu", "kuzhamb"},
	"parotta":      {"parotta", "parota", "porotta", "barotta", "paratha", "parotha"},
	"puttu":        {"puttu", "puthu", "putt", "puttoo"},
	"appam":        {"appam", "apam", "appom", "aapam"},
	"pesarattu":    {"pesarattu", "pesarattu", "pesara", "pesarat", "pesarattu"},
	"paneer":       {"paneer", "panneer", "panner", "paneir", "panear"},
	"uttapam":      {"uttapam", "utthappam", "uthappam", "uttappa", "uthapam"},
	"payasam":      {"payasam", "paayasam", "payasa", "payasum", "payasm"},
	"idiyappam":    {"idiyappam", "idiappam", "idiyapam", "idiyappam"},
	"upma":         {"upma", "uppuma", "upmaa", "uppumaa", "ubma"},
	"pongal":       {"pongal", "ponga", "ponkal", "pongal"},
	"poori":        {"poori", "puri", "puri", "poorie"},
	"jalebi":       {"jalebi", "jilebi", "jalebee", "jilebee"},
	"laddu":        {"laddu", "ladoo", "ladu", "laddoo"},
	"halwa":        {"halwa", "halva", "halwaa", "halvaa"},
	"kheer":        {"kheer", "khir", "kheeru"},
	"chicken":      {"chicken", "chikan", "chikken", "chickan"},
	"mutton":       {"mutton", "mutan", "mutton", "muttan"},
	"paniyaram":    {"paniyaram", "panjaram", "paniyara", "paniyaram"},
	"kanji":        {"kanji", "kanjee", "kanchi"},
	"thayir":       {"thayir", "tayir", "thair", "thayir"},
	"poha":         {"poha", "powa", "pohe"},
	"khichdi":      {"khichdi", "khichadi", "kichdi", "khichri"},
	"sattu":        {"sattu", "sathu", "sattu"},
	"chole":        {"chole", "chola", "chhole"},
	"bhature":      {"bhature", "bhatura", "bhatoora"},
	"samosa":       {"samosa", "samosha", "samsa"},
	"pakora":       {"pakora", "pakoda", "pakodi", "bajji", "bajji"},
	"biryani_rice": {"biryani", "biriyani"},
	"kebab":        {"kebab", "kabab", "kabob", "kebap"},
	"tikka":        {"tikka", "tika", "tikka"},
	"tandoori":     {"tandoori", "tanduri", "tandoor"},
	"shawarma":     {"shawarma", "shavarma", "shaurma"},
	"momo":         {"momo", "momos", "momo"},
	"manchurian":   {"manchurian", "munchurian", "manchuri"},
	"noodles":      {"noodles", "noodle", "nudels"},
	"lassi":        {"lassi", "lasi", "lassee"},
	"chai":         {"chai", "chay", "chaai"},
	"coffee":       {"coffee", "koffee", "cofy"},
	"curd":         {"curd", "dahi", "thayir"},
	"gado":         {"gado", "gadho"},
	"bonda":        {"bonda", "bonda", "bonda"},
	"cutlet":       {"cutlet", "katlet", "cutlets"},
	"omelette":     {"omelette", "omlet", "omelet"},
	"avial":        {"avial", "aviyal", "avyal"},
	"thoran":       {"thoran", "toran", "thoran"},
	"kootu":        {"kootu", "kutu", "kootoo"},
	"poriyal":      {"poriyal", "poriyal", "porial"},
	"masiyal":      {"masiyal", "masiyal", "masiyal"},
	"pachadi":      {"pachadi", "pachadi", "pachchadi"},
	"theeyal":      {"theeyal", "thiyal", "theeyal"},
	"stew":         {"stew", "istu", "stiw"},
	"moilee":       {"moilee", "molee", "moili"},
	"meen":         {"meen", "min", "meen"},
	"kadala":       {"kadala", "kadala", "kadala"},
	"ularthiyathu": {"ularthiyathu", "ularthiyath", "ularthiyathu"},
	"pradhaman":    {"pradhaman", "pradhaman", "pradaman"},
	"kesari":       {"kesari", "kesari", "kesari"},
	"sheera":       {"sheera", "sheera", "sira"},
	"rasgulla":     {"rasgulla", "rasgulla", "rasgula"},
	"rasmalai":     {"rasmalai", "rasmalai", "rasamalai"},
	"gulab_jamun":  {"gulabjamun", "gulabjamun", "gulabjamoon"},
	"falooda":      {"falooda", "faluda", "falooda"},
	"kulfi":        {"kulfi", "kulfi", "qulfi"},
	"milkshake":    {"milkshake", "milk shake", "milkshake"},
	"smoothie":     {"smoothie", "smooti", "smoothi"},
	"juice":        {"juice", "jus", "juise"},
	"biryani_dum":  {"biryani", "dum biryani"},
}

// curatedNative holds the human-checked spelling of every shipped translated language for the
// dishes a shopper actually says. Kannada is curated here for the same reason Tamil is: the corpus
// (Aksharantar) ships tam/mal/tel/hin only, so a Kannada spelling has no corpus to come from.
var curatedNative = map[string]map[string][]string{
	"biryani":   {"ta": {"பிரியாணி"}, "kn": {"ಬಿರಿಯಾನಿ"}, "ml": {"ബിരിയാണി"}, "te": {"బిర్యానీ"}, "hi": {"बिरयानी"}},
	"dosa":      {"ta": {"தோசை"}, "kn": {"ದೋಸೆ"}, "ml": {"ദോശ"}, "te": {"దోసా"}, "hi": {"दोसा"}},
	"idli":      {"ta": {"இட்லி"}, "kn": {"ಇಡ್ಲಿ"}, "ml": {"ഇഡ്ഡലി"}, "te": {"ఇడ్లీ"}, "hi": {"इडली"}},
	"vada":      {"ta": {"வடை"}, "kn": {"ವಡೆ"}, "ml": {"വട"}, "te": {"వడ"}, "hi": {"वड़ा"}},
	"sambar":    {"ta": {"சாம்பார்"}, "kn": {"ಸಾಂಬಾರ್"}, "ml": {"സാമ്പാർ"}, "te": {"సాంబార్"}, "hi": {"सांभर"}},
	"rasam":     {"ta": {"ரசம்"}, "kn": {"ರಸಂ"}, "ml": {"രസം"}, "te": {"రసం"}, "hi": {"रसम"}},
	"kuzhambu":  {"ta": {"குழம்பு"}, "kn": {"ಕುಳಂಬು"}, "ml": {"കുഴമ്പ്"}},
	"parotta":   {"ta": {"பரோட்டா"}, "kn": {"ಪರೋಟ್ಟ"}, "ml": {"പൊറോട്ട"}, "te": {"పరోటా"}, "hi": {"परोट्टा"}},
	"puttu":     {"ta": {"புட்டு"}, "kn": {"ಪುಟ್ಟು"}, "ml": {"പുട്ട്"}, "te": {"పుట్టు"}, "hi": {"पुट्टू"}},
	"appam":     {"ta": {"ஆப்பம்"}, "kn": {"ಅಪ್ಪಂ"}, "ml": {"അപ്പം"}, "te": {"అప్పం"}, "hi": {"अप्पम"}},
	"pesarattu": {"ta": {"பெசரட்டு"}, "kn": {"ಪೆಸರಟ್ಟು"}, "te": {"పెసరట్టు"}, "hi": {"पेसరट्टू"}},
	"paneer":    {"ta": {"பன்னீர்"}, "kn": {"ಪನೀರ್"}, "ml": {"പനീർ"}, "te": {"పనీర్"}, "hi": {"पनीर"}},
	"uttapam":   {"ta": {"ஊத்தப்பம்"}, "kn": {"ಉತ್ತಪ್ಪಂ"}, "ml": {"ഉത്തപ്പം"}, "te": {"ఉత్తప్పం"}, "hi": {"उत्तपम"}},
	"payasam":   {"ta": {"பாயசம்"}, "kn": {"ಪಾಯಸ"}, "ml": {"പായസം"}, "te": {"పాయసం"}, "hi": {"पायसम"}},
	"upma":      {"ta": {"உப்புமா"}, "kn": {"ಉಪ್ಮಾ"}, "ml": {"ഉപ്പുമാവ്"}, "te": {"ఉప్మా"}, "hi": {"उपमा"}},
	"pongal":    {"ta": {"பொங்கல்"}, "kn": {"ಪೊಂಗಲ್"}, "ml": {"പൊങ്കൽ"}, "te": {"పొంగల్"}, "hi": {"पोंगल"}},
	"poori":     {"ta": {"பூரி"}, "kn": {"ಪೂರಿ"}, "ml": {"പൂരി"}, "te": {"పూరి"}, "hi": {"पूरी"}},
	"jalebi":    {"ta": {"ஜிலேபி"}, "kn": {"ಜಿಲೇಬಿ"}, "ml": {"ജിലേബി"}, "te": {"జిలేబీ"}, "hi": {"जलेबी"}},
	"laddu":     {"ta": {"லட்டு"}, "kn": {"ಲಡ್ಡು"}, "ml": {"ലഡ്ഡു"}, "te": {"లడ్డూ"}, "hi": {"लड्डू"}},
	"halwa":     {"ta": {"அல்வா"}, "kn": {"ಹಲ್ವಾ"}, "ml": {"ഹൽവ"}, "te": {"హల్వా"}, "hi": {"हलवा"}},
	"kheer":     {"ta": {"பாயசம்"}, "kn": {"ಪಾಯಸ"}, "ml": {"പായസം"}, "te": {"ఖీర్"}, "hi": {"खीर"}},
	"chicken":   {"ta": {"கோழி"}, "kn": {"ಚಿಕನ್"}, "ml": {"കോഴി"}, "te": {"చికెన్"}, "hi": {"चिकन"}},
	"mutton":    {"ta": {"மட்டன்"}, "kn": {"ಮಟನ್"}, "ml": {"മട്ടൻ"}, "te": {"మటన్"}, "hi": {"मटन"}},
	"paniyaram": {"ta": {"பணியாரம்"}, "kn": {"ಪಣಿಯಾರಂ"}, "ml": {"പണിയാരം"}, "te": {"పనియారం"}, "hi": {"पनियारम"}},
	"kanji":     {"ta": {"கஞ்சி"}, "kn": {"ಗಂಜಿ"}, "ml": {"കഞ്ഞി"}, "te": {"గంజి"}, "hi": {"कांजी"}},
	"thayir":    {"ta": {"தயிர்"}, "kn": {"ಮೊಸರು"}, "ml": {"തൈര്"}, "te": {"పెరుగు"}, "hi": {"दही"}},
	"poha":      {"ta": {"அவல்"}, "kn": {"ಅವಲಕ್ಕಿ"}, "ml": {"അവൽ"}, "te": {"అటుకులు"}, "hi": {"पोहा"}},
	"samosa":    {"ta": {"சமோசா"}, "kn": {"ಸಮೋಸಾ"}, "ml": {"സമോസ"}, "te": {"సమోసా"}, "hi": {"समोसा"}},
	"idiyappam": {"ta": {"இடியாப்பம்"}, "kn": {"ಇಡಿಯಪ್ಪಂ"}, "ml": {"ഇടിയപ്പം"}, "te": {"ఇడియప్పం"}, "hi": {"इडियप्पम"}},
}

var curatedFoods = []string{
	"biryani", "dosa", "idli", "vada", "sambar", "rasam", "kuzhambu", "parotta", "puttu",
	"appam", "pesarattu", "paneer", "uttapam", "payasam", "idiyappam", "upma", "pongal",
	"poori", "jalebi", "laddu", "halwa", "kheer", "chicken", "mutton", "paniyaram", "kanji",
	"thayir", "poha", "khichdi", "sattu", "chole", "bhature", "samosa", "pakora", "bonda",
	"cutlet", "omelette", "avial", "thoran", "kootu", "poriyal", "masiyal", "pachadi",
	"theeyal", "stew", "moilee", "meen", "kadala", "ularthiyathu", "pradhaman", "kesari",
	"sheera", "rasgulla", "rasmalai", "falooda", "kulfi", "milkshake", "smoothie", "juice",
	"kebab", "tikka", "tandoori", "shawarma", "momo", "manchurian", "noodles", "lassi",
	"chai", "coffee", "curd", "vindaloo", "korma", "kurma", "kofta", " naan", "chapati",
	"roti", "paratha", "puri", "bhaji", "pav", "chutney", "raita", "papad", "pickle",
	"fish", "prawn", "crab", "egg", "rice", "noodles", "soup", "roll", "sandwich",
	"pizza", "burger", "fries", "icecream", "cake", "brownie", "cookie",
}

var wordRe = regexp.MustCompile(`[A-Za-z]+`)

func norm(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	for _, r := range s {
		if r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		}
	}
	s = b.String()
	replacer := strings.NewReplacer(
		"ph", "p", "gh", "g", "kh", "k", "bh", "b", "dh", "d", "th", "t",
		"ch", "c", "sh", "s", "zh", "l", "jh", "j", "wh", "v",
		"w", "v", "z", "s", "q", "k", "x", "ks",
	)
	s = replacer.Replace(s)
	// Collapse repeated letters (aa, nn, ...) so spelling variation folds away.
	var out []rune
	var prev rune
	for _, r := range s {
		if r == prev {
			continue
		}
		out = append(out, r)
		prev = r
	}
	return string(out)
}

func main() {
	src := flag.String("src", "", "directory containing <lang>_train.json or <lang>.zip from Aksharantar")
	csvPath := flag.String("csv", "", "path to indian_food.csv")
	vocabPath := flag.String("vocab", "", "optional file of extra vocabulary words, one per line (catalog_vocab.txt)")
	out := flag.String("out", "food_phonetics.json", "output JSON path")
	vocabOut := flag.String("vocab-out", "", "optional output food_vocab.txt path")
	catNative := flag.Int("cat-native", 8, "native spellings per language kept for catalog-derived (uncurated) words")
	catRoman := flag.Int("cat-roman", 12, "romanized variants kept for catalog-derived (uncurated) words")
	maxBytes := flag.Int("max-bytes", 384*1024, "abort if the generated artifact exceeds this many bytes")
	minLen := flag.Int("min-len", 2, "minimum native-word length in runes")
	sourcesFlag := flag.String("sources", "", "comma-separated Aksharantar sources to keep (default: all); e.g. Dakshina")
	flag.Parse()

	allowedSources := map[string]bool{}
	for _, s := range strings.Split(*sourcesFlag, ",") {
		s = strings.TrimSpace(s)
		if s != "" {
			allowedSources[strings.ToLower(s)] = true
		}
	}

	if *src == "" {
		fatalf("-src is required")
	}

	vocab := buildVocab(*csvPath, *vocabPath)
	if *vocabOut != "" {
		writeVocab(*vocabOut, vocab)
	}

	// inv maps a normalized romanization to the set of canonical dishes it can mean.
	// variantsByCanon keeps the raw spellings so a matched romanization can be
	// rejected when it is only loosely similar (e.g. "poonga" ≠ "pongal").
	inv := make(map[string]map[string]struct{})
	variantsByCanon := make(map[string][]string)
	addKey := func(canonical, spelling string) {
		k := norm(spelling)
		if len([]rune(k)) < 3 {
			return
		}
		if inv[k] == nil {
			inv[k] = make(map[string]struct{})
		}
		inv[k][canonical] = struct{}{}
		variantsByCanon[canonical] = append(variantsByCanon[canonical], spelling)
	}
	for _, w := range vocab {
		addKey(w, w)
	}
	for canonical, variants := range curatedVariants {
		if !vocabSet(vocab)[canonical] {
			continue
		}
		for _, v := range variants {
			addKey(canonical, v)
		}
	}

	dict := dictionary{
		Version:       2,
		Source:        "ai4bharat/Aksharantar",
		GeneratedFrom: "ai4bharat/Aksharantar + archive/indian_food.csv + catalog vocabulary",
		Words:         make(map[string]langEntry),
	}

	// Curated dishes are hand-checked, so they keep the full alias budget; a word
	// that only comes from the live catalog gets a smaller one (see -cat-native /
	// -cat-roman) to keep the embedded artifact light.
	curatedWords := make(map[string]bool, len(curatedFoods)+len(curatedNative))
	for _, w := range curatedFoods {
		curatedWords[strings.ToLower(strings.TrimSpace(w))] = true
	}
	for w := range curatedNative {
		curatedWords[w] = true
	}
	aliasCaps := func(canonical string) (native, roman int) {
		if curatedWords[canonical] {
			return 16, 24
		}
		return *catNative, *catRoman
	}

	for _, lang := range languages {
		// Counts are split by provenance: Dakshina is a curated pronunciation
		// lexicon, so a dish covered there uses only its Dakshina spellings;
		// corpus-only dishes fall back to the wider (noisier) sources.
		nativeCounts := make(map[string]map[string]int)
		romanCounts := make(map[string]map[string]int)
		dakNative := make(map[string]map[string]int)
		dakRoman := make(map[string]map[string]int)
		rows, err := scanLanguage(*src, lang.zip, inv, variantsByCanon, allowedSources,
			nativeCounts, romanCounts, dakNative, dakRoman, *minLen)
		if err != nil {
			fatalf("%s: %v", lang.code, err)
		}
		fmt.Fprintf(os.Stderr, "%s: scanned %d rows\n", lang.code, rows)
		pruneAmbiguous(nativeCounts, 2)
		pruneAmbiguous(dakNative, 2)

		for canonical := range nativeCounts {
			if len(dakNative[canonical]) > 0 {
				nativeCounts[canonical] = dakNative[canonical]
				romanCounts[canonical] = dakRoman[canonical]
			}
		}

		for canonical, natives := range nativeCounts {
			n, _ := aliasCaps(canonical)
			entry := dict.Words[canonical]
			switch lang.key {
			case "TA":
				entry.TA = topN(natives, n)
			case "KN":
				entry.KN = topN(natives, n)
			case "ML":
				entry.ML = topN(natives, n)
			case "TE":
				entry.TE = topN(natives, n)
			case "HI":
				entry.HI = topN(natives, n)
			}
			dict.Words[canonical] = entry
		}
		for canonical, romans := range romanCounts {
			_, r := aliasCaps(canonical)
			entry := dict.Words[canonical]
			entry.Roman = mergeUnique(entry.Roman, topN(romans, r))
			dict.Words[canonical] = entry
		}
	}

	// Curated native spellings are authoritative for the dishes a human checked;
	// corpus-derived variants are merged in after them for recall.
	for canonical, langs := range curatedNative {
		if !vocabSet(vocab)[canonical] {
			continue
		}
		e := dict.Words[canonical]
		e.TA = mergeUnique(langs["ta"], e.TA)
		e.KN = mergeUnique(langs["kn"], e.KN)
		e.ML = mergeUnique(langs["ml"], e.ML)
		e.TE = mergeUnique(langs["te"], e.TE)
		e.HI = mergeUnique(langs["hi"], e.HI)
		dict.Words[canonical] = e
	}

	// A curated spelling belongs to one dish. Drop the corpus's cross-assignments
	// (e.g. இட்லி appearing under vada) so a curated dish never inherits another
	// dish's human-verified spelling.
	curatedOwner := make(map[string]string)
	for c, langs := range curatedNative {
		for _, list := range langs {
			for _, n := range list {
				curatedOwner[n] = c
			}
		}
	}
	keepOwned := func(list []string, canonical string) []string {
		out := list[:0]
		for _, n := range list {
			if owner, ok := curatedOwner[n]; ok && owner != canonical {
				continue
			}
			out = append(out, n)
		}
		return out
	}
	for canonical, e := range dict.Words {
		if _, curated := curatedNative[canonical]; !curated {
			continue
		}
		e.TA = keepOwned(e.TA, canonical)
		e.KN = keepOwned(e.KN, canonical)
		e.ML = keepOwned(e.ML, canonical)
		e.TE = keepOwned(e.TE, canonical)
		e.HI = keepOwned(e.HI, canonical)
		dict.Words[canonical] = e
	}

	// Drop empty entries and sort every slice for a deterministic artifact.
	for canonical, entry := range dict.Words {
		if len(entry.TA)+len(entry.KN)+len(entry.ML)+len(entry.TE)+len(entry.HI)+len(entry.Roman) == 0 {
			delete(dict.Words, canonical)
			continue
		}
		sort.Strings(entry.Roman)
		dict.Words[canonical] = entry
	}

	// Compact output: the artifact is embedded in the gateway binary and is never
	// read by hand, so one alias per line would only cost ~130 KB of rodata.
	b, err := json.Marshal(dict)
	if err != nil {
		fatalf("marshal: %v", err)
	}
	b = append(b, '\n')
	if len(b) > *maxBytes {
		fatalf("artifact would be %d bytes, over -max-bytes %d: lower -cat-native/-cat-roman or trim the vocabulary",
			len(b), *maxBytes)
	}
	if err := os.WriteFile(*out, b, 0o644); err != nil {
		fatalf("write %s: %v", *out, err)
	}
	fmt.Fprintf(os.Stderr, "wrote %s (%d bytes, %d words)\n", *out, len(b), len(dict.Words))
}

func scanLanguage(src, lang string, inv map[string]map[string]struct{}, variantsByCanon map[string][]string, allowedSources map[string]bool, nativeCounts, romanCounts, dakNative, dakRoman map[string]map[string]int, minLen int) (int, error) {
	reader, cleanup, err := openLang(src, lang)
	if err != nil {
		return 0, err
	}
	defer cleanup()

	sc := bufio.NewScanner(reader)
	sc.Buffer(make([]byte, 0, 1<<20), 1<<24)
	rows := 0
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var row aksharantarRow
		if err := json.Unmarshal(line, &row); err != nil {
			continue
		}
		rows++
		if len(allowedSources) > 0 && !allowedSources[strings.ToLower(row.Source)] {
			continue
		}
		k := norm(row.English)
		canonicals, ok := inv[k]
		if !ok || row.Native == "" {
			continue
		}
		if utf8.RuneCountInString(row.Native) < minLen {
			continue
		}
		for canonical := range canonicals {
			// Similarity gate: the raw romanization must be reasonably close to a
			// curated spelling. Without it, unrelated words that happen to fold to the
			// same consonant skeleton ("poonga" → "pongal", "kir" → "kheer") leak in.
			if bestSimilarity(row.English, variantsByCanon[canonical]) < 0.9 {
				continue
			}
			if nativeCounts[canonical] == nil {
				nativeCounts[canonical] = make(map[string]int)
			}
			nativeCounts[canonical][row.Native]++
			if romanCounts[canonical] == nil {
				romanCounts[canonical] = make(map[string]int)
			}
			romanCounts[canonical][strings.ToLower(strings.TrimSpace(row.English))]++
			if strings.EqualFold(row.Source, "Dakshina") {
				if dakNative[canonical] == nil {
					dakNative[canonical] = make(map[string]int)
				}
				dakNative[canonical][row.Native]++
				if dakRoman[canonical] == nil {
					dakRoman[canonical] = make(map[string]int)
				}
				dakRoman[canonical][strings.ToLower(strings.TrimSpace(row.English))]++
			}
		}
	}
	return rows, sc.Err()
}

// openLang streams the *_train.json member from either the extracted file or the
// original zip so the generator never needs the multi-GB corpus on disk twice.
func openLang(src, lang string) (io.Reader, func(), error) {
	extracted := filepath.Join(src, lang+"_train.json")
	if f, err := os.Open(extracted); err == nil {
		return f, func() { _ = f.Close() }, nil
	}
	zipPath := filepath.Join(src, lang+".zip")
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return nil, func() {}, fmt.Errorf("open %s or %s: %w", extracted, zipPath, err)
	}
	for _, f := range zr.File {
		if f.Name == lang+"_train.json" {
			rc, err := f.Open()
			if err != nil {
				_ = zr.Close()
				return nil, func() {}, err
			}
			return rc, func() { _ = rc.Close(); _ = zr.Close() }, nil
		}
	}
	_ = zr.Close()
	return nil, func() {}, fmt.Errorf("%s_train.json not found in %s", lang, zipPath)
}

func buildVocab(csvPath, vocabPath string) []string {
	seen := make(map[string]struct{})
	for _, w := range curatedFoods {
		w = strings.TrimSpace(strings.ToLower(w))
		if w != "" {
			seen[w] = struct{}{}
		}
	}
	if csvPath != "" {
		if f, err := os.Open(csvPath); err == nil {
			defer f.Close()
			sc := bufio.NewScanner(f)
			sc.Buffer(make([]byte, 0, 1<<20), 1<<24)
			first := true
			for sc.Scan() {
				line := sc.Text()
				if first {
					first = false
					continue
				}
				// The dish name is the first CSV field, up to the first comma.
				name := line
				if i := strings.IndexByte(line, ','); i >= 0 {
					name = line[:i]
				}
				name = strings.Trim(name, `" `)
				for _, word := range wordRe.FindAllString(name, -1) {
					word = strings.ToLower(word)
					if len(word) >= 3 {
						seen[word] = struct{}{}
					}
				}
			}
		} else {
			fmt.Fprintf(os.Stderr, "warning: csv %s: %v\n", csvPath, err)
		}
	}
	if vocabPath != "" {
		words, err := readVocabFile(vocabPath)
		if err != nil {
			fatalf("vocab %s: %v", vocabPath, err)
		}
		for _, w := range words {
			seen[w] = struct{}{}
		}
		fmt.Fprintf(os.Stderr, "vocab %s: +%d words\n", vocabPath, len(words))
	}
	out := make([]string, 0, len(seen))
	for w := range seen {
		out = append(out, w)
	}
	sort.Strings(out)
	return out
}

// readVocabFile adds one lowercase word per line from the catalog vocabulary
// dump (cmd/voicebackfill -vocab-out). Words shorter than three runes are
// skipped since addKey would drop them anyway.
func readVocabFile(path string) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var words []string
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1<<16), 1<<20)
	for sc.Scan() {
		w := strings.ToLower(strings.TrimSpace(sc.Text()))
		if len([]rune(w)) < 3 {
			continue
		}
		words = append(words, w)
	}
	return words, sc.Err()
}

func vocabSet(words []string) map[string]bool {
	m := make(map[string]bool, len(words))
	for _, w := range words {
		m[w] = true
	}
	return m
}

func writeVocab(path string, words []string) {
	if err := os.WriteFile(path, []byte(strings.Join(words, "\n")+"\n"), 0o644); err != nil {
		fatalf("write vocab: %v", err)
	}
	fmt.Fprintf(os.Stderr, "wrote %s (%d words)\n", path, len(words))
}

// soft is the similarity alphabet: lowercase letters with doubled letters folded.
// Unlike norm it keeps digraphs intact so "th/ t" folds do not inflate scores.
func soft(s string) string {
	s = strings.ToLower(s)
	var b strings.Builder
	for _, r := range s {
		if r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		}
	}
	var out []rune
	var prev rune
	for _, r := range b.String() {
		if r == prev {
			continue
		}
		out = append(out, r)
		prev = r
	}
	return string(out)
}

func bestSimilarity(word string, variants []string) float64 {
	w := soft(word)
	best := 0.0
	for _, v := range variants {
		s := similarity(w, soft(v))
		if s > best {
			best = s
		}
	}
	return best
}

// similarity is 1 - normalized Levenshtein distance.
func similarity(a, b string) float64 {
	if a == b {
		return 1
	}
	ra, rb := []rune(a), []rune(b)
	maxLen := len(ra)
	if len(rb) > maxLen {
		maxLen = len(rb)
	}
	if maxLen == 0 {
		return 1
	}
	return 1 - float64(levenshtein(ra, rb))/float64(maxLen)
}

func levenshtein(a, b []rune) int {
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min3(cur[j-1]+1, prev[j]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(b)]
}

func min3(a, b, c int) int {
	if b < a {
		a = b
	}
	if c < a {
		a = c
	}
	return a
}

// pruneAmbiguous drops a native spelling that the corpus maps to more than
// maxMeanings canonical dishes in one language; those are homonyms, not aliases.
func pruneAmbiguous(counts map[string]map[string]int, maxMeanings int) {
	meanings := make(map[string]int)
	for _, natives := range counts {
		for native := range natives {
			meanings[native]++
		}
	}
	for canonical, natives := range counts {
		for native := range natives {
			if meanings[native] > maxMeanings {
				delete(natives, native)
			}
		}
		if len(natives) == 0 {
			delete(counts, canonical)
		}
	}
}

func topN(counts map[string]int, n int) []string {
	type kv struct {
		k string
		v int
	}
	all := make([]kv, 0, len(counts))
	for k, v := range counts {
		all = append(all, kv{k, v})
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].v != all[j].v {
			return all[i].v > all[j].v
		}
		return all[i].k < all[j].k
	})
	if len(all) > n {
		all = all[:n]
	}
	out := make([]string, len(all))
	for i, e := range all {
		out[i] = e.k
	}
	return out
}

func mergeUnique(a, b []string) []string {
	seen := make(map[string]struct{}, len(a)+len(b))
	out := make([]string, 0, len(a)+len(b))
	for _, v := range append(a, b...) {
		if _, ok := seen[v]; ok {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	return out
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "voicegen: "+format+"\n", args...)
	os.Exit(1)
}
