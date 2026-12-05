import React, { memo } from 'react';
import type { Product } from '@data/types';
import AudienceGridSection from './AudienceGridSection';
import type { SectionProps } from './common';

interface ChildrensSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty rail is hidden by the screen. */
  products: Product[];
  title?: string;
  accent?: string;
}

function ChildrensSection({ title = "Children's Section", accent, ...props }: ChildrensSectionProps) {
  return (
    <AudienceGridSection
      {...props}
      title={title}
      accent={accent}
    />
  );
}


export default memo(ChildrensSection);
