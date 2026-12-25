export interface DiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
  a?: number; // line number in old
  b?: number; // line number in new
}

/** Line-level LCS diff (sufficient for DDL-sized inputs; capped at 2,000 lines each). */
export function lineDiff(oldText: string, newText: string) {
  const a = oldText.replace(/\r\n/g, '\n').split('\n').slice(0, 2000);
  const b = newText.replace(/\r\n/g, '\n').split('\n').slice(0, 2000);
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i].trim() === b[j].trim() ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].trim() === b[j].trim()) {
      lines.push({ type: 'same', text: b[j], a: i + 1, b: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', text: a[i], a: i + 1 });
      i++;
    } else {
      lines.push({ type: 'add', text: b[j], b: j + 1 });
      j++;
    }
  }
  while (i < n) lines.push({ type: 'del', text: a[i], a: ++i });
  while (j < m) lines.push({ type: 'add', text: b[j], b: ++j });
  return { lines, stats: { added: lines.filter((l) => l.type === 'add').length, removed: lines.filter((l) => l.type === 'del').length, unchanged: lines.filter((l) => l.type === 'same').length } };
}
