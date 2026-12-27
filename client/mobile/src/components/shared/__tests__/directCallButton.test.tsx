import React from 'react';
import { Alert, Clipboard, Linking } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { DirectCallButton } from '../DirectCallButton';

describe('DirectCallButton', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('opens the native dialer with the E.164 number', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await render(
      <DirectCallButton
        contact={{
          label: 'Store',
          available: true,
          phone_e164: '+91 98765-43210',
          phone_display: '+91 98765 43210',
        }}
        peerLabel="Store"
      />,
    );
    await fireEvent.press(screen.getByLabelText('Call Store at +91 98765 43210'));
    expect(openURL).toHaveBeenCalledWith('tel:+919876543210');
  });

  it('copies the number and alerts when the dialer cannot open', async () => {
    jest.useFakeTimers();
    const openURL = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no dialer'));
    const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(
      <DirectCallButton
        contact={{
          label: 'Store',
          available: true,
          phone_e164: '+919876543210',
          phone_display: '+91 98765 43210',
        }}
        peerLabel="Store"
      />,
    );
    await act(async () => {
      await fireEvent.press(screen.getByLabelText('Call Store at +91 98765 43210'));
    });
    expect(openURL).toHaveBeenCalledWith('tel:+919876543210');
    expect(copy).toHaveBeenCalledWith('+919876543210');
    expect(alert).toHaveBeenCalledWith('Dialer unavailable', '+91 98765 43210 copied to clipboard.');
  });

  it('shows an honest unavailable state when the gateway withholds the number', async () => {
    await render(
      <DirectCallButton contact={{ label: 'Store', available: false }} peerLabel="Store" />,
    );
    expect(screen.getByText('Store phone unavailable')).toBeTruthy();
  });
});
