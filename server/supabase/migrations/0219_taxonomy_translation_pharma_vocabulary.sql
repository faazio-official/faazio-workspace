-- 0219_taxonomy_translation_pharma_vocabulary.sql — the PHARMA head words the second live gap
-- report named, and the composer pass that closes them.
--
-- Authority: docs/architecture/db-schema.md §taxonomy, migrations 0214 (translations + dual-write
-- trigger), 0215 (whole names), 0216 (first composition), 0217 (permanent `taxonomy.translation_words`,
-- punctuation/plural-tolerant composer, active/home-rail guard) and 0218 (the vocabulary the first
-- report named).
--
-- Why: after 0218 the live report (`server/supabase/diagnostics/five-language-gaps.sql`) still listed
-- 284 rows — every one of them PHARMA, from the 0168 taxonomy — blocked by 172 English words the
-- vocabulary does not carry. Those rows read in English for a shopper whose language is Kannada, Hindi
-- or Malayalam. This file teaches the words and re-runs the composer, so the rows close.
--
-- Two kinds of word are here, on purpose:
--
--   * a word with a meaning — `tablet`, `syrup`, `prescription`, `pharmacy` — gets its own-language
--     term, the copy a chemist's own board uses;
--   * a code, unit or acronym — `24x7`, `2c`, `8c`, `90`, `g`, `h`, `h1`, `n95`, `x`, `otc`, `ent`,
--     `nsaids` — is kept verbatim in every language: a pack code or a dosage unit is not a word to
--     translate, and a translated `N95` would stop matching the mask it names.
--
-- `on conflict do nothing`: a word 0217/0218 already carry keeps the spelling it has, so this file
-- adds words and never re-spells one a reviewer has already authored. Re-running it is a no-op.
--
-- Idempotent: `distinct on (en)` collapses a repeated word, `on conflict do nothing` makes a re-run
-- free, and the four updates only fill a blank column.

begin;

