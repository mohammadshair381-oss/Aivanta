// Line diff for comparing prompt versions (P5-05). Longest-common-subsequence over lines after
// trimming the shared prefix and suffix; very large inputs fall back to "replace everything".

export interface DiffLine {
  type: 'equal' | 'add' | 'remove';
  text: string;
}

const MAX_CELLS = 4_000_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const head: DiffLine[] = a.slice(0, start).map((text) => ({ type: 'equal', text }));
  const tail: DiffLine[] = a.slice(endA).map((text) => ({ type: 'equal', text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);

  if (midA.length * midB.length > MAX_CELLS) {
    return [
      ...head,
      ...midA.map((text): DiffLine => ({ type: 'remove', text })),
      ...midB.map((text): DiffLine => ({ type: 'add', text })),
      ...tail,
    ];
  }

  // lengths[i][j] = LCS length of midA[i..] and midB[j..]
  const rows = midA.length + 1;
  const cols = midB.length + 1;
  const lengths = new Uint32Array(rows * cols);
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      lengths[i * cols + j] =
        midA[i] === midB[j]
          ? (lengths[(i + 1) * cols + j + 1] as number) + 1
          : Math.max(lengths[(i + 1) * cols + j] as number, lengths[i * cols + j + 1] as number);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      middle.push({ type: 'equal', text: midA[i] as string });
      i += 1;
      j += 1;
    } else if ((lengths[(i + 1) * cols + j] as number) >= (lengths[i * cols + j + 1] as number)) {
      middle.push({ type: 'remove', text: midA[i] as string });
      i += 1;
    } else {
      middle.push({ type: 'add', text: midB[j] as string });
      j += 1;
    }
  }
  while (i < midA.length) middle.push({ type: 'remove', text: midA[i++] as string });
  while (j < midB.length) middle.push({ type: 'add', text: midB[j++] as string });
  return [...head, ...middle, ...tail];
}
