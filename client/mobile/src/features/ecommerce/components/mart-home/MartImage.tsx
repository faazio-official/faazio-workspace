import React, { memo, useState } from 'react';
import type { ImageStyle } from 'react-native';
import { sduiPosterFallbacks } from '@data/home/sdui';
import { AppImage } from '@/components/shared/AppImage';

interface MartImageProps {
  uri: string;
  style?: ImageStyle | ImageStyle[];
  contentFit?: 'cover' | 'contain' | 'fill';
  fallback?: string;
}

const DEFAULT_FALLBACK = sduiPosterFallbacks.mart;

const MartImage = memo(function MartImage({
  uri,
  style,
  contentFit = 'cover',
  fallback = DEFAULT_FALLBACK,
}: MartImageProps) {
  const [failed, setFailed] = useState(false);

  return (
    <AppImage
      source={{ uri: failed || !uri ? fallback : uri }}
      style={style}
      contentFit={contentFit}
      cachePolicy="memory-disk"
      transition={180}
      onError={() => setFailed(true)}
    />
  );
});

export default MartImage;
