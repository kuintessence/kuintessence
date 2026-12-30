-- Earlier official forks copied the payload but only indexed recipe hashes.
-- Restore a missing script digest only from a matching intact source revision.
UPDATE software_asset_revisions AS fork_revision
SET content_sha256 = original.content_sha256
FROM software_assets AS fork
JOIN software_asset_revisions AS original
  ON original.asset_id = fork.official_fork_of_asset_id
WHERE fork_revision.asset_id = fork.id
  AND fork.kind = 'sandbox-script'
  AND fork_revision.revision = 1
  AND fork_revision.content_sha256 IS NULL
  AND fork_revision.payload = original.payload
  AND original.payload->>'kind' = 'sandbox-script'
  AND original.payload->>'sha256' = original.content_sha256
  AND original.content_sha256 = encode(sha256(convert_to(original.payload->>'content', 'UTF8')), 'hex');
