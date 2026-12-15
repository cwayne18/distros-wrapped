#!/usr/bin/env python3
"""Collect YTD-2026 stats for k3s/RKE2 ecosystem repos via GitHub GraphQL.

Commits are counted across *all* branches (deduped by commit SHA), not just
the default branch, so totals are comparable to merged-PR counts -- these
repos backport fixes into many parallel `release-1.XX` branches, and a
default-branch-only commit count badly undercounts real activity relative to
merged PRs. Each merged PR also records its `baseRefName` so we can split
"merged straight to the default branch" from "backported to a release
branch".
"""
import json
import subprocess
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone

REPOS = [
    ("k3s-io", "k3s"),
    ("rancher", "rke2"),
    ("k3s-io", "helm-controller"),
    ("k3s-io", "klipper-helm"),
    ("k3s-io", "k3s-upgrade"),
    ("rancher", "rke2-upgrade"),
    ("k3s-io", "k3s-selinux"),
    ("rancher", "rke2-selinux"),
    ("k3s-io", "kine"),
]

PERIOD_START = datetime(2026, 1, 1, tzinfo=timezone.utc)
NOW = datetime.now(timezone.utc)

def gql(query, variables, retries=5):
    body = json.dumps({"query": query, "variables": variables})
    for attempt in range(retries):
        proc = subprocess.run(
            ["curl", "-s", "-X", "POST", "https://api.github.com/graphql",
             "-H", f"Authorization: Bearer {TOKEN}",
             "-H", "Content-Type: application/json",
             "-H", "Accept: application/vnd.github+json",
             "-d", "@-"],
            input=body, text=True, capture_output=True,
        )
        if proc.returncode != 0:
            time.sleep(3 * (attempt + 1))
            continue
        try:
            data = json.loads(proc.stdout)
        except json.JSONDecodeError:
            time.sleep(3 * (attempt + 1))
            continue
        if "errors" in data and data["errors"]:
            msg = str(data["errors"])
            if "rate limit" in msg.lower() or "timeout" in msg.lower() or "secondary" in msg.lower():
                time.sleep(5 * (attempt + 1))
                continue
            raise RuntimeError(msg)
        if "data" not in data:
            time.sleep(3 * (attempt + 1))
            continue
        return data["data"]
    raise RuntimeError("GraphQL request failed after retries")


TOKEN = subprocess.check_output(["gh", "auth", "token"], text=True).strip()


def month_bounds(year, month):
    start = datetime(year, month, 1, tzinfo=timezone.utc)
    if month == 12:
        end = datetime(year + 1, 1, 1, tzinfo=timezone.utc)
    else:
        end = datetime(year, month + 1, 1, tzinfo=timezone.utc)
    if end > NOW:
        end = NOW
    return start, end


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def months_in_period():
    months = []
    m = PERIOD_START.month
    y = PERIOD_START.year
    while True:
        s, e = month_bounds(y, m)
        if s >= NOW:
            break
        months.append((y, m))
        m += 1
        if m > 12:
            m = 1
            y += 1
    return months


DEFAULT_BRANCH_QUERY = """
query($owner:String!, $name:String!) {
  repository(owner:$owner, name:$name) {
    defaultBranchRef { name }
  }
}
"""

BRANCHES_QUERY = """
query($owner:String!, $name:String!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    refs(refPrefix:"refs/heads/", first:100, after:$cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { name }
    }
  }
}
"""

BRANCH_COMMITS_QUERY = """
query($owner:String!, $name:String!, $qualifiedName:String!, $since:GitTimestamp!, $until:GitTimestamp!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    ref(qualifiedName:$qualifiedName) {
      target {
        ... on Commit {
          history(since:$since, until:$until, first:100, after:$cursor) {
            totalCount
            pageInfo { hasNextPage endCursor }
            nodes {
              oid
              committedDate
              author { user { login } name }
            }
          }
        }
      }
    }
  }
}
"""

