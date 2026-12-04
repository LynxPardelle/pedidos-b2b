export interface Membership {
  subject: string;
  organizationId: string;
  accountId: string;
  buyerId: string | null;
  role: 'buyer' | 'seller';
}
export interface Product { sku: string; name: string; unitPriceMinor: number }
export interface Catalog { version: string; currency: string; items: Product[] }
export interface Line { sku: string; quantity: number }
export interface Command { catalogVersion: string; lines: Line[] }
export interface PendingOrder { key: string; command: Command }
export interface Order {
  id: string;
  createdAt: string;
  currency: string;
  totalMinor: number;
  lines: (Line & { unitPriceMinor: number; subtotalMinor: number })[];
}
export type Status = 'submitted' | 'accepted' | 'partially_fulfilled' | 'fulfilled' | 'cancelled';
export interface Fulfillment {
  orderId: string;
  status: Status;
  version: number;
  lines: {sku: string; orderedQuantity: number; fulfilledQuantity: number}[];
}
export const statusNames: Record<Status, string> = {
  submitted: 'Recibido', accepted: 'Aceptado', partially_fulfilled: 'Surtido parcial',
  fulfilled: 'Surtido completo', cancelled: 'Cancelado',
};

// Format minor units without rounding large integer amounts via a floating-point division.
export function money(minor: number, currency: string) {
  if (!Number.isSafeInteger(minor) || minor < 0) return '—';
  const format = new Intl.NumberFormat('es-MX', { style: 'currency', currency, currencyDisplay: 'code' });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const divisor = 10n ** BigInt(digits);
  const units = BigInt(minor);
  return format.formatToParts(units / divisor)
    .map(part => part.type === 'fraction' ? (units % divisor).toString().padStart(digits, '0') : part.value)
    .join('');
}
