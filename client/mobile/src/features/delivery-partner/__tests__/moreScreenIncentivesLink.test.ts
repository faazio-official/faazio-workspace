declare const require: (id: string) => any;
declare const __dirname: string;
export {};

const fs: {
  readFileSync: (p: string, enc: string) => string;
  readdirSync: (p: string) => string[];
} = require('fs');
const path = require('path') as { join: (...parts: string[]) => string };

const root = path.join(__dirname, '../../..');

describe('MoreScreen -> Incentives navigation wiring', () => {
  it('exposes both MoreScreen incentive entries navigating to Incentives', () => {
    const src = fs.readFileSync(path.join(root, 'delivery/screens/MoreScreen.tsx'), 'utf8');
    expect(src).toContain('label="Your offers" hint="Incentives" onPress={() => go(\'Incentives\')}');
    expect(src).toContain('label="Incentives & offers" onPress={() => go(\'Incentives\')}');
  });

  it('registers the Incentives route in the delivery partner stack', () => {
    const nav = fs.readFileSync(path.join(root, 'features/delivery-partner/navigation.ts'), 'utf8');
    expect(nav).toMatch(/Incentives\s*:\s*undefined/);
    const navSrc = fs.readdirSync(path.join(root, 'features/delivery-partner'))
      .filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'))
      .map((f) => fs.readFileSync(path.join(root, 'features/delivery-partner', f), 'utf8'))
      .join('\n');
    expect(navSrc).toMatch(/name="Incentives"[\s\S]{0,120}IncentivesScreen/);
  });
});
