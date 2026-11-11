#!/usr/bin/env bash
# Delete GitHub Actions artifacts, not GitHub Releases or source code.
# Usage: bash scripts/cleanup-actions-artifacts.sh          # preview
#        bash scripts/cleanup-actions-artifacts.sh --delete # delete all
set -euo pipefail
MODE="${1:---preview}"
if [[ "$MODE" != "--preview" && "$MODE" != "--delete" ]]; then
  echo "Usage: bash $0 [--preview|--delete]" >&2; exit 2
fi
command -v gh >/dev/null || { echo "Install GitHub CLI (gh) first." >&2; exit 1; }
gh auth status >/dev/null
for repo in Richard202019Wang/pokefleet Richard202019Wang/pokefleet-releases; do
  echo "Inspecting $repo"
  # Re-query the first page on deletion, since removing entries shifts pagination.
  if [[ "$MODE" == "--delete" ]]; then
    while :; do
      ids="$(gh api "repos/$repo/actions/artifacts?per_page=100" --jq '.artifacts[].id')"
      [[ -n "$ids" ]] || break
      while IFS= read -r id; do
        [[ -n "$id" ]] || continue
        echo "Deleting $repo artifact $id"
        gh api --method DELETE "repos/$repo/actions/artifacts/$id" >/dev/null
      done <<< "$ids"
    done
  else
    gh api --paginate "repos/$repo/actions/artifacts?per_page=100" \
      --jq '.artifacts[] | [.id,.name,.size_in_bytes,.created_at] | @tsv' || true
  fi
done
echo "Done. Existing Releases and repository code were not changed."
