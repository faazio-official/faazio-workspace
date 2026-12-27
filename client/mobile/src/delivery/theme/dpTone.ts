import type { DpTone } from '@/theme/deliveryTokens';
import type { CockpitPalette } from './tokens';

export const toneFg = (C: CockpitPalette, tone: DpTone) => {
  switch (tone) {
    case 'success':
      return C.success;
    case 'warning':
      return C.warningInk;
    case 'danger':
      return C.danger;
    case 'info':
      return C.brand;
    case 'neutral':
      return C.inkMuted;
    default:
      return C.brand;
  }
};

export const toneBg = (C: CockpitPalette, tone: DpTone) => {
  switch (tone) {
    case 'success':
      return C.successSoft;
    case 'warning':
      return C.warningSoft;
    case 'danger':
      return C.dangerSoft;
    case 'neutral':
      return C.hudSoft;
    default:
      return C.brandSoft;
  }
};
