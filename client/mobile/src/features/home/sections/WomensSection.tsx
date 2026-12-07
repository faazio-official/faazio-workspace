import React, { memo } from 'react';
import type { Product } from '@data/types';
import AudienceGridSection from './AudienceGridSection';
import type { SectionProps } from './common';

interface WomensSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty rail is hidden by the screen. */
  products: Product[];
}

function WomensSection(props: WomensSectionProps) {
  return (
    <AudienceGridSection {...props} />
  );
}


export default memo(WomensSection);
