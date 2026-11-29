import React, { memo, useState } from 'react';
import type { ImageStyle } from 'react-native';
import { sduiPosterFallbacks } from '@data/home/sdui';
import { AppImage } from '@/components/shared/AppImage';

interface PharmaImageProps {
  uri: string;
  style?: ImageStyle | ImageStyle[];
  contentFit?: 'cover' | 'contain' | 'fill';
  fallback?: string;
}

const DEFAULT_FALLBACK = sduiPosterFallbacks.pharma;

const PharmaImage = memo(function PharmaImage({
  uri,
  style,
  contentFit = 'cover',
  fallback = DEFAULT_FALLBACK,
}: PharmaImageProps) {
  const [failed, setFailed] = useState(false);

  return (
    <AppImage
      source={{ uri: failed ? fallback : uri }}
      style={style}
      contentFit={contentFit}
      cachePolicy="memory-disk"
      transition={180}
      onError={() => setFailed(true)}
    />
  );
});

export default PharmaImage;
