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

export async function scan(cwd, on, scope, pick) {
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
  let base = "HEAD", title = "Working tree", args = [], fresh = [], extra = {};
  if (scope === "work") {
    if (hasHead) args = ["diff", "HEAD"];
    else base = "Empty tree";
    fresh = lines(await git(root, on, ["ls-files", ...(hasHead ? [] : ["--cached"]), "--others", "--exclude-standard", "-z"]));
  } else if (scope === "recent") {
    if (!hasHead) return { root, on, scope, base: "", title: "No commits", files: [], args: null, limited: false, commits: [], pick: null };
    // The last RECENT commits along the first parents: together as one comparison, or one of them on
    // its own. This is where a file committed and pushed a few commits ago can still be read.
    const tip = head.trim();
    const chain = (await git(root, on, ["rev-list", "--first-parent", "--max-count=" + (RECENT + 1), tip])).split("\n").filter(Boolean);
    // A shallow clone ends at a commit whose own changes are not here: it is a base, not one of the commits.
    const shallow = chain.length <= RECENT && (await git(root, on, ["rev-parse", "--is-shallow-repository"])).trim() === "true";
    const count = chain.length > RECENT ? RECENT : shallow ? chain.length - 1 : chain.length;
    if (!count) return { root, on, scope, base: "", title: "Shallow clone · no earlier commit to compare", files: [], args: null, limited: false, commits: [], pick: null };
    const commits = lines(await git(root, on, ["log", "--first-parent", "--no-show-signature", "--max-count=" + count, "-z", "--format=%H%x1f%ct%x1f%s", tip]))
      .map(entry => { const [hash, time, subject] = entry.split("\x1f"); return { hash, time: Number(time), subject }; });
    const at = chain.indexOf(pick), one = at >= 0 && at < count;
    // Past the first commit of a history there is nothing: compare with the empty tree.
    const from = one ? chain[at + 1] : chain[count];
    base = !from ? "Empty tree" : one ? "Before " + pick.slice(0, 7) : count + " commits back" + (shallow ? " · shallow clone" : "");
    title = one ? pick.slice(0, 7) : "HEAD";
    args = ["diff", from ?? EMPTY_TREE[tip.length], one ? pick : tip];
    extra = { commits, pick: one ? pick : null };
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
  return { root, on, scope, base, title, files, args, limited: paths.length > 1000, ...extra };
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
