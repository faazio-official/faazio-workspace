import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { View } from 'react-native';
import { DPStatusPill, toneForStatus } from '@/components/shared/dp';
import { DELIVERY } from '@/theme/deliveryTokens';
import { DELIVERY_TABS } from '@/delivery/tabDefs';
import { earningsShareSummary } from '@/utils/sharePayloads';
import { useCockpitColors, useCockpitTheme } from '@/delivery/theme/themeStore';
import { COCKPIT } from '@/delivery/theme/tokens';
import {
  checkCollapsingUnitLabel,
  checkStickyCtaPlacement,
  meetsTouchTarget,
  runGeometryContractChecks,
  themeContrastFailures,
} from '@/test-utils/geometryCheck';

jest.mock('../availability', () => ({ toggleDeliveryOnline: jest.fn() }));
jest.mock('../useLocationAvailability', () => ({ useLocationAvailability: () => null }));
jest.mock('@/services/api/GatewayClient', () => ({
  gateway: {
    getDeliveryPartnerMe: jest.fn(),
    getUnreadNotificationCount: jest.fn(),
    getDeliveryIncentives: jest.fn(),
    getDeliveryPartnerContent: jest.fn(),
    getDeliveryZoneBoundary: jest.fn(),
    getDeliveryBookedSlots: jest.fn(),
    updateDeliveryPreferences: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('@/delivery/useCockpitData', () => ({
  useCockpitData: () => ({
    loading: false,
    refresh: jest.fn(),
    orders: [],
    shift: null,
    rider: null,
  }),
}));
jest.mock('@/delivery/Shell', () => ({ CockpitHeader: () => null }));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useFocusEffect: (cb: () => void) => {
    const React = require('react');
    React.useEffect(cb, []);
  },
}));
jest.mock('@/services/location', () => ({
  getCoarsePosition: jest.fn().mockResolvedValue(null),
  requestLocationPermission: jest.fn(),
}));

import { Alert as RNAlert } from 'react-native';
import { gateway } from '@/services/api/GatewayClient';
import { toggleDeliveryOnline } from '../availability';
import { DeliveryHeader } from '../components/DeliveryHeader';
import { FeedScreen } from '@/delivery/screens/FeedScreen';
import { useDeliveryPartnerStore } from '@/state/deliveryPartnerStore';

describe('delivery design system', () => {
  it('anchors the brand on the parent ramp, not the old orphan hex', () => {
    expect(DELIVERY.brand).toBe('#1627E9');
    expect(DELIVERY.brandTint).toBe('#E8F1FC');
  });

  it('maps rider statuses to semantic tones', () => {
    expect(toneForStatus('ACTIVE')).toBe('success');
    expect(toneForStatus('REJECTED')).toBe('danger');
    expect(toneForStatus('PENDING_REVIEW')).toBe('warning');
    expect(toneForStatus('UNKNOWN_STATUS')).toBe('neutral');
  });

  it('renders a status pill with a sentence-case label', async () => {
    await render(<DPStatusPill status="PENDING_REVIEW" />);
    expect(screen.getByText('Pending review')).toBeTruthy();
  });

  it('exposes exactly the three cockpit destinations', () => {
    expect(DELIVERY_TABS.map((t) => t.label)).toEqual(['Feed', 'Pocket', 'Gigs']);
  });

  it('flips the cockpit palette when the dark theme toggle changes', async () => {
    function PaletteProbe() {
      const C = useCockpitColors();
      return <View testID="palette-probe" style={{ backgroundColor: C.canvas }} />;
    }
    const probeView = await render(<PaletteProbe />);
    const lightCanvas = probeView.getByTestId('palette-probe').props.style.backgroundColor;
    await act(async () => {
      useCockpitTheme.getState().setDark(true);
    });
    const darkCanvas = probeView.getByTestId('palette-probe').props.style.backgroundColor;
    expect(darkCanvas).not.toBe(lightCanvas);
    await act(async () => {
      useCockpitTheme.getState().setDark(false);
    });
    expect(probeView.getByTestId('palette-probe').props.style.backgroundColor).toBe(lightCanvas);
  });

  it('optimistically flips the header duty pill while go-online is in flight and snaps back on rejection', async () => {
    const alertSpy = jest.spyOn(RNAlert, 'alert').mockImplementation(() => undefined);
    const me = {
      fullName: 'Test Rider',
      hubZone: 'Anna Nagar',
      city: 'Chennai',
      isAvailable: false,
    };
    (gateway.getDeliveryPartnerMe as jest.Mock).mockResolvedValue(me);
    (gateway.getUnreadNotificationCount as jest.Mock).mockResolvedValue(0);
    useDeliveryPartnerStore.setState({ rider: me as never, online: false });
    let resolveToggle: (value: unknown) => void = () => undefined;
    (toggleDeliveryOnline as jest.Mock).mockReturnValue(
      new Promise((resolve) => {
        resolveToggle = resolve;
      }),
    );

    const headerView = await render(<DeliveryHeader />);
    fireEvent.press(headerView.getByLabelText('Offline. Tap to go online'));

    expect(toggleDeliveryOnline).toHaveBeenCalledWith(true);
    const optimistic = await headerView.findByLabelText('Online. Tap to go offline');
    expect(optimistic.props.accessibilityState.checked).toBe(true);
    expect(optimistic.props.accessibilityState.busy).toBe(true);

    await act(async () => {
      resolveToggle(undefined);
    });
    await waitFor(() => expect(optimistic.props.accessibilityState.busy).toBe(false));
    expect(alertSpy).not.toHaveBeenCalled();

    (toggleDeliveryOnline as jest.Mock).mockRejectedValueOnce(new Error('blocked'));
    fireEvent.press(headerView.getByLabelText('Offline. Tap to go online'));
    const rejected = await headerView.findByLabelText('Offline. Tap to go online');
    await waitFor(() => expect(rejected.props.accessibilityState.busy).toBe(false));
    expect(rejected.props.accessibilityState.checked).toBe(false);
    alertSpy.mockRestore();
  });

  it('renders Feed map-first with a collapsed draggable sheet by default', async () => {
    (gateway.getDeliveryIncentives as jest.Mock).mockResolvedValue({ rules: [] });
    (gateway.getDeliveryPartnerContent as jest.Mock).mockResolvedValue(null);
    (gateway.getDeliveryZoneBoundary as jest.Mock).mockResolvedValue(null);
    (gateway.getDeliveryBookedSlots as jest.Mock).mockResolvedValue({ slots: [] });
    useDeliveryPartnerStore.setState({ rider: null, online: false });

    const feedView = await render(React.createElement(FeedScreen as unknown as React.ComponentType, {}));
    expect(feedView.toJSON()).not.toBeNull();
    expect(feedView.getByTestId('feed-map')).toBeTruthy();
    expect(feedView.getByTestId('feed-sheet')).toBeTruthy();
    expect(feedView.getByTestId('feed-sheet-handle')).toBeTruthy();
    expect(feedView.getByText(/Swipe up for gigs/)).toBeTruthy();
  });

  it('expands the Feed sheet to reveal strictly the four video blocks', async () => {
    (gateway.getDeliveryIncentives as jest.Mock).mockResolvedValue({ rules: [] });
    (gateway.getDeliveryPartnerContent as jest.Mock).mockResolvedValue(null);
    (gateway.getDeliveryZoneBoundary as jest.Mock).mockResolvedValue(null);
    (gateway.getDeliveryBookedSlots as jest.Mock).mockResolvedValue({ slots: [] });
    useDeliveryPartnerStore.setState({ rider: null, online: false });

    const feedView = await render(React.createElement(FeedScreen as unknown as React.ComponentType, {}));
    const handle = feedView.getByTestId('feed-sheet-handle');
    expect(handle.props.accessibilityState?.expanded).toBeUndefined();
    await act(async () => {
      fireEvent(handle, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    });
    await waitFor(() => expect(feedView.getByTestId('feed-refer-earn')).toBeTruthy());
    expect(feedView.getByTestId('feed-super-gigs')).toBeTruthy();
    expect(feedView.getByTestId('feed-book-cta')).toBeTruthy();
    expect(feedView.getByText('Gig details')).toBeTruthy();
  });

  it('keeps the Earnings share summary free of rider PII', () => {
    const netPaisa = 100000;
    const orderPaisa = 80000;
    const incentivePaisa = 15000;
    const otherPaisa = 5000;
    const deductionsPaisa = 0;
    const summary = earningsShareSummary({
      period: 'week',
      anchor: '2026-12-21',
      fromDate: '2026-12-21',
      toDate: '2026-12-27',
      label: '21 Dec – 27 Dec',
      prevAnchor: '2026-12-14',
      nextAnchor: '2026-12-28',
      orderEarningPaisa: orderPaisa,
      incentivePaisa,
      otherEarningsPaisa: otherPaisa,
      deductionsPaisa,
      totalNetPaisa: netPaisa,
      buckets: [],
      kpis: { earningsPerHourPaisa: 25000, orders: 12, loginHours: 4 },
    });
    expect(summary).toContain(`Net: ₹${(netPaisa / 100).toLocaleString('en-IN')}`);
    expect(orderPaisa + incentivePaisa + otherPaisa - deductionsPaisa).toBe(netPaisa);
    // No phone numbers, rider id/token, address or bank digits may ever leave the app.
    expect(summary).not.toMatch(/[6-9]\d{9}/);
    expect(summary).not.toMatch(/rider\s*id|token|account|ifsc|phone|address/i);
    expect(summary).not.toMatch(/\d{12,}/);
  });
});

describe('Delivery geometry + light/dark theme contracts', () => {
  it('passes token contrast, grid/gutter, collapsing label, touch-target and sticky CTA checks in both themes', () => {
    const result = runGeometryContractChecks();
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checks).toBeGreaterThan(30);
  });

  it('rejects a low-contrast pair and an oversized compact unit label', () => {
    expect(themeContrastFailures('broken', { ...COCKPIT, ink: '#FFFFFE', canvas: '#FFFFFF' }).length).toBeGreaterThan(0);
    expect(checkCollapsingUnitLabel({ compact: true, labelWidth: 96, screenW: 360, stepperWidth: 96, gutter: 16 }).length).toBeGreaterThan(0);
    expect(meetsTouchTarget(47, 48)).toBe(false);
    expect(checkStickyCtaPlacement({ insideScrollView: true, height: 56 }).length).toBeGreaterThan(0);
  });
});
