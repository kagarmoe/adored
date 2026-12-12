export interface Ordered {
  id: string;
  createdAt: Date;
}

export function compareByCreatedAtThenId(a: Ordered, b: Ordered): number {
  const byTime = a.createdAt.getTime() - b.createdAt.getTime();
  if (byTime !== 0) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
