import React, { memo } from 'react';
import type { Product } from '@data/types';
import AudienceGridSection from './AudienceGridSection';
import type { SectionProps } from './common';

interface ChildrensSectionProps extends SectionProps {
  /** SDUI feed rows — the only source; an empty rail is hidden by the screen. */
  products: Product[];
}

function ChildrensSection(props: ChildrensSectionProps) {
  return (
    <AudienceGridSection {...props} />
  );
}


export default memo(ChildrensSection);
