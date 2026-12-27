import {
  createNavigationTheme,
  getStatusBarBarStyle,
  lightPalette,
} from '@/theme/theme';
import {
  customerContrastFailures,
  meetsTouchTarget,
  runCustomerGeometryContractChecks,
} from '@/test-utils/geometryCheck';

describe('theme palette', () => {
  it('ships a single fixed light palette', () => {
    expect(lightPalette.mode).toBe('light');
    expect(lightPalette.background).toBe('#FFFFFF');
  });

  it('uses dark status-bar icons on the light background', () => {
    expect(getStatusBarBarStyle()).toBe('dark-content');
  });

  it('builds a light navigation theme', () => {
    const fonts = {
      regular: { fontFamily: 'Regular', fontWeight: '400' as const },
      medium: { fontFamily: 'Medium', fontWeight: '500' as const },
      bold: { fontFamily: 'Bold', fontWeight: '600' as const },
      heavy: { fontFamily: 'Heavy', fontWeight: '600' as const },
    };

    const theme = createNavigationTheme(fonts);

    expect(theme.dark).toBe(false);
    expect(theme.colors.background).toBe(lightPalette.background);
    expect(theme.colors.text).toBe(lightPalette.text);
    expect(theme.fonts).toEqual(fonts);
  });

  it('keeps every customer text pair at 4.5:1 or better, including subtle text on white', () => {
    expect(customerContrastFailures()).toEqual([]);
    expect(customerContrastFailures({ ...lightPalette, textSubtle: '#7C8CA1' }).length).toBeGreaterThan(0);
  });

  it('passes the customer geometry contract at 360/390/768/1280', () => {
    const result = runCustomerGeometryContractChecks();
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checks).toBeGreaterThan(20);
    expect(meetsTouchTarget(43, 43, 44)).toBe(false);
    expect(meetsTouchTarget(48, 48)).toBe(true);
  });
});