insert into taxonomy.translation_words (en, ta, kn, hi, ml)
select distinct on (en) en, ta, kn, hi, ml from (values
  -- the words that blocked the most rows
  ('medicated',      'மருந்துள்ள',             'ಔಷಧಯುಕ್ತ',              'औषधीय',                    'ഔഷധയുക്ത'),
  ('medicine',       'மருந்து',                 'ಔಷಧಿ',                   'दवा',                       'മരുന്ന്'),
  ('medications',    'மருந்துகள்',               'ಔಷಧಿಗಳು',                 'दवाइयाँ',                    'മരുന്നുകൾ'),
  ('pet',            'செல்லப்பிராணி',             'ಸಾಕುಪ್ರಾಣಿ',               'पालतू',                     'വളർത്തുമൃഗം'),
  ('pharmacy',       'மருந்தகம்',                'ಔಷಧಾಲಯ',                 'फार्मेसी',                   'ഫാർമസി'),
  ('dispensary',     'மருந்தகம்',                'ಔಷಧಾಲಯ',                 'औषधालय',                    'ഔഷധശാല'),
  ('schedule',       'பட்டியல்',                  'ಪಟ್ಟಿ',                    'सूची',                      'പട്ടിക'),
  ('allopathic',     'ஆலோபதி',                  'ಅಲ್ಲೋಪತಿ',                 'एलोपैथिक',                  'അലോപ്പതി'),
  ('ayurvedic',      'ஆயுர்வேத',                 'ಆಯುರ್ವೇದ',                'आयुर्वेदिक',                 'ആയുർവേദ'),
  ('homeopathic',    'ஹோமியோபதி',               'ಹೋಮಿಯೋಪತಿ',               'होम्योपैथिक',               'ഹോമിയോപ്പതി'),
  ('prescription',   'மருந்துச் சீட்டு',            'ಔಷಧ ಚೀಟಿ',                'पर्चा',                      'കുറിപ്പടി'),
  ('cream',          'களிம்பு',                   'ಕ್ರೀಮ್',                   'क्रीम',                      'ക്രീം'),
  ('ointment',       'களிம்பு',                   'ಮುಲಾಮು',                   'मरहम',                      'കുഴമ്പ്'),
  ('gel',            'ஜெல்',                     'ಜೆಲ್',                     'जेल',                       'ജെൽ'),
  ('drops',          'சொட்டுகள்',                 'ಹನಿಗಳು',                   'बूँदें',                     'തുള്ളികൾ'),
  ('eye',            'கண்',                      'ಕಣ್ಣು',                    'आँख',                       'കണ്ണ്'),
  ('herbal',         'மூலிகை',                   'ಮೂಲಿಕೆ',                   'हर्बल',                     'ഔഷധസസ്യ'),
  ('pediatric',      'குழந்தை',                  'ಮಕ್ಕಳ',                    'बाल',                       'ശിശു'),
  ('surgical',       'அறுவை சிகிச்சை',             'ಶಸ್ತ್ರಚಿಕಿತ್ಸಾ',            'शल्य',                      'ശസ്ത്രക്രിയ'),
  ('test',           'சோதனை',                   'ಪರೀಕ್ಷೆ',                   'जाँच',                      'പരിശോധന'),
  ('anti',           'எதிர்ப்பு',                  'ವಿರೋಧಿ',                   'विरोधी',                     'വിരുദ്ധ'),
  ('glucose',        'குளுக்கோஸ்',                'ಗ್ಲುಕೋಸ್',                 'ग्लूकोज़',                    'ഗ്ലൂക്കോസ്'),
  ('kit',            'கிட்',                     'ಕಿಟ್',                     'किट',                       'കിറ്റ്'),
  ('mandatory',      'கட்டாய',                   'ಕಡ್ಡಾಯ',                   'अनिवार्य',                   'നിർബന്ധിത'),
  ('shampoo',        'ஷாம்பூ',                   'ಶಾಂಪೂ',                    'शैम्पू',                     'ഷാംപൂ'),
  ('soap',           'சோப்பு',                   'ಸೋಪು',                     'साबुन',                      'സോപ്പ്'),
  ('solution',       'கரைசல்',                   'ದ್ರಾವಣ',                   'घोल',                       'ലായനി'),
  ('supplement',     'துணை உணவு',                'ಪೂರಕ',                     'पूरक',                      'പൂരക'),
  ('supplements',    'துணை உணவுகள்',              'ಪೂರಕಗಳು',                  'पूरक आहार',                  'പൂരകങ്ങൾ'),
  ('toothpaste',     'பற்பசை',                   'ಟೂತ್ಪೇಸ್ಟ್',                'टूथपेस्ट',                   'ടൂത്ത്പേസ്റ്റ്'),
  ('tablet',         'மாத்திரை',                  'ಮಾತ್ರೆ',                    'गोली',                      'ഗുളിക'),
  ('tablets',        'மாத்திரைகள்',               'ಮಾತ್ರೆಗಳು',                 'गोलियाँ',                    'ഗുളികകൾ'),
  ('pills',          'மாத்திரைகள்',               'ಮಾತ್ರೆಗಳು',                 'गोलियाँ',                    'ഗുളികകൾ'),
  ('syrup',          'சிரப்',                    'ಸಿರಪ್',                    'सिरप',                      'സിറപ്പ്'),

  -- codes, units and acronyms, kept verbatim in every language
  ('24x7',           '24X7',                    '24X7',                     '24X7',                      '24X7'),
  ('2c',             '2C',                      '2C',                       '2C',                        '2C'),
  ('8c',             '8C',                      '8C',                       '8C',                        '8C'),
  ('90',             '90',                      '90',                       '90',                        '90'),
  ('g',              'g',                       'g',                        'g',                         'g'),
  ('h',              'h',                       'h',                        'h',                         'h'),
  ('h1',             'H1',                      'H1',                       'H1',                        'H1'),
  ('n95',            'N95',                     'N95',                      'N95',                       'N95'),
  ('x',              'x',                       'x',                        'x',                         'x'),
  ('otc',            'OTC',                     'OTC',                      'OTC',                       'OTC'),
  ('ent',            'ENT',                     'ENT',                      'ENT',                       'ENT'),
  ('nsaids',         'NSAIDs',                  'NSAIDs',                   'NSAIDs',                    'NSAIDs'),
  ('ayush',          'ஆயுஷ்',                    'ಆಯುಷ್',                    'आयुष',                       'ആയുഷ്'),

  -- clinical and condition vocabulary
  ('absorbent',      'உறிஞ்சும்',                  'ಹೀರುವ',                    'अवशोषक',                     'ആഗിരണ'),
  ('acne',           'முகப்பரு',                   'ಮೊಡವೆ',                    'मुँहासे',                     'മുഖക്കുരു'),
  ('adult',          'பெரியவர்',                  'ವಯಸ್ಕರ',                   'वयस्क',                     'മുതിർന്ന'),
  ('antibiotic',     'நுண்ணுயிர்க்கொல்லி',           'ಪ್ರತಿಜೀವಕ',                 'एंटीबायोटिक',                'ആന്റിബയോട്ടിക്'),
  ('antihypertensives', 'இரத்த அழுத்த மருந்து',      'ರಕ್ತದೊತ್ತಡ ಔಷಧ',            'रक्तचाप दवा',                 'രക്തസമ്മർദ്ദ മരുന്ന്'),
  ('asthma',         'ஆஸ்துமா',                  'ಆಸ್ತಮಾ',                   'दमा',                       'ആസ്ത്മ'),
  ('blood',          'இரத்தம்',                  'ರಕ್ತ',                      'रक्त',                       'രക്തം'),
  ('cold',           'சளி',                     'ಶೀತ',                      'जुकाम',                     'ജലദോഷം'),
  ('consultation',   'ஆலோசனை',                  'ಸಲಹೆ',                     'परामर्श',                     'കൂടിയാലോചന'),
  ('contraceptive',  'கருத்தடை',                 'ಗರ್ಭನಿರೋಧಕ',               'गर्भनिरोधक',                  'ഗർഭനിരോധന'),
  ('cough',          'இருமல்',                   'ಕೆಮ್ಮು',                    'खाँसी',                      'ചുമ'),
  ('dental',         'பல்',                      'ದಂತ',                      'दंत',                        'ദന്ത'),
  ('dermatological', 'தோல் மருத்துவ',             'ಚರ್ಮವೈದ್ಯಕೀಯ',             'त्वचा विज्ञान',               'ഡെർമറ്റോളജിക്കൽ'),
  ('desensitizing',  'உணர்வு நீக்கும்',            'ಸಂವೇದನೆ ಕಡಿಮೆ ಮಾಡುವ',       'संवेदना कम करने वाला',        'സംവേദനം കുറയ്ക്കുന്ന'),
  ('dewormer',       'புழு நீக்கி',                 'ಹುಳು ನಾಶಕ',                 'कृमिनाशक',                   'കൃമിനാശിനി'),
  ('eczema',         'சொறி',                     'ಎಗ್ಜೀಮಾ',                  'एक्जिमा',                    'എക്സിമ'),
  ('epilepsy',       'வலிப்பு',                   'ಅಪಸ್ಮಾರ',                  'मिर्गी',                     'അപസ്മാരം'),
  ('fever',          'காய்ச்சல்',                  'ಜ್ವರ',                      'बुखार',                     'പനി'),
  ('fungal',         'பூஞ்சை',                    'ಶಿಲೀಂಧ್ರ',                   'फंगल',                      'ഫംഗൽ'),
  ('glaucoma',       'குளுக்கோமா',                 'ಗ್ಲುಕೋಮಾ',                  'ग्लूकोमा',                   'ഗ്ലോക്കോമ'),
  ('glucometer',     'சர்க்கரை அளவி',             'ಸಕ್ಕರೆ ಮಾಪಕ',               'ग्लूकोमीटर',                  'ഗ്ലൂക്കോമീറ്റർ'),
  ('hypertension',   'உயர் இரத்த அழுத்தம்',       'ಅಧಿಕ ರಕ್ತದೊತ್ತಡ',           'उच्च रक्तचाप',                'ഉയർന്ന രക്തസമ്മർദ്ദം'),
  ('inhalers',       'உள்ளிழுப்பான்',              'ಉಸಿರಾಟ ಸಾಧನ',              'इनहेलर',                    'ഇൻഹേലർ'),
  ('insulin',        'இன்சுலின்',                  'ಇನ್ಸುಲಿನ್',                 'इंसुलिन',                    'ഇൻസുലിൻ'),
  ('iodine',         'அயோடின்',                   'ಅಯೋಡಿನ್',                   'आयोडीन',                     'അയോഡിൻ'),
  ('joint',          'மூட்டு',                    'ಕೀಲು',                      'जोड़',                       'സന്ധി'),
  ('knee',           'முழங்கால்',                 'ಮೊಣಕಾಲು',                  'घुटना',                      'കാൽമുട്ട്'),
  ('lancets',        'இரத்த ஊசி',                  'ರಕ್ತ ಸೂಜಿ',                  'लैंसेट',                      'ലാൻസെറ്റ്'),
  ('laxatives',      'மலமிளக்கி',                  'ವಿರೇಚಕ',                    'रेचक',                      'വിരേചന'),
  ('lozenges',       'மெல்லும் மாத்திரை',           'ಚೂಷಕ ಮಾತ್ರೆ',               'चूसने वाली गोली',             'ചവയ്ക്കുന്ന ഗുളിക'),
  ('masks',          'முகக்கவசம்',                'ಮುಖವಾಡ',                   'मास्क',                      'മാസ്ക്'),
  ('medical',        'மருத்துவ',                  'ವೈದ್ಯಕೀಯ',                  'चिकित्सा',                    'വൈദ്യ'),
  ('minoxidil',      'மினாக்சிடில்',                'ಮಿನಾಕ್ಸಿಡಿಲ್',                'मिनोक्सिडिल',                'മിനോക്സിഡിൽ'),
  ('nasal',          'மூக்கு',                    'ಮೂಗಿನ',                    'नाक',                       'മൂക്ക്'),
  ('needles',        'ஊசிகள்',                   'ಸೂಜಿಗಳು',                   'सुइयाँ',                     'സൂചികൾ'),
  ('neurology',      'நரம்பியல்',                  'ನರವಿಜ್ಞಾನ',                  'तंत्रिका विज्ञान',             'ന്യൂറോളജി'),
  ('oral',           'வாய் வழி',                  'ಬಾಯಿಯ ಮೂಲಕ',               'मुँह से',                    'വായിലൂടെ'),
  ('ovulation',      'கருமுட்டை வெளியேறுதல்',      'ಅಂಡೋತ್ಪತ್ತಿ',                 'अंडोत्सर्ग',                   'അണ്ഡോത്പാദനം'),
  ('oximeter',       'ஆக்சிமீட்டர்',               'ಆಕ್ಸಿಮೀಟರ್',                 'ऑक्सीमीटर',                  'ഓക്സീമീറ്റർ'),
  ('pain',           'வலி',                      'ನೋವು',                     'दर्द',                       'വേദന'),
  ('pigmentation',   'நிறமி',                     'ವರ್ಣದ್ರವ್ಯ',                 'वर्णकता',                    'വർണകം'),
  ('povidone',       'பொவிடோன்',                 'ಪೊವಿಡೋನ್',                  'पोविडोन',                    'പോവിഡോൺ'),
  ('pregnancy',      'கர்ப்பம்',                  'ಗರ್ಭಾವಸ್ಥೆ',                 'गर्भावस्था',                  'ഗർഭകാലം'),
  ('protein',        'புரதம்',                    'ಪ್ರೋಟೀನ್',                  'प्रोटीन',                     'പ്രോട്ടീൻ'),
  ('psoriasis',      'சொரியாசிஸ்',                'ಸೋರಿಯಾಸಿಸ್',               'सोरायसिस',                  'സോറിയാസിസ്'),
  ('psychiatry',     'மனநல மருத்துவம்',           'ಮನೋವೈದ್ಯ',                 'मनोचिकित्सा',                'മനോരോഗ'),
  ('pulse',          'நாடித்துடிப்பு',               'ನಾಡಿಮಿಡಿತ',                  'नाड़ी',                      'നാഡീസ്പന്ദനം'),
  ('skin',           'தோல்',                     'ಚರ್ಮ',                     'त्वचा',                      'ത്വക്ക്'),
  ('sterile',        'கிருமி நீக்கம்',              'ಕ್ರಿಮಿರಹಿತ',                  'बाँझ',                       'അണുരഹിത'),
  ('sunscreen',      'சூரிய கிரீம்',               'ಸನ್ಸ್ಕ್ರೀನ್',                'सनस्क्रीन',                  'സൺസ്ക്രീൻ'),
  ('syndet',         'சிண்டெட்',                  'ಸಿಂಡೆಟ್',                   'सिंडेट',                     'സിൻഡെറ്റ്'),
  ('syringes',       'மருந்தூசிகள்',                'ಸಿರಿಂಜ್ಗಳು',                 'सिरिंज',                      'സിറിഞ്ചുകൾ'),
  ('throat',         'தொண்டை',                   'ಗಂಟಲು',                    'गला',                       'തൊണ്ട'),
  ('thyroid',        'தைராய்டு',                  'ಥೈರಾಯ್ಡ್',                  'थायरॉइड',                    'തൈറോയ്ഡ്'),
  ('tinctures',      'சாறு',                     'ಸಾರ',                       'टिंचर',                      'ടിങ്ചർ'),
  ('treatment',      'சிகிச்சை',                  'ಚಿಕಿತ್ಸೆ',                   'उपचार',                     'ചികിത്സ'),
  ('warning',        'எச்சரிக்கை',                'ಎಚ್ಚರಿಕೆ',                  'चेतावनी',                    'മുന്നറിയിപ്പ്'),

  -- animal and veterinary vocabulary
  ('aquaculture',    'நீர்வாழ் வளர்ப்பு',           'ಜಲಚರ ಸಾಕಣೆ',                'जलकृषि',                     'ജലകൃഷി'),
  ('avian',          'பறவை',                     'ಪಕ್ಷಿ',                     'पक्षी',                      'പക്ഷി'),
  ('cattle',         'கால்நடை',                   'ಜಾನುವಾರು',                  'पशु',                       'കന്നുകാലി'),
  ('cat',            'பூனை',                     'ಬೆಕ್ಕು',                     'बिल्ली',                      'പൂച്ച'),
  ('dog',            'நாய்',                     'ನಾಯಿ',                     'कुत्ता',                      'നായ'),
  ('fish',           'மீன்',                      'ಮೀನು',                     'मछली',                      'മത്സ്യം'),
  ('flea',           'உண்ணி',                     'ಚಿಗಟ',                     'पिस्सू',                      'ചെള്ള്'),
  ('livestock',      'கால்நடை',                   'ಜಾನುವಾರು',                  'पशुधन',                      'കന്നുകാലി'),
  ('poultry',        'கோழி வளர்ப்பு',              'ಕೋಳಿ ಸಾಕಣೆ',                 'मुर्गी पालन',                 'കോഴി വളർത്തൽ'),
  ('tick',           'உண்ணி',                     'ಉಣ್ಣಿ',                     'किलनी',                      'ഉണ്ണി'),
  ('veterinary',     'கால்நடை',                   'ಪಶುವೈದ್ಯ',                  'पशु चिकित्सा',                'കന്നുകാലി വൈദ്യം'),

  -- care, packing and shop vocabulary
  ('arishta',        'அரிஷ்டம்',                  'ಅರಿಷ್ಟ',                     'अरिष्ट',                      'അരിഷ്ടം'),
  ('asava',          'ஆசவம்',                    'ಆಸವ',                       'आसव',                       'ആസവം'),
  ('attached',       'இணைந்த',                    'ಸಂಲಗ್ನ',                    'संलग्न',                     'ബന്ധിപ്പിച്ച'),
  ('block',          'தடை',                      'ತಡೆ',                      'अवरोध',                     'തടയൽ'),
  ('cap',            'மூடி',                      'ಮುಚ್ಚಳ',                     'ढक्कन',                      'മൂടി'),
  ('chain',          'சங்கிலி',                   'ಸರಪಳಿ',                     'चेन',                       'ശൃംഖല'),
  ('correction',     'திருத்தம்',                  'ತಿದ್ದುಪಡಿ',                   'सुधार',                     'തിരുത്തൽ'),
  ('cotton',         'பருத்தி',                    'ಹತ್ತಿ',                     'रुई',                       'പഞ്ഞി'),
  ('day',            'நாள்',                     'ದಿನ',                       'दिन',                       'ദിവസം'),
  ('dedicated',      'தனியான',                    'ಮೀಸಲಾದ',                    'समर्पित',                    'സമർപ്പിത'),
  ('delivery',       'விநியோகம்',                 'ವಿತರಣೆ',                    'डिलीवरी',                    'ഡെലിവറി'),
  ('devices',        'சாதனங்கள்',                 'ಸಾಧನಗಳು',                   'उपकरण',                     'ഉപകരണങ്ങൾ'),
  ('diapers',        'நாப்பி',                     'ಡಯಾಪರ್',                   'डायपर',                     'ഡയപ്പർ'),
  ('disposable',     'ஒரு முறை',                  'ಒಂದು ಬಾರಿ',                  'एक बार',                     'ഒറ്റത്തവണ'),
  ('doctor',         'மருத்துவர்',                 'ವೈದ್ಯರು',                    'डॉक्टर',                     'ഡോക്ടർ'),
  ('fallback',       'மாற்று',                    'ಪರ್ಯಾಯ',                    'विकल्प',                     'പകരം'),
  ('gainer',         'எடை கூட்டி',                 'ತೂಕ ವರ್ಧಕ',                  'वजन बढ़ाने वाला',             'ഭാര വർധക'),
  ('gargle',         'கொப்பளிப்பு',               'ಗಂಡೂಷ',                    'गरारा',                     'ഗാർഗിൾ'),
  ('gauze',          'துணிப்பட்டி',                'ಗಾಸ್',                      'धुंध',                       'ഗോസ്'),
  ('general',        'பொது',                     'ಸಾಮಾನ್ಯ',                   'सामान्य',                    'പൊതു'),
  ('generic',        'பொதுமருந்து',               'ಸಾಮಾನ್ಯ ಔಷಧ',               'जेनेरिक',                    'ജനറിക്'),
  ('guard',          'காப்பு',                    'ರಕ್ಷಣೆ',                     'रक्षक',                      'കാവൽ'),
  ('gum',            'பசை',                      'ಅಂಟು',                      'गोंद',                       'പശ'),
  ('hair',           'முடி',                      'ಕೂದಲು',                     'बाल',                       'മുടി'),
  ('hard',           'கடின',                     'ಗಟ್ಟಿ',                     'कठोर',                      'കഠിന'),
  ('hospital',       'மருத்துவமனை',                'ಆಸ್ಪತ್ರೆ',                    'अस्पताल',                     'ആശുപത്രി'),
  ('ice',            'பனிக்கட்டி',                 'ಐಸ್',                      'बर्फ़',                      'ഐസ്'),
  ('life',           'வாழ்க்கை',                  'ಜೀವನ',                      'जीवन',                      'ജീവിതം'),
  ('loose',          'தளர்வு',                   'ಸಡಿಲ',                      'ढीला',                       'അയഞ്ഞ'),
  ('lubricating',    'உயவூட்டும்',                'ಜಾರುಗೊಳಿಸುವ',                'स्नेहक',                     'സ്നേഹക'),
  ('mass',           'திணிவு',                    'ರಾಶಿ',                      'द्रव्यमान',                   'പിണ്ഡം'),
  ('minimum',        'குறைந்தபட்ச',                'ಕನಿಷ್ಠ',                     'न्यूनतम',                    'കുറഞ്ഞത്'),
  ('mother',         'தாய்',                     'ತಾಯಿ',                      'माँ',                        'അമ്മ'),
  ('oil',            'எண்ணெய்',                   'ಎಣ್ಣೆ',                     'तेल',                        'എണ്ണ'),
  ('pack',           'பாக்',                      'ಪ್ಯಾಕ್',                     'पैक',                       'പായ്ക്ക്'),
  ('paint',          'வண்ணம்',                   'ಬಣ್ಣ',                       'रंग',                        'പെയിന്റ്'),
  ('pen',            'பேனா',                     'ಪೆನ್ನು',                     'पेन',                        'പേന'),
  ('register',       'பதிவு',                     'ನೋಂದಣಿ',                    'पंजीकरण',                    'രജിസ്റ്റർ'),
  ('regrowth',       'மீள் வளர்ச்சி',                'ಮರು ಬೆಳವಣಿಗೆ',               'पुनः वृद्धि',                  'വീണ്ടും വളർച്ച'),
  ('relief',         'நிவாரணம்',                  'ಪರಿಹಾರ',                     'राहत',                       'ആശ്വാസം'),
  ('roll',           'உருட்டு',                    'ರೋಲ್',                     'रोल',                       'റോൾ'),
  ('salt',           'உப்பு',                     'ಉಪ್ಪು',                     'नमक',                       'ഉപ്പ്'),
  ('same',           'அதே',                      'ಅದೇ',                       'वही',                        'അതേ'),
  ('shelf',          'அலமாரி',                    'ಕಪಾಟು',                     'शेल्फ',                      'ഷെൽഫ്'),
  ('specialty',      'சிறப்பு',                    'ವಿಶೇಷತೆ',                    'विशेषता',                    'പ്രത്യേകത'),
  ('splitting',      'பிரித்தல்',                  'ವಿಭಜನೆ',                     'विभाजन',                     'വിഭജനം'),
  ('spray',          'தெளிப்பு',                   'ಸಿಂಪಡಣೆ',                    'स्प्रे',                     'സ്പ്രേ'),
  ('store',          'கடை',                      'ಅಂಗಡಿ',                      'दुकान',                      'കട'),
  ('strip',          'பட்டை',                     'ಪಟ್ಟಿ',                      'पट्टी',                      'സ്ട്രിപ്പ്'),
  ('strips',         'ஸ்டிரிப்',                   'ಸ್ಟ್ರಿಪ್',                    'स्ट्रिप',                     'സ്ട്രിപ്പ്'),
  ('substitution',   'மாற்று',                    'ಬದಲಿ',                       'प्रतिस्थापन',                  'പകരം വയ്ക്കൽ'),
  ('supervision',    'மேற்பார்வை',                'ಮೇಲ್ವಿಚಾರಣೆ',                 'पर्यवेक्षण',                   'മേൽനോട്ടം'),
  ('tele',           'தொலை',                     'ಟೆಲಿ',                       'टेली',                       'ടെലി'),
  ('unit',           'அலகு',                      'ಘಟಕ',                       'इकाई',                       'യൂണിറ്റ്'),
  ('whey',           'மோர்',                      'ಮಜ್ಜಿಗೆ',                     'छाछ',                       'മോര്')
) as v(en, ta, kn, hi, ml)
on conflict (en) do nothing;

