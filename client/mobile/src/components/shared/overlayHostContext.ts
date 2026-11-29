import { createContext, useContext, type ReactNode } from 'react';
import type { NavigationProp, ParamListBase, RouteProp } from '@react-navigation/native';

export interface OverlayMountContext {
  navigation?: NavigationProp<ParamListBase> | undefined;
  route?: RouteProp<ParamListBase> | undefined;
}

/**
 * How a surface hands its node to the root `OverlayHost`.
 *
 * `null` means **no host is mounted** (unit tests, or a surface rendered outside an app root). The
 * surface then renders its node inline, so nothing silently disappears.
 */
export type OverlayMount = (id: string, node: ReactNode | null, context?: OverlayMountContext) => void;

export const OverlayHostContext = createContext<OverlayMount | null>(null);

/** The host's mount function, or `null` when this tree has no `OverlayHost`. */
export function useOverlayMount(): OverlayMount | null {
  return useContext(OverlayHostContext);
}
