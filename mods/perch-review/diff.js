// Pair each deletion run with its additions. Hunk boundaries restart both line counters.
export function parse(text) {
  const rows = [];
  let chars = 0;
  let a, b, before = [], after = [], limited = false;
  // shortcut: cap alignment at 64k token pairs/line and 1M/patch. Use a worker for larger patches.
  let budget = 1_000_000;
  function compare(left, right) {
    const tokenize = s => s.match(/[a-zA-Z0-9_]+|\s+|.\p{M}*/gu) ?? [];
    const a = tokenize(left.text), b = tokenize(right.text);
    let i = 0, n = a.length, m = b.length;
    while (i < n && i < m && a[i] === b[i]) i++;
    while (n > i && m > i && a[n-1] === b[m-1]) { n--; m--; }
    const marks = (tokens, end) => {
      const offsets = [0];
      for (const token of tokens) offsets.push(offsets.at(-1) + token.length);
      const mask = new Uint8Array(offsets.at(-1));
      mask.fill(1, offsets[i], offsets[end]);
      return {mask, offsets};
    };
    const x = marks(a, n), y = marks(b, m);
    left.mark = x.mask;
    right.mark = y.mask;
    const stride = m-i+1, cost = (n-i+1)*stride;
    if (n === i || m === i || cost > 65536 || cost > budget) return;
    budget -= cost;
    const lengths = new Uint16Array(cost);
    for (let r=n-1; r>=i; r--) for (let c=m-1; c>=i; c--) {
      const k = (r-i)*stride + c-i;
      lengths[k] = a[r] === b[c] ? 1 + lengths[k+stride+1] : Math.max(lengths[k+stride], lengths[k+1]);
    }
    let r=i, c=i;
    while (r<n && c<m) {
      const k = (r-i)*stride + c-i;
      if (a[r] === b[c]) {
        x.mask.fill(0, x.offsets[r], x.offsets[r+1]);
        y.mask.fill(0, y.offsets[c], y.offsets[c+1]);
        r++; c++;
      } else if (lengths[k+stride] >= lengths[k+1]) r++;
      else c++;
    }
  }
  function flush() {
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      const left = before[i], right = after[i];
      if (left && right) compare(left, right);
      rows.push({left, right, edited: true});
    }
    before = []; after = [];
  }
  for (const line of text.split("\n", 6010)) {
    if (rows.length + before.length + after.length >= 3000 || chars >= 400000) { limited = true; break; }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      flush(); a = +h[1]; b = +h[2];
      rows.push({header: line.slice(0, 250)});
      continue;
    }
    if (a === undefined || !line) continue;
    if (line.startsWith("\\")) {
      const last = after.at(-1) ?? before.at(-1);
      if (last) last.text += " ↵̸";
      else { flush(); rows.push({header: line}); }
      continue;
    }
    if (line.length > 4097) limited = true;
    const value = line.slice(1,4097).replace(/\r$/, "").replace(/[^\t]*\t/g, s => s.slice(0, -1) + " ".repeat(4 - (s.length - 1) % 4));
    chars += value.length;
    if (line[0] === "-") before.push({n:a++, text:value});
    else if (line[0] === "+") after.push({n:b++, text:value});
    else if (line[0] === " ") {
      flush();
      rows.push({left:{n:a++, text:value}, right:{n:b++, text:value}});
    }
  }
  flush();
  return { rows, limited };
}

function wrap(cell, columns) {
  if (!cell) return [];
  const chunks = [];
  let width = 0, index = 0, line;
  for (const token of cell.text.match(/\S+|\s+/gu) ?? []) {
    if (width && token.length <= columns && width + token.length > columns && token.trim()) line = null;
    for (const c of token) {
      const count = /[\p{Ideographic}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uff01-\uff60]/u.test(c) ? 2 : 1;
      if (!line || width + count > columns) {
        line = {n: chunks.length ? null : cell.n, runs:[""]};
        chunks.push(line);
        width = 0;
      }
      if ((line.runs.length-1) % 2 !== (cell.mark?.[index] ?? 0)) line.runs.push("");
      line.runs[line.runs.length-1] += c;
      width += count;
      index += c.length;
    }
  }
  return chunks.length ? chunks : [{n: cell.n, runs:[""]}];
}

export function display(rows, split, columns) {
  const output = [];
  function append(left, right, edited) {
    const l = wrap(left,columns), r = wrap(right,columns);
    for (let i=0; i<Math.max(l.length,r.length); i++) output.push({left:l[i],right:r[i],edited});
  }
  let added = [];
  for (const row of rows) {
    if (!split && row.edited) {
      if (row.left) append(row.left, null, true);
      if (row.right) added.push(row.right);
      continue;
    }
    for (const right of added) append(null, right, true);
    added = [];
    if (row.header) output.push(row);
    else append(split ? row.left : null, row.right, row.edited);
  }
  for (const right of added) append(null, right, true);
  return output;
}
