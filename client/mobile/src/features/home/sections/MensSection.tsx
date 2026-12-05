import React, { memo } from 'react';
import type { Product } from '@data/types';
import AudienceGridSection from './AudienceGridSection';
import type { SectionProps } from './common';

interface MensSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty rail is hidden by the screen. */
  products: Product[];
  title?: string;
  accent?: string;
}

function MensSection({ title = 'Men', accent, ...props }: MensSectionProps) {
  return (
    <AudienceGridSection
      {...props}
      title={title}
      accent={accent}
    />
  );
}


export default memo(MensSection);
