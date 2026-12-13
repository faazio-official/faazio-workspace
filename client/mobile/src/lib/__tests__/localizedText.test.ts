import {
  hasTranslation,
  localizedAddonGroup,
  localizedAddonName,
  localizedDesc,
  localizedDishDesc,
  localizedDishName,
  localizedName,
} from '@/lib/localizedText';

describe('localizedText', () => {
  const translations = {
    ta: { name: 'தக்காளி', desc: 'நாட்டு தக்காளி' },
    kn: { name: 'ಟೊಮೇಟೊ' },
    hi: 'टमाटर',
    ml: { name: 'തക്കാളി', desc: '' },
  };

  it('reads the translations map for every language', () => {
    const item = { name: 'Tomato', nameTa: 'legacy-tamil', translations };
    expect(localizedName(item, 'ta')).toBe('தக்காளி');
    expect(localizedName(item, 'kn')).toBe('ಟೊಮೇಟೊ');
    expect(localizedName(item, 'ml')).toBe('തക്കാളി');
    expect(localizedName(item, 'en')).toBe('Tomato');
  });

  it('accepts a bare string value as the compact translation form', () => {
    expect(localizedName({ name: 'Tomato', translations }, 'hi')).toBe('टमाटर');
  });

  it('falls back to the legacy Tamil column, then English, when the map is blank', () => {
    const legacy = { name: 'Tomato', nameTa: 'தக்காளி (legacy)' };
    expect(localizedName(legacy, 'ta')).toBe('தக்காளி (legacy)');
    expect(localizedName(legacy, 'kn')).toBe('Tomato');
    expect(localizedName({ name: 'Tomato', translations: { kn: { name: '  ' } } }, 'kn')).toBe(
      'Tomato',
    );
  });

  it('never returns a blank label for a description', () => {
    expect(localizedDesc({ desc: 'Fresh', translations }, 'ta')).toBe('நாட்டு தக்காளி');
    expect(localizedDesc({ desc: 'Fresh', translations }, 'ml')).toBe('Fresh');
    expect(localizedDesc({}, 'kn')).toBe('');
  });

  it('resolves dish and add-on copy the same way', () => {
    expect(
      localizedDishName({ dishName: 'Tomato Rice', translations }, 'kn'),
    ).toBe('ಟೊಮೇಟೊ');
    expect(localizedDishDesc({ dishName: 'Tomato Rice', description: 'Spicy' }, 'hi')).toBe('Spicy');
    expect(
      localizedAddonName({ name: 'Extra cheese', groupName: 'Add-ons', translations }, 'ta'),
    ).toBe('தக்காளி');
    expect(localizedAddonGroup({ name: 'Extra cheese', groupName: 'Add-ons' }, 'en')).toBe(
      'Add-ons',
    );
  });

  it('reports when a language still needs authoring', () => {
    const item = { name: 'Tomato', translations };
    expect(hasTranslation(item, 'kn')).toBe(true);
    expect(hasTranslation(item, 'en')).toBe(false);
    expect(hasTranslation({ name: 'Tomato' }, 'ta')).toBe(false);
  });
});
