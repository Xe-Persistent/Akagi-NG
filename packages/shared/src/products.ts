export const PRODUCTS = [
  { id: 'pro-30', plan: 'pro', days: 30, price: 10 },
  { id: 'pro-90', plan: 'pro', days: 90, price: 27 },
  { id: 'pro-monthly', plan: 'pro', days: null, price: 10 },
  { id: 'pro-yearly', plan: 'pro', days: null, price: 100 },
  { id: 'max-30', plan: 'max', days: 30, price: 20 },
  { id: 'max-90', plan: 'max', days: 90, price: 54 },
  { id: 'max-monthly', plan: 'max', days: null, price: 20 },
  { id: 'max-yearly', plan: 'max', days: null, price: 200 },
] as const;

export type Product = (typeof PRODUCTS)[number];
export type ProductId = Product['id'];

export function getProduct(id: string): Product | undefined {
  return PRODUCTS.find((product) => product.id === id);
}

export function planLabel(plan: string): string {
  if (plan === 'max') return 'Max';
  if (plan === 'pro') return 'Pro';
  return plan || '—';
}

export function isUpgrade(current: string, target: string): boolean {
  return current === 'pro' && target === 'max';
}

export function isDowngrade(current: string, target: string): boolean {
  return isUpgrade(target, current);
}

export function canStackOnto(current: string, target: string): boolean {
  return (current !== '' && current === target) || isUpgrade(current, target);
}
