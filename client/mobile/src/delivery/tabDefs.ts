import { CircleHelp, Radio, Wallet, type LucideIcon } from 'lucide-react-native';

/**
 * The three cockpit tab destinations, in display order. Kept in its own module (no React Native,
 * no gateway imports) so the design-system test and any preview tooling can read the tab contract
 * without loading the app shell.
 */
export const DELIVERY_TABS: { name: string; label: string; icon: LucideIcon }[] = [
  { name: 'Feed', label: 'Feed', icon: Radio },
  { name: 'Pocket', label: 'Pocket', icon: Wallet },
  { name: 'More', label: 'More', icon: CircleHelp },
];
