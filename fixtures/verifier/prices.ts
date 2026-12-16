export interface Price { id: string; value: number }

async function fetchPrice(id: string): Promise<Price> {
  const res = await fetch(`https://api.example.com/prices/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`price ${id}: HTTP ${res.status}`);
  return (await res.json()) as Price;
}

export function meanPrice(prices: number[]): number {
  if (prices.length === 0) return 0;
  const sum = prices.reduce((a, b) => a + b, 0);
  return sum / prices.length;
}

export function maxPrice(prices: number[]): number {
  let best = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < prices.length; i += 1) {
    if (prices[i]! > best) best = prices[i]!;
  }
  return best;
}

export function loadPrices(ids: string[]): Promise<Price[]> {
  return Promise.all(ids.map(fetchPrice));
}

export function perDay(total: number, days: number): number {
  return total / days;
}

export function longest(names: string[]): number {
  let n = 0;
  for (let i = 0; i <= names.length; i += 1) n = Math.max(n, names[i]!.length);
  return n;
}
