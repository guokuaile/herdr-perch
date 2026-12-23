import { exec } from "herdr";

const FLAGS = ["--no-lazy-fetch", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotePath=false", "--literal-pathspecs"];
const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];
async function git(root, on, args, allowed = [0]) {
  const result = await exec("git", [...FLAGS, ...args], { cwd: root, on, timeout: 30000 });
  if (!allowed.includes(result.code)) throw new Error((result.stderr || result.stdout || "Git failed").trim());
  return result.stdout;
}
const lines = text => text.split("\0").filter(Boolean);
const toFile = (path, fresh = false) => ({ path, add: 0, del: 0, binary: false, fresh });
// How many commits the "recent" comparison folds into one.
export const RECENT = 10;
// Git's empty tree, by the length of the repository's object ids (SHA-1 or SHA-256). Git knows it without storing it.
const EMPTY_TREE = { 40: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", 64: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321" };

export async function scan(cwd, on, scope) {
  if (!["work", "recent", "branch"].includes(scope)) throw new Error("Unknown comparison");
  if (!cwd) return null;
  const top = await exec("git", [...FLAGS, "rev-parse", "--show-toplevel"], { cwd, on, timeout: 10000 });
  if (top.code !== 0) {
    if (top.code === 128 && /not a git repository|不是一个 git 仓库|不是 git 仓库/i.test(top.stderr)) return null;
    throw new Error(top.stderr.trim() || "Cannot read the Git repository");
  }
  const root = top.stdout.replace(/\r?\n$/, "");
  const head = await git(root, on, ["rev-parse", "--verify", "HEAD"], [0, 128]);
  const hasHead = Boolean(head.trim());
  let base = "HEAD", title = "Working tree", args = [], fresh = [];
  if (scope === "work") {
    if (hasHead) args = ["diff", "HEAD"];
    else base = "Empty tree";
    fresh = lines(await git(root, on, ["ls-files", ...(hasHead ? [] : ["--cached"]), "--others", "--exclude-standard", "-z"]));
  } else if (scope === "recent") {
    if (!hasHead) return { root, on, scope, base: "", title: "No commits", files: [], args: null, limited: false };
    // The last RECENT commits along the first parents, as one comparison: where a file that was
    // committed and pushed a few commits ago can still be read. A shorter history is all recent.
    const tip = head.trim();
    const chain = (await git(root, on, ["rev-list", "--first-parent", "--max-count=" + (RECENT + 1), tip])).split("\n").filter(Boolean);
    const back = chain.length - 1;
    if (back === RECENT) { base = RECENT + " commits back"; args = ["diff", chain[back], tip]; }
    else if ((await git(root, on, ["rev-parse", "--is-shallow-repository"])).trim() === "true") {
      // A shallow clone ends at a commit whose own changes are not here: compare from it and say so.
      if (!back) return { root, on, scope, base: "", title: "Shallow clone · no earlier commit to compare", files: [], args: null, limited: false };
      base = back + " commits back · shallow clone"; args = ["diff", chain[back], tip];
    } else { base = "Empty tree"; args = ["diff", EMPTY_TREE[tip.length], tip]; }
    title = "HEAD";
  } else {
    if (!hasHead) return { root, on, scope, base: "", title: "No commits", files: [], args: null, limited: false };
    let target = "";
    for (const ref of ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"]) {
      if ((await git(root, on, ["rev-parse", "--verify", ref], [0, 128])).trim()) { target = ref; break; }
    }
    if (!target) return { root, on, scope, base: "", title: "No local base branch", files: [], args: null, limited: false };
    const mergeBase = (await git(root, on, ["merge-base", target, "HEAD"], [0, 1])).trim();
    if (!mergeBase) return { root, on, scope, base: "", title: "No common ancestor", files: [], args: null, limited: false };
    const label = target === "refs/remotes/origin/HEAD"
      ? (await git(root, on, ["symbolic-ref", "--quiet", "--short", target], [0, 1])).trim() || "origin/HEAD"
      : target.replace(/^refs\/(remotes\/)?/, "");
    base = label + " (merge base)";
    title = "HEAD"; args = ["diff", mergeBase, "HEAD"];
  }
  const stat = args.length ? lines(await git(root, on, [...args, ...DIFF, "--numstat", "-z"])) : [];
  const counts = new Map();
  for (const entry of stat) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
    if (match) counts.set(match[3], { add: Number(match[1]) || 0, del: Number(match[2]) || 0, binary: match[1] === "-" });
  }
  const paths = [...new Set([...counts.keys(), ...fresh])];
  const freshSet = new Set(fresh);
  const files = paths.slice(0, 1000).map(path => ({ ...toFile(path, freshSet.has(path)), ...counts.get(path) }));
  return { root, on, scope, base, title, files, args, limited: paths.length > 1000 };
}

export async function patch(result, file) {
  if (!result || !result.files.some(f => f.path === file.path)) throw new Error("File is outside this comparison");
  const { root, on, args } = result;
  if (file.fresh) {
    if (file.path.endsWith("/")) return "";
    return git(root, on, ["diff", ...DIFF, "--no-index", "--", "/dev/null", file.path], [0, 1]);
  }
  return git(root, on, [...args, ...DIFF, "--", file.path]);
}
