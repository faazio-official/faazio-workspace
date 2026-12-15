import React from 'react';
import { LayoutGrid, Package, Stethoscope } from 'lucide-react-native';
import { martProducts } from '@data/mart/products';
import { pharmaProducts } from '@data/pharma/products';
import type { Product, SpecialDish } from '@data/types';
import { gateway } from '@/services/api/GatewayClient';
import { withActiveDiscounts } from '@/services/pricing';
import { parentRamp } from '@/theme/brandTokens';
import SearchMartProductCard from '@/features/ecommerce/components/SearchMartProductCard';
import SearchPharmaProductCard from '@/features/pharma/components/SearchPharmaProductCard';
import SearchDishRow from '@/features/food/components/SearchDishRow';
import { buildProductSuggestions } from '../suggestions';
import { storeDistanceKm } from '../storeDistance';
import type { ActiveFacets, SearchScreenConfig } from '../types';

/**
 * Home is the sanctioned cross-sub-app consumer, so the Hub search aggregates
 * across Mart (which now includes the former grocery catalog) and Pharma. Each
 * toggle slice searches its own dataset with a shared attribute-facet predicate;
 * cards are selected by app brand.
 */

// Tamil copy is part of the match: a shopper typing a Tamil product name must find it.
const searchableText = (p: Product) => {
  const parts = [
    p.name,
    p.nameTa,
    p.category,
    p.desc,
    p.descTa,
    p.unit,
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

/**
 * A searched dish arrives Product-shaped (the gateway merges `directory.menus` rows into the result
 * list with `isDish`). The Food card needs the dish model, so the row is mapped back here — the
 * cross-app search never invents a field the dish row does not have.
 */
const dishFromProduct = (p: Product): SpecialDish => {
  const dietary = p.attributes?.['dietary'];
  const veg =
    typeof dietary === 'string'
      ? dietary === 'VEG' || dietary === 'Vegetarian'
      : p.isVeg;
  return {
    id: p.id,
    dishName: p.name,
    ...(p.nameTa ? { dishNameTa: p.nameTa } : {}),
    ...(p.descTa ? { descriptionTa: p.descTa } : {}),
    restaurant: p.shop ?? '',
    ...(p.storeId ? { restaurantId: p.storeId } : {}),
    price: p.price,
    ...(p.originalPrice !== undefined && p.originalPrice > p.price
      ? { mrp: p.originalPrice }
      : {}),
    image: p.image ?? '',
    isVeg: veg ?? true,
    description: p.desc ?? '',
    ...(p.category ? { cuisine: p.category } : {}),
    ...(p.isDish ? { isDish: true } : {}),
    ...(p.inStock === false ? { inStock: false } : {}),
  };
};

const renderCardByApp = (
  item: Product,
  onPress?: (p: Product) => void,
) => {
  switch (item.app) {
    case 'MART':
      return <SearchMartProductCard product={item} onPress={onPress} />;
    case 'PHARMA':
      return <SearchPharmaProductCard product={item} onPress={onPress} />;
    case 'FOOD':
      // A Food dish (a `directory.menus` row) renders with the wide dish row and adds from here;
      // the cross-app search never drops it as "no card for this app".
      return <SearchDishRow dish={dishFromProduct(item)} />;
    default:
      return null;
  }
};

export interface HomeSearchConfigOptions {
  onProductPress?: (product: Product) => void;
  /**
   * 25 km service radius: true when the item's selling store is inside it. Threaded in from the
   * screen's store-distance map; absent → nothing is hidden.
   */
  withinRadius?: (storeId: string | undefined) => boolean;
}

export function createHomeSearchConfig({
  onProductPress,
  withinRadius,
}: HomeSearchConfigOptions = {}): SearchScreenConfig {
  const radiusGate = withinRadius
    ? { withinRadius: (item: Product) => withinRadius(item.storeId) }
    : {};
  return {
    searchPlaceholder: 'Search food, groceries or more…',
    accentColor: parentRamp.base,
    toggles: [
      { key: 'all', label: 'All', icon: LayoutGrid },
      { key: 'mart', label: 'Mart', icon: Package },
      { key: 'pharma', label: 'Pharma', icon: Stethoscope },
    ],
    showToggles: false,
    filterChips: [],
    sortOptions: [
      { id: 'relevance', label: 'Relevance' },
      { id: 'popularity', label: 'Popularity' },
      { id: 'price-low', label: 'Price: Low to High' },
      { id: 'price-high', label: 'Price: High to Low' },
    ],
    facetSchema: [
      { key: 'type', label: 'Type', multiSelect: true },
      { key: 'brand', label: 'Brand', multiSelect: true },
    ],
    buildSuggestions: buildProductSuggestions,
    modes: {
      all: {
        key: 'all',
        data: [...martProducts, ...pharmaProducts],
        predicate,
        ...radiusGate,
        renderCard: (item) => renderCardByApp(item as Product, onProductPress),
        fetch: async (q) => withActiveDiscounts(await gateway.searchProducts(q)),
        fetchVoice: async (candidates) =>
          withActiveDiscounts(await gateway.voiceSearch(candidates)),
        sorters: {
          relevance: () => 0,
          popularity: (a, b) => {
            const x = b as Product;
            const y = a as Product;
            const rev = (p: Product) => (p as { reviews?: number }).reviews ?? p.rating;
            return rev(x) - rev(y);
          },
          'price-low': (a, b) => (a as Product).price - (b as Product).price,
          'price-high': (a, b) => (b as Product).price - (a as Product).price,
        },
        distanceOf: (item, origin) =>
          storeDistanceKm((item as Product).storeId, origin),
      },
      mart: {
        key: 'mart',
        data: martProducts,
        predicate,
        ...radiusGate,
        renderCard: (item) => renderCardByApp(item as Product, onProductPress),
        fetch: async (q) => withActiveDiscounts(await gateway.searchProducts(q, 'MART')),
        fetchVoice: async (candidates) =>
          withActiveDiscounts(await gateway.voiceSearch(candidates, 'MART')),
        sorters: {
          relevance: () => 0,
          popularity: (a, b) =>
            ((b as { reviews?: number }).reviews ?? 0) - ((a as { reviews?: number }).reviews ?? 0),
          'price-low': (a, b) => (a as Product).price - (b as Product).price,
          'price-high': (a, b) => (b as Product).price - (a as Product).price,
        },
        distanceOf: (item, origin) =>
          storeDistanceKm((item as Product).storeId, origin),
      },
      pharma: {
        key: 'pharma',
        data: pharmaProducts,
        predicate,
        ...radiusGate,
        renderCard: (item) => renderCardByApp(item as Product, onProductPress),
        fetch: (q) => gateway.searchProducts(q, 'PHARMA'),
        fetchVoice: (candidates) => gateway.voiceSearch(candidates, 'PHARMA'),
        sorters: {
          relevance: () => 0,
          popularity: (a, b) => (b as Product).rating - (a as Product).rating,
          'price-low': (a, b) => (a as Product).price - (b as Product).price,
          'price-high': (a, b) => (b as Product).price - (a as Product).price,
        },
        distanceOf: (item, origin) =>
          storeDistanceKm((item as Product).storeId, origin),
      },
    },
    keyFor: (item) => String((item as { id?: string })?.id),
  };
}
