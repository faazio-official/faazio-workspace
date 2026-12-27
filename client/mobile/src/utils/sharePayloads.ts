import type { DeliveryEarnings } from '@/services/api/GatewayClient';
import { formatINR, formatLoginHours } from '@/delivery/format';

const inr = (value: number) => `₹${value.toLocaleString('en-IN')}`;

export function productShareMessage(displayName: string, price: number): string {
  return `${displayName} — ${inr(price)} on Faazio`;
}

export function referralShareMessage(referralCode: string, rewardCoins: number): string {
  return `Join me on Faazio — use my code ${referralCode} and we both earn ${rewardCoins} coins after your first delivered order.`;
}

export function earningsShareSummary(data: DeliveryEarnings): string {
  return (
    `Faazio Partner earnings (${data.period})\n` +
    `Period: ${data.label} (${data.fromDate} to ${data.toDate}), IST\n` +
    `Net: ${formatINR(data.totalNetPaisa)}\n` +
    `Order earning: ${formatINR(data.orderEarningPaisa)}\n` +
    `Incentive: ${formatINR(data.incentivePaisa)}\n` +
    `Other earnings: ${formatINR(data.otherEarningsPaisa)}\n` +
    `Deductions: ${formatINR(data.deductionsPaisa)}\n` +
    `Orders: ${data.kpis.orders} · Login: ${formatLoginHours(data.kpis.loginHours)}`
  );
}
