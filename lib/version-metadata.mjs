export const SOURCE_SHA_PATTERN = /^[0-9a-f]{40}$/i;
export const RELEASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function validateReleaseMetadata(metadata) {
  if (!['staging', 'formal'].includes(metadata.environment)) throw new Error('Release ENVIRONMENT must be staging or formal');
  if (metadata.releaseStatus === 'candidate') {
    if (metadata.environment !== 'staging' || metadata.sourceKind !== 'worktree-candidate' || metadata.sourceGitSha !== null || !SOURCE_SHA_PATTERN.test(metadata.baseGitSha ?? '') || typeof metadata.sourceDirty !== 'boolean') throw new Error('Candidate must be explicit staging source, never a formal Git commit');
  } else {
    if (!SOURCE_SHA_PATTERN.test(metadata.sourceGitSha ?? '')) throw new Error('SOURCE_GIT_SHA must be a full 40-character Git SHA');
    if (metadata.sourceDirty !== false || metadata.sourceKind !== 'git-commit') throw new Error('Released artifact must be a clean Git commit');
  }
  if (!/^[0-9a-f]{64}$/.test(metadata.sourceSha256 ?? '') || metadata.buildSha !== metadata.sourceSha256) throw new Error('Build identity must equal verified source SHA-256');
  if (!RELEASE_ID_PATTERN.test(metadata.releaseId ?? '') || SOURCE_SHA_PATTERN.test(metadata.releaseId)) throw new Error('RELEASE_ID must be an independent release identifier, not a Git SHA');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(metadata.buildTime ?? '') || !Number.isFinite(Date.parse(metadata.buildTime))) throw new Error('BUILD_TIME must be the actual ISO UTC build time');
  return metadata;
}

export function versionPayload(metadata) {
  if (metadata.environment === 'development' && metadata.releaseStatus === 'unreleased') {
    if (!/^[0-9a-f]{64}$/.test(metadata.sourceSha256 ?? '') || metadata.buildSha !== metadata.sourceSha256) throw new Error('Missing development source SHA-256');
    return { ...metadata, sourceGitSha: null };
  }
  validateReleaseMetadata(metadata);
  return { sourceGitSha: metadata.sourceGitSha, baseGitSha: metadata.baseGitSha ?? null,
    sourceKind: metadata.sourceKind ?? 'git-commit', sourceDirty: metadata.sourceDirty ?? false,
    sourceSha256: metadata.sourceSha256, buildTime: metadata.buildTime, environment: metadata.environment,
    releaseId: metadata.releaseId, buildSha: metadata.buildSha, releaseStatus: metadata.releaseStatus === 'candidate' ? 'candidate' : 'released' };
}
