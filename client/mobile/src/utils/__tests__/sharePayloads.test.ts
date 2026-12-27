import type { DeliveryEarnings } from '@/services/api/GatewayClient';
import { earningsShareSummary, productShareMessage, referralShareMessage } from '../sharePayloads';

describe('sharePayloads', () => {
  it('formats the product share message with the Indian price grouping', () => {
    expect(productShareMessage('Paneer Butter Masala', 249)).toBe('Paneer Butter Masala — ₹249 on Faazio');
    expect(productShareMessage('Thali', 1299)).toBe('Thali — ₹1,299 on Faazio');
  });

  it('formats the referral share message', () => {
    expect(referralShareMessage('FAZIA123', 50)).toBe(
      'Join me on Faazio — use my code FAZIA123 and we both earn 50 coins after your first delivered order.',
    );
  });

  it('formats the rider earnings summary from paisa values', () => {
    const data = {
      period: 'week',
      label: 'This week',
      fromDate: '2026-12-18',
      toDate: '2026-12-24',
      totalNetPaisa: 123456,
      orderEarningPaisa: 100000,
      incentivePaisa: 20000,
      otherEarningsPaisa: 5000,
      deductionsPaisa: 1544,
      kpis: { orders: 12, loginHours: 390 },
    } as unknown as DeliveryEarnings;

    expect(earningsShareSummary(data)).toBe(
      [
        'Faazio Partner earnings (week)',
        'Period: This week (2026-12-18 to 2026-12-24), IST',
        'Net: ₹1,234.56',
        'Order earning: ₹1,000',
        'Incentive: ₹200',
        'Other earnings: ₹50',
        'Deductions: ₹15.44',
        'Orders: 12 · Login: 06:30 hrs',
      ].join('\n'),
    );
  });

  it('keeps rider phone, address, rider id and bank details out of the earnings share payload', () => {
    const data = {
      period: 'week',
      label: 'This week',
      fromDate: '2026-12-18',
      toDate: '2026-12-24',
      totalNetPaisa: 123456,
      orderEarningPaisa: 100000,
      incentivePaisa: 20000,
      otherEarningsPaisa: 5000,
      deductionsPaisa: 1544,
      kpis: { orders: 12, loginHours: 390 },
      riderId: 'RIDER-SECRET-42',
      phone: '9876543210',
      address: '12 Secret Street, Chennai',
      accountNumber: '123456789012',
    } as unknown as DeliveryEarnings;

    const text = earningsShareSummary(data);
    expect(text).not.toContain('9876543210');
    expect(text).not.toContain('12 Secret Street');
    expect(text).not.toContain('RIDER-SECRET-42');
    expect(text).not.toContain('123456789012');
    expect(text).not.toMatch(/\+?91\d{10}|\b\d{10}\b|@/);
  });
});
