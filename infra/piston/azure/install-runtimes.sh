#!/usr/bin/env bash
# Installs the gcc (C and C++), Java and Python runtimes into the running Piston and lists what it offers. Run ON THE VM.
set -euo pipefail
API="${1:-http://127.0.0.1:2000}/api/v2"
index=$(curl -fsS "$API/packages")
for want in gcc java python; do
  ver=$(printf '%s' "$index" | python3 -c '
import sys, json
want = sys.argv[1]
pk = [p for p in json.load(sys.stdin) if p["language"] == want]
if not pk: sys.exit("package not found in the Piston index: " + want)
key = lambda p: [int(x) if x.isdigit() else 0 for x in p["language_version"].split(".")]
best = sorted(pk, key=key, reverse=True)[0]
print(best["language_version"] + ("|installed" if best["installed"] else ""))' "$want")
  v=${ver%%|*}
  if [[ "$ver" == *"|installed" ]]; then echo "= $want $v already installed"; continue; fi
  echo "+ installing $want $v (downloads from GitHub; can take a minute)..."
  curl -fsS -X POST "$API/packages" -H 'Content-Type: application/json' -d "{\"language\":\"$want\",\"version\":\"$v\"}"; echo
done
echo; echo "Runtimes now available:"
curl -fsS "$API/runtimes" | python3 -c 'import sys,json; [print(" ", r["language"], r["version"], r.get("aliases", [])) for r in json.load(sys.stdin)]'
