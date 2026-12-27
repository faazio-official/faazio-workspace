import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('@/services/api/GatewayClient', () => ({
  gateway: {
    getDeliveryIncentives: jest.fn(),
    updateDeliveryPreferences: jest.fn().mockResolvedValue(undefined),
  },
}));

import { gateway } from '@/services/api/GatewayClient';
import { IncentivesScreen } from '@/delivery/screens/IncentivesScreen';
import { useCockpitTheme } from '@/delivery/theme/themeStore';

const populated = {
  restricted: false,
  accruedPaisa: 17500,
  rules: [
    {
      ruleId: 'rule-daily-5',
      title: '5 orders in a day',
      metric: 'DAILY_ORDERS',
      threshold: 5,
      bonusPaisa: 5000,
      current: 3,
      achieved: false,
      accrued: false,
      validTo: '2026-12-31T18:30:00Z',
    },
    {
      ruleId: 'rule-weekly-10',
      title: 'Weekend boost',
      metric: 'WEEKLY_ORDERS',
      threshold: 10,
      bonusPaisa: 10000,
      current: 10,
      achieved: true,
      accrued: true,
    },
  ],
  history: [
    {
      incentiveId: 'inc-1',
      ruleId: 'rule-daily-5',
      title: '5 orders in a day',
      amountPaisa: 5000,
      status: 'ACCRUED',
      periodStart: '2026-12-24T18:30:00Z',
      createdAt: '2026-12-25T05:24:10Z',
    },
  ],
};

const renderScreen = () => {
  const navigation = { goBack: jest.fn(), navigate: jest.fn() };
  return {
    navigation,
    ...render(<IncentivesScreen navigation={navigation as never} route={{} as never} />),
  };
};

describe('IncentivesScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (gateway.getDeliveryIncentives as jest.Mock).mockResolvedValue(populated);
  });

  afterEach(() => {
    useCockpitTheme.setState({ dark: false, hydrated: true });
  });

  it.each([
    ['light', false],
    ['dark', true],
  ])('renders active offers, progress, validTo and history in %s theme', async (_name, dark) => {
    useCockpitTheme.setState({ dark, hydrated: true });
    renderScreen();

    await waitFor(() => expect(screen.getAllByText('5 orders in a day')).toHaveLength(2));
    expect(screen.getByText('₹175')).toBeTruthy();
    expect(screen.getByText('Complete 5 orders today')).toBeTruthy();
    expect(screen.getByText('3 / 5')).toBeTruthy();
    expect(screen.getByText(/Ends/)).toBeTruthy();
    expect(screen.getByText('Weekend boost')).toBeTruthy();
    expect(screen.getByText('Earned')).toBeTruthy();
    expect(screen.getByText(/Credited to payout/)).toBeTruthy();
    expect(screen.getAllByText('₹50')).toHaveLength(2);
  });

  it('shows the restriction notice and still lists earned history', async () => {
    useCockpitTheme.setState({ dark: true, hydrated: true });
    (gateway.getDeliveryIncentives as jest.Mock).mockResolvedValue({
      restricted: true,
      restrictedUntil: '2026-12-31T18:30:00Z',
      rules: [],
      accruedPaisa: 5000,
      history: populated.history,
    });
    renderScreen();

    await waitFor(() =>
      expect(screen.getByText('Incentives paused for your account')).toBeTruthy(),
    );
    expect(screen.getByText(/Available again from/)).toBeTruthy();
    expect(screen.getByText('No active incentive offers right now. New targets appear here as soon as the hub publishes them.')).toBeTruthy();
    expect(screen.getByText('5 orders in a day')).toBeTruthy();
  });

  it('shows the empty state when there are no offers or history', async () => {
    useCockpitTheme.setState({ dark: false, hydrated: true });
    (gateway.getDeliveryIncentives as jest.Mock).mockResolvedValue({
      restricted: false,
      rules: [],
      accruedPaisa: 0,
      history: [],
    });
    renderScreen();

    await waitFor(() => expect(screen.getByText('No active incentive offers right now. New targets appear here as soon as the hub publishes them.')).toBeTruthy());
    expect(screen.getByText('Completed incentives will appear here.')).toBeTruthy();
    expect(screen.getByText('₹0')).toBeTruthy();
  });

  it('shows a loading spinner while the request is pending', async () => {
    (gateway.getDeliveryIncentives as jest.Mock).mockReturnValue(new Promise(() => undefined));
    renderScreen();
    await waitFor(() => expect(screen.getByTestId('incentives-loading')).toBeTruthy());
  });

  it('shows an error with a working retry button', async () => {
    (gateway.getDeliveryIncentives as jest.Mock)
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce(populated);
    renderScreen();

    await waitFor(() => expect(screen.getByText('Network down')).toBeTruthy());
    fireEvent.press(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByText('Weekend boost')).toBeTruthy());
    expect(gateway.getDeliveryIncentives).toHaveBeenCalledTimes(2);
  });

  it('refreshes on pull-to-refresh', async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByText('Weekend boost')).toBeTruthy());
    const scroll = screen.getByTestId('incentives-scroll');
    await act(async () => {
      scroll.props.refreshControl.props.onRefresh();
    });
    await waitFor(() => expect(gateway.getDeliveryIncentives).toHaveBeenCalledTimes(2));
  });

  it('navigates back from the header button', async () => {
    const { navigation } = renderScreen();
    await waitFor(() => expect(screen.getByText('Weekend boost')).toBeTruthy());
    fireEvent.press(screen.getByLabelText('Go back'));
    expect(navigation.goBack).toHaveBeenCalled();
  });
});