PR_SEARCH_QUERY = """
query($q:String!, $cursor:String) {
  search(query:$q, type:ISSUE, first:100, after:$cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number
        title
        createdAt
        mergedAt
        additions
        deletions
        baseRefName
        author { login }
      }
    }
  }
}
"""

ISSUE_COUNT_QUERY = """
query($q:String!) {
  search(query:$q, type:ISSUE) {
    issueCount
  }
}
"""


def fetch_default_branch(owner, name):
    data = gql(DEFAULT_BRANCH_QUERY, {"owner": owner, "name": name})
    ref = data["repository"]["defaultBranchRef"]
    return ref["name"] if ref else "main"


def list_branches(owner, name):
    branches = []
    cursor = None
    while True:
        data = gql(BRANCHES_QUERY, {"owner": owner, "name": name, "cursor": cursor})
        refs = data["repository"]["refs"]
        branches.extend(n["name"] for n in refs["nodes"])
        if refs["pageInfo"]["hasNextPage"]:
            cursor = refs["pageInfo"]["endCursor"]
        else:
            break
    return branches


def fetch_branch_commits(owner, name, branch, since, until):
    commits = []
    cursor = None
    qualified = f"refs/heads/{branch}"
    while True:
        data = gql(BRANCH_COMMITS_QUERY, {
            "owner": owner, "name": name, "qualifiedName": qualified,
            "since": iso(since), "until": iso(until),
            "cursor": cursor,
        })
        ref = data["repository"]["ref"]
        if not ref:
            break
        hist = ref["target"]["history"]
        for n in hist["nodes"]:
            login = None
            if n.get("author") and n["author"].get("user"):
                login = n["author"]["user"]["login"]
            commits.append({
                "oid": n["oid"],
                "date": n["committedDate"],
                "login": login or (n.get("author") or {}).get("name") or "unknown",
            })
        if hist["pageInfo"]["hasNextPage"]:
            cursor = hist["pageInfo"]["endCursor"]
        else:
            break
    return commits


def fetch_commits_all_branches(owner, name, since, until):
    """Fetch commits across every branch, deduped by commit SHA."""
    branches = list_branches(owner, name)
    seen = {}
    for branch in branches:
        for c in fetch_branch_commits(owner, name, branch, since, until):
            seen.setdefault(c["oid"], c)
    return list(seen.values())


def fetch_merged_prs(owner, name, since, until):
    q = f"repo:{owner}/{name} is:pr is:merged merged:{since.strftime('%Y-%m-%d')}..{until.strftime('%Y-%m-%d')}"
    prs = []
    cursor = None
    while True:
        data = gql(PR_SEARCH_QUERY, {"q": q, "cursor": cursor})
        search = data["search"]
        for n in search["nodes"]:
            if not n or "mergedAt" not in n:
                continue
            prs.append(n)
        if search["pageInfo"]["hasNextPage"]:
            cursor = search["pageInfo"]["endCursor"]
        else:
            break
    return prs


def fetch_issue_count(owner, name, since, until, closed=True):
    kind = "closed" if closed else "created"
    q = f"repo:{owner}/{name} is:issue {kind}:{since.strftime('%Y-%m-%d')}..{until.strftime('%Y-%m-%d')}"
    data = gql(ISSUE_COUNT_QUERY, {"q": q})
    return data["search"]["issueCount"]


