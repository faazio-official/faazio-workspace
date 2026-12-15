import React from 'react';
import { Stethoscope } from 'lucide-react-native';
import { pharmaProducts } from '@data/pharma/products';
import type { Product } from '@data/types';
import { gateway } from '@/services/api/GatewayClient';
import SearchPharmaProductCard from '@/features/pharma/components/SearchPharmaProductCard';
import { buildProductSuggestions } from '../suggestions';
import { storeDistanceKm } from '../storeDistance';
import type { ActiveFacets, SearchScreenConfig } from '../types';
import { brandRamp } from '@/theme/brandTokens';

// Tamil copy is part of the match: a shopper typing a Tamil product name must find it.
const searchableText = (p: Product) => {
  const parts = [
    p.name,
    p.nameTa,
    p.category,
    p.desc,
    p.descTa,
    ...Object.values(p.attributes ?? {}).flatMap((v) =>
      Array.isArray(v) ? v : [String(v)],
    ),
  ];
  return parts.join(' ').toLowerCase();
};

const matchesFacets = (p: Product, activeFacets: ActiveFacets) =>
  Object.entries(activeFacets).every(([key, selected]) => {
    if (!selected || selected.length === 0) return true;
    const attr = p.attributes?.[key];
    if (attr === undefined || attr === null) return false;
    const values = Array.isArray(attr) ? attr.map(String) : [String(attr)];
    return values.some((v) => selected.includes(v));
  });

const predicate = (p: Product, query: string, _chipIds: string[], activeFacets: ActiveFacets) => {
  const q = query.trim().toLowerCase();
  if (q && !searchableText(p).includes(q)) return false;
  if (!matchesFacets(p, activeFacets)) return false;
  return true;
};

export interface PharmaSearchConfigOptions {
  onProductPress?: (product: Product) => void;
  /**
   * 25 km service radius: true when the product's selling store is inside it. Threaded in from the
   * screen's store-distance map; absent → nothing is hidden.
   */
  withinRadius?: (storeId: string | undefined) => boolean;
}

export function createPharmaSearchConfig({
  onProductPress,
  withinRadius,
}: PharmaSearchConfigOptions = {}): SearchScreenConfig {
  return {
    searchPlaceholder: 'Search medicines…',
    accentColor: brandRamp.PHARMA.deep,
    toggles: [{ key: 'products', label: 'Medicines', icon: Stethoscope }],
    showToggles: false,
    filterChips: [],
    sortOptions: [
      { id: 'relevance', label: 'Relevance' },
      { id: 'popularity', label: 'Popularity' },
      { id: 'price-low', label: 'Price: Low to High' },
      { id: 'price-high', label: 'Price: High to Low' },
      { id: 'newest', label: 'Newest' },
    ],
    facetSchema: [
      { key: 'form', label: 'Form', multiSelect: true },
      { key: 'prescription', label: 'Availability', multiSelect: true },
    ],
    buildSuggestions: buildProductSuggestions,
    modes: {
      products: {
        key: 'products',
        data: pharmaProducts,
        predicate,
        ...(withinRadius
          ? { withinRadius: (item: Product) => withinRadius(item.storeId) }
          : {}),
        renderCard: (item) => (
          <SearchPharmaProductCard product={item as Product} onPress={onProductPress} />
        ),
        fetch: (q) => gateway.searchProducts(q, 'PHARMA'),
        fetchVoice: (candidates) => gateway.voiceSearch(candidates, 'PHARMA'),
        sorters: {
          relevance: () => 0,
          popularity: (a, b) => (b as Product).rating - (a as Product).rating,
          'price-low': (a, b) => (a as Product).price - (b as Product).price,
          'price-high': (a, b) => (b as Product).price - (a as Product).price,
          newest: () => 0,
        },
        distanceOf: (item, origin) =>
          storeDistanceKm((item as Product).storeId, origin),
      },
    },
    keyFor: (item) => String((item as { id?: string })?.id),
  };
}
