#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "$*" >&2
  exit 1
}

[[ "$(git rev-parse HEAD)" == "$SOURCE_SHA" ]] ||
  fail 'The checkout does not match the validated revision.'
main=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq '.object.sha') ||
  fail 'Could not verify the current main revision.'
[[ "$main" == "$SOURCE_SHA" ]] ||
  fail 'The validated revision is superseded. Use the deployment run for current main.'

environments=(production-plan production)
# The automatic path has no reviewer, so its main-only rule is checked too.
[[ "${DEPLOYMENT_ENVIRONMENT:-production}" == production ]] || environments+=(production-auto)
for environment in "${environments[@]}"; do
  endpoint="repos/$GITHUB_REPOSITORY/environments/$environment"
  settings=$(gh api "$endpoint") ||
    fail "Could not read the $environment deployment environment."
  branches=$(gh api "$endpoint/deployment-branch-policies?per_page=100") ||
    fail "Could not read the $environment deployment branch policy."
  # GitHub's documented response can omit type. The environment still enforces
  # the native branch or tag rule when a downstream job requests deployment.
  if ! jq -e '.deployment_branch_policy.custom_branch_policies == true' <<< "$settings" > /dev/null ||
     ! jq -e '.total_count == 1 and (.branch_policies | type == "array" and length == 1 and
       all(.[]; .name == "main" and ((has("type") | not) or .type == "branch")))' <<< "$branches" > /dev/null; then
    fail "Configure $environment to allow deployments only from the main branch (docs/github-actions.md)."
  fi
  if [[ "$environment" == production ]] && ! jq -e --arg owner "$GITHUB_REPOSITORY_OWNER" '
    any(.protection_rules[]?; .type == "required_reviewers" and any(.reviewers[]?; .type == "User" and .reviewer.login == $owner))
  ' <<< "$settings" > /dev/null; then
    fail 'Configure the repository owner as a production Required reviewer (docs/github-actions.md).'
  fi
done
