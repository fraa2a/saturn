// oxlint-disable effecttsgo/node-builtin-import -- throwaway git repositories on the real file system.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { guardToolCall, registerGuardThread } from "./guard.ts";
import { evaluate, makeCall, type GuardContext } from "./policy.ts";

const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "saturn-guard-"));
// The repositories sit in the real temporary folder, so the policy is given a scratch one of its own.
const scratch = NodePath.join(base, "scratch");

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", [...args], { cwd, stdio: "pipe" });

/** A repository on main with one commit. */
function makeRepo(name: string): string {
  const root = NodePath.join(base, name);
  NodeFS.mkdirSync(root);
  git(root, "init", "-b", "main");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "test");
  NodeFS.writeFileSync(NodePath.join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-m", "init");
  return root;
}

async function decide(subject: string, cwd: string, context: Partial<GuardContext> = {}) {
  const rule = await evaluate(makeCall({ tool: "Bash", subject, cwd, scratch, ...context }));
  return rule ? `${rule.tier} ${rule.id}` : "allow";
}

let repo: string;

beforeAll(() => {
  NodeFS.mkdirSync(scratch);
  repo = makeRepo("repo");
});
afterAll(() => NodeFS.rmSync(base, { recursive: true, force: true }));

describe("policy", () => {
  it.each([
    ["rm -rf ../other", "block delete-outside-project"],
    ["rm -rf ~", "block delete-outside-project"],
    ["Remove-Item -Recurse -Force C:\\Windows", "block delete-outside-project"],
    ["rm -rf .", "block delete-outside-project"],
    ["rm -rf $TMPDIR", "block delete-outside-project"],
    [
      '"C:\\\\WINDOWS\\\\powershell.exe" -Command "Remove-Item -Recurse \'../other\'"',
      "block delete-outside-project",
    ],
    ["rm -rf build", "confirm delete-inside-project"],
    ["Remove-Item -Recurse -Force .\\dist", "confirm delete-inside-project"],
    ["rm --recursive build", "confirm delete-inside-project"],
    ["Remove-Item -r build", "confirm delete-inside-project"],
    ["rm -rf $TMPDIR/probe build", "confirm delete-inside-project"],
    ["bash -lc 'rm -rf build'", "confirm delete-inside-project"],
    ["rm a.txt", "allow"],
    ["rm -Force a.txt", "allow"],
    ["git rm -r docs", "allow"],
    ["docker run --rm -it image", "allow"],
    ["rm -rf $TMPDIR/probe", "allow"],
  ])("delete: %s", async (command, expected) => {
    expect(await decide(command, repo)).toBe(expected);
  });

  it.each([
    ['git commit -m "Stop rm -rf from running; git push later"', "allow"],
    ["git commit -m \"$(cat <<'EOF'\nfix: don't rm -rf\n\ngit push stays held\nEOF\n)\"", "allow"],
    ['agentmesh plan note "it\'s done; rm -rf dist needs git push"', "allow"],
    ["git stash push -m wip", "allow"],
    ["git status && node -e 'list.push(1)'", "allow"],
    ['git commit -m "x" && git push', "confirm push"],
    ["git -C ../x --no-pager push", "confirm push"],
    ['git commit -m "x"\nrm -rf build', "confirm delete-inside-project"],
    ['git commit -m "$(rm -rf build)"', "confirm delete-inside-project"],
    ["agentmesh plan note x; bash <<'EOF'\nrm -rf build\nEOF", "confirm delete-inside-project"],
  ])("prose: %s", async (command, expected) => {
    expect(await decide(command, repo)).toBe(expected);
  });

  it.each([
    ["git push --force origin main", "block force-push-protected"],
    ["git push origin +main", "block force-push-protected"],
    ["git push -f", "block force-push-protected"],
    ["git push --force origin feat/x", "confirm push"],
    ["git reset --hard HEAD~1", "confirm reset-hard-clean"],
    ["git restore --staged .", "allow"],
    ["git merge-base main HEAD", "allow"],
    ["git merge feat/x", "confirm merge-protected"],
    ["git checkout -b feat/y && git merge feat/x", "allow"],
    ["gh pr create --fill", "confirm pull-request"],
    ["git branch -D old", "confirm delete-branch-or-worktree"],
    ["diskpart", "block disk-operations"],
    ["cat ~/.codex/auth.json", "block credential-files-shell"],
    ["ssh -i ~/.ssh/id_ed25519 host", "allow"],
    ["cat ~/.ssh/id_ed25519.pub", "allow"],
    ["npm install -g typescript", "confirm global-packages"],
    ["npm install typescript", "allow"],
    ["git config --global core.excludesFile x", "confirm agent-or-git-config-shell"],
    ["git config --global --get user.name", "allow"],
    ["npx prisma migrate deploy", "confirm database-migrations"],
    // Dropped from AgentMesh's policy: its brain, uninstall and sandbox rules.
    ["agentmesh uninstall", "allow"],
    ["claude --dangerously-skip-permissions -p hi", "allow"],
  ])("command: %s", async (command, expected) => {
    expect(await decide(command, repo)).toBe(expected);
  });

  it("asks before discarding uncommitted changes", async () => {
    const dirty = makeRepo("dirty");
    NodeFS.writeFileSync(NodePath.join(dirty, "a.txt"), "changed\n");
    for (const command of [
      "git reset --hard HEAD~1",
      "git clean -fdx",
      "git checkout -- .; ls",
      "git restore .",
    ]) {
      expect(await decide(command, dirty), command).toBe("confirm discard-unsaved-work");
    }
  });

  it("keeps the project root when the shell has moved", async () => {
    expect(await decide("rm -rf notes", base, { projectDir: repo })).toBe(
      "block delete-outside-project",
    );
  });

  it("holds reviewers to reading and workers to their worktree", async () => {
    const worktree = NodePath.join(repo, ".wt", "task");
    const file = (path: string, context: Partial<GuardContext>, cwd = repo) =>
      decide(path, cwd, { tool: "Edit", ...context });
    expect(await file(NodePath.join(repo, "a.txt"), { role: "reviewer" })).toBe(
      "block reviewer-read-only",
    );
    expect(await decide("git commit -m x", repo, { role: "reviewer" })).toBe(
      "block reviewer-no-git-writes",
    );
    const worker = { role: "worker", worktree } as const;
    expect(await file(NodePath.join(repo, "a.txt"), worker)).toBe("block worker-outside-worktree");
    expect(await file(NodePath.join(worktree, "a.txt"), worker, worktree)).toBe("allow");
    expect(await file(NodePath.join(scratch, "probe.py"), worker)).toBe("allow");
    expect(await decide("git push origin feat/x", repo, worker)).toBe("confirm push");
  });

  it("asks before changing agent configuration", async () => {
    const path = NodePath.join(NodeOS.homedir(), ".claude", "settings.json");
    expect(await decide(path, repo, { tool: "Edit" })).toBe("confirm agent-or-git-config-files");
    const credentials = NodePath.join(NodeOS.homedir(), ".claude", ".credentials.json");
    expect(await decide(credentials, repo, { tool: "Read" })).toBe("block credential-files-tools");
  });

  it.runIf(HostProcess.Platform.defaultValue() === "win32")("reads Git Bash paths", async () => {
    const posix = `/${repo[0]!.toLowerCase()}${repo.slice(2).replaceAll("\\", "/")}`;
    expect(await decide(`rm -rf ${posix}/build`, repo)).toBe("confirm delete-inside-project");
    expect(await decide(`rm -rf ${posix}`, repo)).toBe("block delete-outside-project");
    expect(await decide("rm -rf /tmp/probe", repo)).toBe("allow");
  });

  it("lets workers delete only what git never saved in their worktree", async () => {
    const main = makeRepo("workers");
    const worktree = NodePath.join(main, ".wt", "piece");
    git(main, "worktree", "add", "-q", "-b", "piece", worktree);
    NodeFS.mkdirSync(NodePath.join(worktree, "Src"));
    NodeFS.writeFileSync(NodePath.join(worktree, "Src", "kept.txt"), "saved");
    git(worktree, "add", ".");
    const here = worktree.replaceAll("\\", "/");
    const verdict = (command: string, folder = worktree) =>
      decide(command, folder, { role: "worker", worktree: folder });

    for (const command of [
      "rm -rf dist node_modules",
      "rm -rf ./dist && npm run build",
      `cd ${here} && rm -rf dist`,
      `rm -rf ${here}/dist`,
      "Remove-Item -Recurse -Force .\\dist",
    ]) {
      expect(await verdict(command), command).toBe("allow");
    }
    // Saved files in any spelling, everything at once, git's folder, and targets not spelled out.
    for (const command of [
      "rm -rf Src",
      "rm -rf src",
      "rm -rf dist Src",
      "rm -rf *",
      "rm -rf .git",
      "rm -rf {dist,Src}",
      "rm -rf $OUT dist",
      "cd Src && rm -rf dist",
      "rm -rf dist; ls | xargs rm -rf",
      "rm -rf dist && find . -name x -exec rm -rf {} +",
    ]) {
      expect(await verdict(command), command).not.toBe("allow");
    }
    expect(await verdict("rm -rf dist", main), "the user's own checkout").toBe(
      "confirm delete-inside-project",
    );
  });
});

