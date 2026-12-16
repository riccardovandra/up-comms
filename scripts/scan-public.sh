#!/usr/bin/env bash
# Fails if the repo holds a secret, a personal identity or a deployed address.
#
#   scripts/scan-public.sh              working tree (tracked and untracked) and
#                                       the current branch's commits
#   scripts/scan-public.sh --all-refs   every commit reachable from any ref, the
#                                       names of branches and tags, and the text of
#                                       pull requests and issues, which needs `gh`
#
# To cover pull request refs first:
#   git fetch origin '+refs/pull/*/head:refs/remotes/pr/*'
#
# Names that only the maintainer knows to be private, such as their domain and
# clients, must stay out of this file too. Put them in
# ~/.config/up-comms/private-patterns, one extended regex per line, or in
# SCAN_EXTRA_PATTERNS. They are matched case-insensitively.
#
# It cannot read images and other binary files. It lists them: check those by hand.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2

EMAIL='[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}'
# Made-up addresses, and the ones GitHub and tools use for commits.
ALLOWED='(@|\.)example(\.com|\.org|\.net)?$|\.(test|internal)$|@users\.noreply\.github\.com$|^noreply@|^git@github\.com$|\.example\.workers\.dev$'

# One "name|regex" per line. The name holds no "|".
RULES="email address|$EMAIL
deployed address|[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev|[a-z0-9-]+\.up\.railway\.app
phone number|\+[1-9][0-9]{9,14}
database id|database_id\"?[ :=]+\"?[0-9a-f-]{32,}
cloudflare value|CLOUDFLARE_[A-Z_]+ *[=:] *[\"']?[A-Za-z0-9_-]{16,}
local path|/(Users|home)/[a-z][A-Za-z0-9._-]*/|[A-Z]:\\\\Users\\\\[A-Za-z]
google secret|GOCSPX-[A-Za-z0-9_-]{10,}
google token|(^|[^A-Za-z0-9_])(ya29\.[A-Za-z0-9_-]{10,}|1//0[A-Za-z0-9_-]{20,})
google client|[0-9]{10,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com
slack token|xox[a-z]-[A-Za-z0-9-]{10,}
resend key|(^|[^A-Za-z0-9_])re_[A-Za-z0-9_]{16,}
app token|(^|[^A-Za-z0-9_])(dct|uct)_[A-Za-z0-9_-]{16,}
api key|(^|[^A-Za-z0-9_])sk-[A-Za-z0-9_-]{20,}
github token|(^|[^A-Za-z0-9_])(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})
aws key|(^|[^A-Za-z0-9_])AKIA[0-9A-Z]{16}
private key|-----BEGIN [A-Z ]*PRIVATE KEY"

# The copyright line in LICENSE is the one place for the owner's name.
owner=$(sed -nE 's/^Copyright \(c\) [0-9-]+ +//p' LICENSE | tr -s ' ' '|')
[[ -n $owner ]] && RULES+=$'\n'"owner name|$owner"

private=${SCAN_EXTRA_PATTERNS:-}
private_file=${XDG_CONFIG_HOME:-$HOME/.config}/up-comms/private-patterns
if [[ -r $private_file ]]; then
  private+=${private:+|}$(grep -vE '^[[:space:]]*(#|$)' "$private_file" | paste -sd '|' -)
fi
if [[ -n $private ]]; then
  RULES+=$'\n'"private name|$private"
else
  echo "Note: no private names are set, so none were looked for. See the top of this file."
fi

status=0
found() { # label, hits
  echo "FOUND [$1]"
  sed 's/^/  /' <<<"$2" | cut -c1-160
  status=1
}

# Reads "place:match" lines and drops the matches that are allowed.
drop_allowed() {
  local line
  while IFS= read -r line; do
    [[ ${line##*:} =~ $ALLOWED ]] || printf '%s\n' "$line"
  done
}

# Scans one tree: the working tree when the argument is empty, else that commit.
scan_tree() {
  local commit=$1 name regex hits flags
  while IFS='|' read -r name regex; do
    flags=-noIE
    [[ $name == "private name" ]] && flags=-noiIE
    set -- "${commit:---untracked}" -- .
    [[ $name == "owner name" ]] && set -- "$@" ':(exclude)LICENSE'
    hits=$(git --no-pager grep "$flags" -e "$regex" "$@" | drop_allowed)
    [[ -n $hits ]] && found "$name" "$hits"
  done <<<"$RULES"
}

scan_text() { # label prefix, text, name of a rule to skip
  local name regex hits flags
  while IFS='|' read -r name regex; do
    [[ $name == "${3:-}" ]] && continue
    flags=-noE
    [[ $name == "private name" ]] && flags=-noiE
    hits=$(grep "$flags" -e "$regex" <<<"$2" | drop_allowed)
    [[ -n $hits ]] && found "$name in $1" "$hits"
  done <<<"$RULES"
}

if [[ ${1:-} == --all-refs ]]; then
  range=(--all)
  commits=$(git rev-list --all)
  echo "Scanning $(wc -l <<<"$commits" | tr -d ' ') commits on all refs"
  for commit in $commits; do scan_tree "$commit"; done
  scan_text "branch and tag names" "$(git for-each-ref --format='%(refname)' refs/heads refs/remotes refs/tags)"
  # Earlier versions of a text stay readable on GitHub, so those count too.
  # shellcheck disable=SC2016
  if text=$(gh api graphql --paginate -F owner='{owner}' -F name='{repo}' -f query='
    query($owner: String!, $name: String!, $endCursor: String) {
      repository(owner: $owner, name: $name) {
        description homepageUrl
        pullRequests(first: 25, after: $endCursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            number title body headRefName
            userContentEdits(first: 20) { nodes { diff } }
            comments(first: 50) { nodes { body userContentEdits(first: 5) { nodes { diff } } } }
            reviews(first: 50) { nodes { body comments(first: 50) { nodes { body } } } }
          }
        }
        issues(first: 100) { nodes { number title body comments(first: 50) { nodes { body } } } }
      }
    }' --jq '.. | strings' 2>/dev/null); then
    scan_text "pull requests and issues" "$text"
  else
    echo "Note: pull request and issue text was not checked. That needs the GitHub CLI, signed in."
  fi
else
  range=(HEAD)
  echo "Scanning the working tree"
  scan_tree ""
fi

scan_text "commit messages" "$(git log "${range[@]}" --format='%H %s%n%b')"
# An author's name is expected to be the owner's. Any other identity is not.
scan_text "commit authors" "$(git log "${range[@]}" --format='%h %an:%ae%n%h %cn:%ce' | sort -u)" "owner name"

binary=$(git log "${range[@]}" --numstat --format= | awk -F'\t' '$1 == "-" { print $3 }' | sort -u)
if [[ -n $binary ]]; then
  echo "Check by hand, with their metadata:"
  sed 's/^/  /' <<<"$binary"
fi

if ((status == 0)); then echo "Clean"; fi
exit "$status"
