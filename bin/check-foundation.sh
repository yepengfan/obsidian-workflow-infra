#!/usr/bin/env bash
# CI never applies the IAM foundation; the owner applies it through the reviewed
# local SSO change set (docs/github-actions.md). Preflight reports a confirmed
# mismatch, and Plan requires a fresh match before creating change sets.
set -euo pipefail

mode=${1:-require-match}
[[ "$mode" == preflight || "$mode" == require-match ]]
model=${2:-cdk.out/ObsidianGitHubTrust.template.json}

stack=ObsidianGitHubTrust
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
if ! aws cloudformation get-template --stack-name "$stack" --template-stage Original \
  --query TemplateBody --output json > "$scratch/deployed.json"; then
  echo "Could not read the deployed ${stack} template. Check the AWS session and stack permissions (docs/github-actions.md)." >&2
  exit 1
fi

# CloudFormation can return a JSON object or a string containing the JSON.
if ! comparison=$(jq -ers --slurpfile model "$model" '
  def template:
    type == "object" and (.Resources | type == "object" and length > 0
      and all(.[]; type == "object" and (.Type | type == "string" and length > 0)));
  if length != 1 or ($model | length != 1) then error("expected one template per input") else
    (.[0] | if type == "string" then fromjson else . end) as $live |
    $model[0] as $expected |
    if ($live | template) and ($expected | template) then
      if $live == $expected then {status:"match"} else
        ($expected.Resources + $live.Resources | keys) as $ids |
        {status:"stale", changed: [$ids[] | select($expected.Resources[.] != $live.Resources[.])]}
      end
    else error("expected CloudFormation JSON templates") end
  end
' "$scratch/deployed.json" 2>/dev/null); then
  echo "Could not compare the deployed and reviewed ${stack} templates. Check the template format and synthesis (docs/github-actions.md)." >&2
  exit 1
fi

if [[ "$(jq -r '.status' <<< "$comparison")" == match ]]; then
  echo "IAM foundation: the deployed ${stack} matches this commit." >> "$GITHUB_STEP_SUMMARY"
  if [[ "$mode" == preflight ]]; then echo 'trust_status=match' >> "$GITHUB_OUTPUT"; fi
  exit 0
fi

changed=$(jq -r '.changed | if length == 0 then "template parameters, metadata or outputs" else join(", ") end' <<< "$comparison")
message="The deployed IAM foundation ${stack} differs from this commit: ${changed}."
if [[ "$mode" == preflight ]]; then
  guide="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/blob/$SOURCE_SHA/docs/github-actions.md#one-time-foundation-and-github-environment-setup"
  {
    echo '## Deployment skipped'
    echo
    echo "$message"
    echo
    echo "Follow the [reviewed foundation update procedure]($guide). Once the update is complete, re-run all jobs while this revision is current."
  } >> "$GITHUB_STEP_SUMMARY"
  echo 'trust_status=stale' >> "$GITHUB_OUTPUT"
  exit 0
fi
message="$message Follow the reviewed local SSO procedure in docs/github-actions.md, then re-run all jobs."
{ echo '## IAM foundation not applied'; echo; echo "$message"; } >> "$GITHUB_STEP_SUMMARY"
echo "$message" >&2
exit 1
