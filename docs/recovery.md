# Recovery and checkpoints

SelfImpulse is a local-first desktop app with a long-running audit. Changes are
made in small, verified batches, and every batch must be reversible without
relying on the original working directory.

## The rule

**Never destroy the only copy of a recovery point.**

The Phase 4 audit exists because an earlier cleanup deleted a rollback snapshot
that was the only copy of the pre-change tree (finding B004). A snapshot that
can be deleted by a routine `git clean` is not a snapshot.

Consequences:

- Recovery points live **outside** the repository, under `D:\selfimpulse\audit\`.
- Each one is a new directory. The checkpoint tool refuses to overwrite an
  existing directory rather than reusing it.
- `git clean -fdx`, `Remove-Item -Recurse` and "reset to a clean tree" are not
  recovery steps and must not be pointed at `audit\`.

## Create a recovery point

Before every remediation batch:

```powershell
Set-Location D:\selfimpulse\source
node scripts/checkpoint.mjs "before C003 dependency work"
```

The tool:

1. records `HEAD`, the branch and `git status --porcelain`;
2. bundles every ref (`repo-all.bundle`) so the exact history is reachable;
3. writes `tracked-changes.patch` (staged **and** unstaged changes against HEAD);
4. copies every untracked, non-ignored file into `untracked/`;
5. writes `SHA256SUMS.txt`;
6. **re-hashes every file and compares** — a mismatch fails the run with exit 1.

A successful run ends with `verified: every file re-hashed and matched`.

To choose the destination explicitly:

```powershell
node scripts/checkpoint.mjs --out "D:\selfimpulse\audit\rollback-manual" "label"
```

## Verify a recovery point

```powershell
Set-Location D:\selfimpulse\audit\rollback-<stamp>\<label>
Get-Content SHA256SUMS.txt | ForEach-Object {
  $h,$rel = $_ -split '  ',2
  $actual = (Get-FileHash -Algorithm SHA256 $rel).Hash.ToLower()
  if ($actual -ne $h) { "MISMATCH $rel" }
}
```

Or, where `sha256sum` is available:

```bash
sha256sum -c SHA256SUMS.txt
```

## Restore a recovery point

The bundle is a full repository; the patch and the untracked tree are the
working-tree state.

```powershell
# 1. Clone the bundled history into a scratch directory.
git clone D:\selfimpulse\audit\rollback-<stamp>\<label>\repo-all.bundle restored

# 2. Check out the recorded commit.
Set-Location restored
git checkout <contents of HEAD.txt>

# 3. Apply the tracked changes.
git apply --3way ..\..\..\audit\rollback-<stamp>\<label>\tracked-changes.patch

# 4. Copy untracked files back (robocopy /merge or Copy-Item -Recurse).
```

For an in-place restore of tracked files only, `git apply` the patch from the
repository root. Untracked files must be copied from `untracked/` explicitly;
`git` does not track them.

## What is in a recovery point

| File | Meaning |
|---|---|
| `repo-all.bundle` | every ref and the full history at capture time |
| `tracked-changes.patch` | `git diff HEAD`, staged and unstaged |
| `untracked/<path>` | every untracked, non-ignored file |
| `HEAD.txt`, `branch.txt` | where the tree was |
| `git-status.txt` | the exact `git status --porcelain` |
| `label.txt`, `created.txt` | what this point was for, and when |
| `SHA256SUMS.txt` | hash of every file above |

## Current recovery points

| Point | HEAD | Created by |
|---|---|---|
| `rollback-2026-11-12\` | `b8d97e9` | Phase 0, pre-audit (48 files) |
| `rollback-phase4\` | `b8d97e9` | Phase 4 snapshot (49 files, hashed) |
| `rollback-2026-11-12T17-34-48-858Z\after-frontend-P1s` | `94e38fd` | `scripts/checkpoint.mjs` |

Recovery points are not committed to git. They are evidence, not source.