-- Re-run the composer over every row that is still blank. One statement per language, so a NULL
-- result (a word this file does not carry) never overwrites a NOT NULL column, and the row stays in
-- English rather than half-translated.
update taxonomy.categories c
   set name_ta = catalog.compose_taxonomy_translation(c.name, 'ta'), updated_at = now(),
       updated_by = 'migration:0219'
 where c.deleted_at is null and btrim(c.name_ta) = ''
   and catalog.compose_taxonomy_translation(c.name, 'ta') is not null;

update taxonomy.categories c
   set name_kn = catalog.compose_taxonomy_translation(c.name, 'kn'), updated_at = now(),
       updated_by = 'migration:0219'
 where c.deleted_at is null and btrim(c.name_kn) = ''
   and catalog.compose_taxonomy_translation(c.name, 'kn') is not null;

update taxonomy.categories c
   set name_hi = catalog.compose_taxonomy_translation(c.name, 'hi'), updated_at = now(),
       updated_by = 'migration:0219'
 where c.deleted_at is null and btrim(c.name_hi) = ''
   and catalog.compose_taxonomy_translation(c.name, 'hi') is not null;

update taxonomy.categories c
   set name_ml = catalog.compose_taxonomy_translation(c.name, 'ml'), updated_at = now(),
       updated_by = 'migration:0219'
 where c.deleted_at is null and btrim(c.name_ml) = ''
   and catalog.compose_taxonomy_translation(c.name, 'ml') is not null;

commit;
