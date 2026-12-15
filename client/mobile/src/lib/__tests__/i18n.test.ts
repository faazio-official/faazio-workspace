import { TAMIL_LANGUAGE, TAMIL_UI, translateNode, translateUi } from '@/lib/i18n';

describe('i18n', () => {
  it('translates a known UI label only for Tamil', () => {
    expect(translateUi('Home', TAMIL_LANGUAGE)).toBe('முகப்பு');
    expect(translateUi('Home', 'en')).toBe('Home');
  });

  it('falls back to English for an unknown string', () => {
    expect(translateUi('A seller-authored dish name', TAMIL_LANGUAGE)).toBe(
      'A seller-authored dish name',
    );
  });

  it('preserves surrounding whitespace in composed fragments', () => {
    expect(translateUi(' items ', TAMIL_LANGUAGE)).toBe(' பொருட்கள் ');
  });

  it('translates string children in arrays and leaves numbers/elements alone', () => {
    const translated = translateNode(['Home', 2, ' items ']);
    expect(translated).toEqual(['முகப்பு', 2, ' பொருட்கள் ']);
  });

  it('does not carry seller-driven strings as dictionary keys', () => {
    expect(Object.keys(TAMIL_UI).some((key) => key.includes('nameTa'))).toBe(false);
  });

  it('translates the Mart nearby rail title in all five app languages', () => {
    expect(translateUi('Nearby Shops', 'en')).toBe('Nearby Shops');
    expect(translateUi('Nearby Shops', 'ta')).toBe('அருகிலுள்ள கடைகள்');
    expect(translateUi('Nearby Shops', 'kn')).toBe('ಹತ್ತಿರದ ಅಂಗಡಿಗಳು');
    expect(translateUi('Nearby Shops', 'hi')).toBe('आसपास की दुकानें');
    expect(translateUi('Nearby Shops', 'ml')).toBe('സമീപത്തുള്ള കടകൾ');
  });
});