def main():
    months = months_in_period()
    month_labels = [f"{y}-{m:02d}" for y, m in months]

    result = {
        "generated_at": iso(NOW),
        "period_start": iso(PERIOD_START),
        "period_end": iso(NOW),
        "months": month_labels,
        "repos": {},
    }

    for owner, name in REPOS:
        full = f"{owner}/{name}"
        print(f"=== {full} ===", file=sys.stderr)

        default_branch = fetch_default_branch(owner, name)
        commits = fetch_commits_all_branches(owner, name, PERIOD_START, NOW)
        print(f"  commits (all branches, deduped): {len(commits)}", file=sys.stderr)

        commits_by_month = defaultdict(int)
        author_commits = defaultdict(int)
        for c in commits:
            dt = datetime.fromisoformat(c["date"].replace("Z", "+00:00"))
            key = f"{dt.year}-{dt.month:02d}"
            commits_by_month[key] += 1
            author_commits[c["login"]] += 1

        prs_all = []
        for y, m in months:
            s, e = month_bounds(y, m)
            prs = fetch_merged_prs(owner, name, s, e)
            prs_all.extend(prs)
        print(f"  merged PRs: {len(prs_all)}", file=sys.stderr)

        prs_by_month = defaultdict(int)
        prs_default_by_month = defaultdict(int)
        prs_backport_by_month = defaultdict(int)
        merge_hours = []
        author_prs = defaultdict(int)
        fastest = None
        slowest = None
        total_additions = 0
        total_deletions = 0
        total_prs_default = 0
        total_prs_backport = 0
        for pr in prs_all:
            created = datetime.fromisoformat(pr["createdAt"].replace("Z", "+00:00"))
            merged = datetime.fromisoformat(pr["mergedAt"].replace("Z", "+00:00"))
            hours = (merged - created).total_seconds() / 3600.0
            merge_hours.append(hours)
            key = f"{merged.year}-{merged.month:02d}"
            prs_by_month[key] += 1
            is_backport = pr.get("baseRefName") != default_branch
            if is_backport:
                prs_backport_by_month[key] += 1
                total_prs_backport += 1
            else:
                prs_default_by_month[key] += 1
                total_prs_default += 1
            login = (pr.get("author") or {}).get("login") or "unknown"
            author_prs[login] += 1
            total_additions += pr.get("additions") or 0
            total_deletions += pr.get("deletions") or 0
            rec = {"number": pr["number"], "title": pr["title"], "hours": hours}
            if fastest is None or hours < fastest["hours"]:
                fastest = rec
            if slowest is None or hours > slowest["hours"]:
                slowest = rec

        issues_closed_by_month = {}
        issues_opened_by_month = {}
        for y, m in months:
            s, e = month_bounds(y, m)
            key = f"{y}-{m:02d}"
            issues_closed_by_month[key] = fetch_issue_count(owner, name, s, e, closed=True)
            issues_opened_by_month[key] = fetch_issue_count(owner, name, s, e, closed=False)

        top_authors = sorted(author_commits.items(), key=lambda x: -x[1])[:5]
        top_pr_authors = sorted(author_prs.items(), key=lambda x: -x[1])[:5]

        result["repos"][full] = {
            "owner": owner,
            "name": name,
            "default_branch": default_branch,
            "total_commits": len(commits),
            "commits_by_month": {k: commits_by_month.get(k, 0) for k in month_labels},
            "total_prs_merged": len(prs_all),
            "total_prs_default": total_prs_default,
            "total_prs_backport": total_prs_backport,
            "prs_by_month": {k: prs_by_month.get(k, 0) for k in month_labels},
            "prs_default_by_month": {k: prs_default_by_month.get(k, 0) for k in month_labels},
            "prs_backport_by_month": {k: prs_backport_by_month.get(k, 0) for k in month_labels},
            "avg_merge_hours": (sum(merge_hours) / len(merge_hours)) if merge_hours else None,
            "median_merge_hours": sorted(merge_hours)[len(merge_hours)//2] if merge_hours else None,
            "fastest_pr": fastest,
            "slowest_pr": slowest,
            "total_issues_closed": sum(issues_closed_by_month.values()),
            "total_issues_opened": sum(issues_opened_by_month.values()),
            "issues_closed_by_month": issues_closed_by_month,
            "issues_opened_by_month": issues_opened_by_month,
            "top_commit_authors": top_authors,
            "top_pr_authors": top_pr_authors,
            "total_additions": total_additions,
            "total_deletions": total_deletions,
        }

    with open("data/stats.json", "w") as f:
        json.dump(result, f, indent=2)
    print("Wrote data/stats.json", file=sys.stderr)


if __name__ == "__main__":
    main()