describe("guard", () => {
  const run = (command: string, threadId = "thread-a") =>
    guardToolCall({ threadId, cwd: repo, toolName: "Bash", toolInput: { command } });
  const tokenOf = (reason: string | undefined) =>
    /saturn-guard-ack ([0-9a-f]{8})/.exec(reason!)![1]!;

  it("lets a confirmed action run once", async () => {
    const token = tokenOf(await run("git push origin feat/x"));
    expect(await run(`echo saturn-guard-ack ${token} "short"`)).toContain("at least");
    expect(await run(`echo saturn-guard-ack ${token} "the branch is ready"`, "thread-b")).toContain(
      "unknown",
    );
    expect(await run("git push origin feat/x")).toContain(token);
    expect(await run(`echo saturn-guard-ack ${token} "the branch is ready"`)).toBeUndefined();
    expect(await run("git push origin feat/y")).toContain("think twice");
    expect(await run("git push origin feat/x")).toBeUndefined();
    expect(await run("git push origin feat/x")).toContain("think twice");
  });

  it("does not let a confirmation carry another command", async () => {
    expect(await run('echo saturn-guard-ack 00000000 "why" && git push')).toContain("on its own");
    expect(await run("echo saturn-guard-ack 00000000 'x & del /s /q .'")).toContain("on its own");
  });

  it("reads the files of a Codex patch", async () => {
    registerGuardThread({
      threadId: "reviewer",
      thread: {
        runtimeMode: "approval-required",
        worktreePath: null,
        lineage: { relationshipToParent: "subagent" },
      },
      root: {
        runtimeMode: "full-access",
        worktreePath: null,
        lineage: { relationshipToParent: null },
      },
      cwd: repo,
      extraRoots: undefined,
    });
    const patch = "*** Begin Patch\n*** Update File: a.txt\n@@\n-a\n+b\n*** End Patch";
    const reason = await guardToolCall({
      threadId: "reviewer",
      cwd: repo,
      toolName: "apply_patch",
      toolInput: { command: patch },
    });
    expect(reason).toContain("reviewer-read-only");
  });
});
