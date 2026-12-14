# K3s & RKE2 — 2026 Wrapped

A "Spotify Wrapped"-style static page summarizing a year of activity across the
k3s and RKE2 Kubernetes distro ecosystems: commits per month, PRs merged,
average time-to-merge, issues closed, top contributors, and assorted fun facts.

Live at: https://cwayne18.github.io/distros-wrapped/

## Repos tracked

- [k3s-io/k3s](https://github.com/k3s-io/k3s)
- [rancher/rke2](https://github.com/rancher/rke2)
- [k3s-io/helm-controller](https://github.com/k3s-io/helm-controller)
- [k3s-io/klipper-helm](https://github.com/k3s-io/klipper-helm)
- [k3s-io/k3s-upgrade](https://github.com/k3s-io/k3s-upgrade)
- [rancher/rke2-upgrade](https://github.com/rancher/rke2-upgrade)
- [k3s-io/k3s-selinux](https://github.com/k3s-io/k3s-selinux)
- [rancher/rke2-selinux](https://github.com/rancher/rke2-selinux)
- [k3s-io/kine](https://github.com/k3s-io/kine)

## How it was built

`collect.py` queries the GitHub GraphQL and Search APIs for the period covered
(see `data/stats.json`'s `period_start`/`period_end`) and writes the result to
`data/stats.json`. The static page (`index.html` + `assets/`) reads that JSON
client-side and renders charts with [Chart.js](https://www.chartjs.org/).

This is a one-time snapshot, not a live dashboard. To refresh it, re-run:

```sh
python3 collect.py
```

and commit the updated `data/stats.json`.

## Local preview

```sh
python3 -m http.server 8000
```

then open http://localhost:8000/.
