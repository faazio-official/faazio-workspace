import { create } from 'zustand';
import type { ReactNode } from 'react';
import type { NavigationProp, ParamListBase, RouteProp } from '@react-navigation/native';

/**
 * Root-level overlay stack.
 *
 * Bottom sheets used to be RN `<Modal>`s, which mount on their own Fabric surface. Creating and
 * tearing that surface down on every open/close is what drove the native `completeSurface` SIGSEGV
 * on `mqt_v_js` (RN 0.86.3), so sheets now render into this one root host instead: no extra
 * surface is ever created. Entries are ordered, so the last opened sheet paints on top.
 *
 * The navigation + route context of the screen that opened the sheet is captured with the entry, so
 * portalled children still resolve `useNavigation()` against their own navigator.
 */
export interface OverlayEntry {
  id: string;
  node: ReactNode;
  navigation: NavigationProp<ParamListBase> | undefined;
  route: RouteProp<ParamListBase> | undefined;
}

interface OverlayState {
  entries: OverlayEntry[];
  /** `node === null` removes the entry. Idempotent: an unchanged stack keeps its reference. */
  setEntry: (
    id: string,
    node: ReactNode | null,
    context?: {
      navigation?: NavigationProp<ParamListBase> | undefined;
      route?: RouteProp<ParamListBase> | undefined;
    },
  ) => void;
}

export const useOverlayStore = create<OverlayState>()((set) => ({
  entries: [],
  setEntry: (id, node, context) =>
    set((s) => {
      const index = s.entries.findIndex((e) => e.id === id);
      if (node === null) {
        if (index === -1) return s;
        return { entries: s.entries.filter((e) => e.id !== id) };
      }
      const entry: OverlayEntry = {
        id,
        node,
        navigation: context?.navigation,
        route: context?.route,
      };
      if (index === -1) return { entries: [...s.entries, entry] };
      const entries = s.entries.slice();
      entries[index] = entry;
      return { entries };
    }),
}));
