import type { ReactNode } from 'react';
import { requestQuickAdd, type QuickAddInput } from '@/services/quickAdd';

export type { QuickAddInput };

/**
 * Thin screen-side handle for the one Add flow. The sheets live once at the app root
 * (`QuickAddOverlay`), so a screen only calls `request`; the service adds the line and opens the
 * item's own vendor/restaurant/medical page. `sheets` stays null for callers that used to render
 * their own copy.
 */
export function useQuickAdd(_options?: { onAdded?: (item: QuickAddInput) => void }): {
  request: (item: QuickAddInput) => Promise<void>;
  sheets: ReactNode;
} {
  return { request: requestQuickAdd, sheets: null };
}
