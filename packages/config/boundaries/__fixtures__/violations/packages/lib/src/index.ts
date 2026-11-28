export * from '@fx/alpha/sub';
export async function load(db: { collection(n: string): unknown }) {
  return db.collection('jobs');
}
