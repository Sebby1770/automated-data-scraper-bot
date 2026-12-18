# Offline recovery and retention

Use Node 22.14 or later with dependencies installed. Run the commands from the repository root on the host that owns the workspace. They make no network requests or deliveries.

## Take a snapshot

1. Stop the web app, watchers, scheduled jobs and other writers sharing the directory. Wait for in-flight deliveries to finish. An active lease in the default operations database blocks backup and pruning. The check cannot detect every writer. Files are captured one at a time.
2. Choose an existing private parent directory on encrypted storage, outside the repository. Use a fresh backup name each time. Keep the repository revision and the configuration version alongside the recovery record.
3. Create the backup and record its manifest hash in a separately protected location.

```sh
npm run workspace -- backup --data data --to ../workspace-backup-001
shasum -a 256 ../workspace-backup-001/manifest.json
npm run workspace -- verify --from ../workspace-backup-001
```

The default input is the flat `data/` directory, including every workspace and profile stored there. SQLite snapshots include committed changes in the write-ahead log. The command checks database integrity and foreign keys, parses JSON state, and records byte counts and SHA-256 hashes. It refuses symbolic links, subdirectories, unexpected files and existing destinations. Keep backups private. They can contain product evidence, reviewers’ notes and queued delivery payloads. File permissions alone do not encrypt them.

The snapshot includes local `.sqlite`, `.db`, `.json` and hash-suffixed JSON files in the selected directory. Back up external state stores, custom paths outside that directory, YAML configuration and credentials separately. Browser-local decisions in the public demo stay on that browser.

## Restore and rehearse

Compare the manifest hash to the trusted value recorded at backup time. A matching inventory alone cannot detect someone replacing both the files and their manifest. Restore only trusted backups.

```sh
shasum -a 256 ../workspace-backup-001/manifest.json
npm run workspace -- verify --from ../workspace-backup-001
npm run workspace -- restore --from ../workspace-backup-001 --to ../workspace-restored-001
```

Restore verifies the inventory, creates a new private directory and checks each copy. On any failure keep the original workspace intact and investigate the error. Use a different verified snapshot if needed.

- For a drill, inspect the restored copy offline. Compare a known review decision, active rule revision, run count and delivery receipts against the recovery record. Record elapsed time and the age of the snapshot.
- For cutover, stop every writer again. Preserve the original directory under a fresh rollback name. Move the restored directory into the configured data location and check ownership and any file overrides. Restore matching configuration and external state.
- Leave notifications disabled until the operator has reconciled pending and uncertain deliveries with provider records. An older snapshot may predate an accepted send. Start one worker first and confirm the expected state before resuming schedules.
- To roll back, stop writers, preserve any new work and move the prior directory back. Reconcile deliveries again before resuming. Never run both copies against the same destinations.

## Preview and apply retention

Take and verify a fresh backup first. Stop writers and review the applicable retention policy. These commands illustrate a 30-day window across **all** profiles and workspaces in the selected databases.

```sh
npm run workspace -- prune --data data --days 30
# Only after checking the counts and the cutoff
npm run workspace -- prune --data data --days 30 --apply
npm run workspace -- prune --data data --days 30
```

The first and last commands report eligible counts. Only `--apply` deletes records. Each invocation calculates its own UTC cutoff in 24-hour days.

- In `review.sqlite`, cases and audit events expire by creation time, including open and snoozed cases. Rule revisions and current settings remain. Backups include purchase lines and their invoice revisions. Pruning retains this purchase history even when a linked case expires. Agree on a separate retention period for purchase records and their backups before importing live orders.
- In `operations.sqlite`, old runs need a summary, no unfinished messages and no unaccepted or recent receipts. Deleting a run removes associated messages and receipts, including its request deduplication history. Do not replay expired request IDs.
- The last good timestamp and accepted row count for each source stay in `operations.sqlite` when old runs are pruned. A restored count becomes the baseline for the next volume check. Older backups may have timestamps without counts. In that case, the percentage check stays pending until a positive live run passes. Dry runs leave the baseline unchanged.
- The two databases commit separately. If interrupted, inspect the preview again before retrying. Custom database names, JSON history, remote state and existing backups need their own retention procedures. Deleting a row does not guarantee physical erasure.

Run `npx vitest run tests/maintenance.test.ts` to exercise recovery, checksum rejection, lease protection and retention with disposable data.
