// Test doubles: never import these from production code.
export {
  createFakeTracker,
  FAKE_ISSUES,
  FAKE_MILESTONES,
  FAKE_PROJECTS,
  FAKE_SCOPES,
  FAKE_TRACKER_USER,
  type FakeTracker,
} from './fake.ts';
export {
  createFakeGitHub,
  FAKE_GH,
  FAKE_GITHUB_STATE,
  type FakeGhCall,
  type FakeGitHub,
  type FakeGitHubIssue,
  type FakeGitHubPullRequest,
  type FakeGitHubState,
} from './fake-github.ts';
export { createMemoryCredentialStore } from './credentials.ts';
export { createTempKeychain } from './keychain-testing.ts';
export { serveFixtures } from './fixture-server.ts';
export { recordingFetch, replayFetch, type HttpInteraction, type ReplayFetch } from './http-fixtures.ts';

/** The Linear fixtures written by scripts/record-linear.ts. Check their `source` for where they came from. */
export const RECORDED_LINEAR_FIXTURES = new URL('../fixtures/linear/recorded.json', import.meta.url);

/** `gh pr view --json` answers as a huddle's watches read them, at each stage of one pull request (`pullRequestWatchFacts`). */
export const RECORDED_GH_WATCH_FIXTURES = new URL('../fixtures/gh/pr-view-watch.json', import.meta.url);
export { watchFactsOf } from './pull-request-watch.ts';

/** `gh api` answers an intake flow's GitHub source reads, keyed by the path gh is given. */
export const RECORDED_GH_NEW_ISSUES = new URL('../fixtures/gh/new-issues.json', import.meta.url);
/** Linear answers an intake flow's Linear source reads (`{ interactions }`, for `replayFetch` or `serveFixtures`). */
export const RECORDED_LINEAR_NEW_ISSUES = new URL('../fixtures/linear/new-issues.json', import.meta.url);
export { replayGhApi } from './gh-fixtures.ts';
