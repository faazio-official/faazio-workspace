/**
 * Delivery Partner PREVIEW entry point (`deliveryPreview` flavor).
 *
 * Identical to `index.delivery.js` except that it installs the in-memory preview gateway before the
 * app (and therefore before any screen) is imported, and mounts the floating Preview rail. The
 * production entry never imports either of those modules, so no fixture reaches the production
 * bundle — `.dependency-cruiser.cjs` enforces that direction.
 *
 * @format
 */

import React from 'react';
import { AppRegistry, View } from 'react-native';
import { installPreviewGateway } from './src/features/delivery-partner/preview/previewGateway';

// Must run before DeliveryPartnerApp is evaluated: its module graph boots the auth store and the
// shift lifecycle, and both read the patched gateway/store state synchronously.
installPreviewGateway();

// Loaded after the install on purpose — a static import would hoist above installPreviewGateway().
const DeliveryPartnerApp = require('./src/DeliveryPartnerApp').default;
const { registerDeliveryHeartbeatTask } = require('./src/services/deliveryHeartbeatTask');
const { registerDeliveryCallBackgroundHandler } = require('./src/features/delivery-partner/calling/incoming');
const { PreviewScenarioRail } = require('./src/features/delivery-partner/preview/PreviewScenarioRail');

registerDeliveryHeartbeatTask();
registerDeliveryCallBackgroundHandler();

function DeliveryPartnerPreviewApp() {
  return React.createElement(
    View,
    { style: { flex: 1 } },
    React.createElement(DeliveryPartnerApp),
    React.createElement(PreviewScenarioRail),
  );
}

AppRegistry.registerComponent('main', () => DeliveryPartnerPreviewApp);
