import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { PickupOtpSheet } from '../screens/PickupOtpSheet';

describe('PickupOtpSheet (Workflow 3 — seller pickup OTP)', () => {
  it('submits the 4-digit code once it is complete', async () => {
    const onSubmit = jest.fn();
    await render(<PickupOtpSheet visible onClose={jest.fn()} onSubmit={onSubmit} />);

    const field = screen.getByPlaceholderText('0000');
    await fireEvent.changeText(field, '1a2b3c4d5');
    await fireEvent.press(screen.getByRole('checkbox'));
    await fireEvent.press(screen.getByText('Verify & pick up'));

    expect(onSubmit).toHaveBeenCalledWith('1234');
  });

  it('surfaces the server error without leaving the sheet', async () => {
    await render(
      <PickupOtpSheet visible error="That pickup code is not correct." onClose={jest.fn()} onSubmit={jest.fn()} />,
    );
    expect(screen.getByText('That pickup code is not correct.')).toBeTruthy();
  });

  it('closes via Cancel', async () => {
    const onClose = jest.fn();
    await render(<PickupOtpSheet visible onClose={onClose} onSubmit={jest.fn()} />);
    await fireEvent.press(screen.getByText('Cancel'));
    expect(onClose).toHaveBeenCalled();
  });
});
