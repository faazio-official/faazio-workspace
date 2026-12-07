import React, { memo } from 'react';
import type { Product } from '@data/types';
import AudienceGridSection from './AudienceGridSection';
import type { SectionProps } from './common';

interface MensSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty rail is hidden by the screen. */
  products: Product[];
}

function MensSection(props: MensSectionProps) {
  return (
    <AudienceGridSection {...props} />
  );
}


export default memo(MensSection);
