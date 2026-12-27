import type { MapStyleElement } from 'react-native-maps';

/**
 * Inline Google Maps styling for the cockpit map. `customMapStyle` works without a cloud
 * `googleMapId`, so the light and dark palettes ship in the JS bundle. The styles keep roads and
 * labels quiet so the rider puck, store pin and route polyline stay the highest-contrast elements.
 */
export const LIGHT_MAP_STYLE: MapStyleElement[] = [
  { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#8A94A6' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#F1F3F6' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#E2E7EF' }] },
  { featureType: 'landscape', elementType: 'geometry', stylers: [{ color: '#F3F4F6' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#D7E4FA' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#8FB0E0' }] },
];

export const DARK_MAP_STYLE: MapStyleElement[] = [
  { elementType: 'geometry', stylers: [{ color: '#1C1F26' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#9AA3B2' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1C1F26' }] },
  { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2A2F3A' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#7C8698' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#3A4152' }] },
  { featureType: 'landscape', elementType: 'geometry', stylers: [{ color: '#20242C' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#1B2A3D' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#4E6A8C' }] },
];
