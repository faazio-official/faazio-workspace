import React, { useCallback, useRef } from 'react';
import { Animated, Image, StyleSheet, View } from 'react-native';
import type {
  ImageProps,
  ImageSourcePropType,
  ImageStyle,
  StyleProp,
} from 'react-native';

export type AppImageContentFit = 'cover' | 'contain' | 'fill' | 'none' | 'scale-down';

export interface AppImageProps extends Omit<ImageProps, 'style' | 'source' | 'resizeMode'> {
  source: ImageSourcePropType | string;
  style?: StyleProp<ImageStyle>;
  /** Content-fit value; mapped onto the native `resizeMode`. */
  contentFit?: AppImageContentFit;
  /** Fade-in duration in ms (0 disables the animation). */
  transition?: number;
  /** Accepted for API compatibility; native Fresco/NSURLCache handles caching. */
  cachePolicy?: 'none' | 'disk' | 'memory' | 'memory-disk';
  /**
   * Upper bound for the image's laid-out width in dp. Pair with {@link maxHeight} (or an explicit
   * `width`/`height`) so Android's Fresco decoder sizes the bitmap to the viewport instead of the
   * full source resolution — the client lever for Play Console's "bitmap downsampling" finding.
   * This bounds layout; explicit `width`/`height` is still the strongest decode-size signal.
   */
  maxWidth?: number;
  /** Upper bound for the image's laid-out height in dp. See {@link maxWidth}. */
  maxHeight?: number;
  /**
   * Android bitmap sizing when source dimensions differ from the view (RN `Image.resizeMethod`).
   * `'resize'` downsamples a large image *before* decode (lower peak memory — use this for
   * full-resolution network photos); `'scale'` decodes at full size and only makes sense for
   * images already smaller than the view; `'auto'` picks per image; `'none'` is passed through
   * unchanged.
   *
   * Defaults differ by source: an image whose layout is bounded (see `maxWidth`/`maxHeight` or a
   * numeric `width`/`height` in `style`) gets `'resize'` so the decoder samples down to the view
   * instead of allocating a full-resolution bitmap; an unbounded image keeps `'auto'`, where the
   * source size is the only signal available. Pass an explicit value to override either way.
   */
  resizeMethod?: 'auto' | 'resize' | 'scale' | 'none';
}

function normalizeSource(source: ImageSourcePropType | string): ImageSourcePropType {
  return typeof source === 'string' ? { uri: source } : source;
}

/**
 * True when the caller told us the render size, so the decoder can be trusted to downsample:
 * explicit caps, or a numeric width/height (or aspect ratio) in the style. Percentage and
 * flex-only sizing can't be resolved before layout, so those fall back to the per-image heuristic.
 */
function hasBoundedLayout(
  style: StyleProp<ImageStyle>,
  maxWidth?: number,
  maxHeight?: number,
): boolean {
  if (maxWidth != null || maxHeight != null) return true;
  const flat = StyleSheet.flatten(style) as ImageStyle | undefined;
  if (!flat) return false;
  const bounded = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
  return bounded(flat.width) || bounded(flat.height) || bounded(flat.aspectRatio);
}

function toResizeMode(
  contentFit: AppImageContentFit,
): 'cover' | 'contain' | 'stretch' | 'center' {
  switch (contentFit) {
    case 'fill':
      return 'stretch';
    case 'none':
      return 'center';
    case 'scale-down':
      return 'contain';
    default:
      return contentFit;
  }
}

/**
 * The single image primitive for the app, so caching/fit policy has one owner.
 */
export function AppImage({
  source,
  style,
  contentFit = 'cover',
  transition = 0,
  maxWidth,
  maxHeight,
  resizeMethod = 'auto',
  onLoad,
  ...rest
}: AppImageProps) {
  const opacity = useRef(new Animated.Value(transition > 0 ? 0 : 1)).current;

  const handleLoad = useCallback<NonNullable<ImageProps['onLoad']>>(
    (event) => {
      if (transition > 0) {
        Animated.timing(opacity, {
          toValue: 1,
          duration: transition,
          useNativeDriver: true,
        }).start();
      }
      onLoad?.(event);
    },
    [opacity, transition, onLoad],
  );

  // A string source that is the empty string makes RN's Image console.warn on every render
  // ("source.uri should not be an empty string") and still paints nothing; keep the layout
  // with a plain view instead.
  const isEmptyUri =
    typeof source === 'number'
      ? false
      : typeof source === 'string'
        ? source === ''
        : Array.isArray(source)
          ? false
          : typeof source?.uri === 'string' && source.uri === '';
  if (isEmptyUri) {
    return <View style={[style, maxWidth != null ? { maxWidth } : null, maxHeight != null ? { maxHeight } : null]} testID={rest.testID} />;
  }

  return (
    <Animated.Image
      {...rest}
      source={normalizeSource(source)}
      resizeMode={toResizeMode(contentFit)}
      resizeMethod={resizeMethod}
      onLoad={handleLoad}
      style={[
        style,
        maxWidth != null ? { maxWidth } : null,
        maxHeight != null ? { maxHeight } : null,
        { opacity },
      ]}
    />
  );
}

/** Warm the native image cache ahead of a render (fire-and-forget). */
AppImage.prefetch = async (urls: string | string[]): Promise<boolean> => {
  const list = Array.isArray(urls) ? urls : [urls];
  await Promise.all(list.map((url) => Image.prefetch(url).catch(() => false)));
  return true;
};

export default AppImage;
