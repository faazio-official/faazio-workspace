import { CalendarDays, Home, Wallet, type LucideIcon } from 'lucide-react-native';

/**
 * The three cockpit tab destinations, in display order. Kept in its own module (no React Native
 * imports) so the navigator, the custom tab bar and tests share one source of truth.
 */
export interface DeliveryTabDef {
  name: 'Feed' | 'Pocket' | 'Gigs';
  label: string;
  icon: LucideIcon;
}

export const DELIVERY_TABS: readonly DeliveryTabDef[] = [
  { name: 'Feed', label: 'Feed', icon: Home },
  { name: 'Pocket', label: 'Pocket', icon: Wallet },
  { name: 'Gigs', label: 'Gigs', icon: CalendarDays },
] as const;
