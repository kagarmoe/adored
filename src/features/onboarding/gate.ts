export function shouldShowWelcome(collectionCount: number, dismissed: boolean): boolean {
  return collectionCount === 0 && !dismissed;
}
