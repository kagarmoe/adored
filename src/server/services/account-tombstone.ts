export function accountTombstone(userId: string): string {
  return `deleted+${userId}@deleted.invalid`;
}
