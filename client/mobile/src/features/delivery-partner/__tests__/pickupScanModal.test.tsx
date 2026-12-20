import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { PickupOtpSheet } from '../screens/PickupOtpSheet';

// 0194 replaced the seller QR scan with a 4-digit pickup OTP. The file keeps its original path;
// the scanner it used to mount (react-native-vision-camera) is no longer part of this flow.
describe('PickupOtpSheet (Workflow 3 — seller pickup OTP)', () => {
  it('hands the code over exactly once when verified', async () => {
    const onSubmit = jest.fn();
    await render(<PickupOtpSheet visible onClose={jest.fn()} onSubmit={onSubmit} />);

    const field = screen.getByPlaceholderText('0000');
    await fireEvent.changeText(field, '1a2b3c4d5');
    await fireEvent.press(screen.getByRole('checkbox'));
    await fireEvent.press(screen.getByText('Verify & pick up'));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('1234');
  });

  it('surfaces a rejected code inline and stays open', async () => {
    const onClose = jest.fn();
    await render(
      <PickupOtpSheet
        visible
        error="That pickup code is not correct."
        onClose={onClose}
        onSubmit={jest.fn()}
      />,
    );
    expect(screen.getByText('That pickup code is not correct.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes via Cancel', async () => {
    const onClose = jest.fn();
    await render(<PickupOtpSheet visible onClose={onClose} onSubmit={jest.fn()} />);
    await fireEvent.press(screen.getByText('Cancel'));
    expect(onClose).toHaveBeenCalled();
  });
});
