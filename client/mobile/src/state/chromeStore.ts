import { create } from 'zustand';

/**
 * Chrome the screens own rather than the navigator: the floating hub tab capsule can be hidden by a
 * step that should be read edge to edge (the bag and the delivery-or-pickup step), and the tab
 * clearance hook drops to 0 with it so no screen reserves space for a bar that is not there.
 */
interface ChromeState {
  bottomNavHidden: boolean;
  setBottomNavHidden: (hidden: boolean) => void;
}

export const useChromeStore = create<ChromeState>()((set) => ({
  bottomNavHidden: false,
  setBottomNavHidden: (hidden) =>
    set((state) => (state.bottomNavHidden === hidden ? state : { bottomNavHidden: hidden })),
}));
