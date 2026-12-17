#!/usr/bin/env bash
# Rebuild js/rosters.js from the member and committee pages that boards publish on nyc.gov.
# Usage: scripts/fetch-rosters.sh   (needs bash, curl, python3; takes a few minutes; polite 0.3s delay between requests)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; CACHE="${CACHE:-$ROOT/.roster-cache}"
mkdir -p "$CACHE"; cd "$CACHE"; : > ok.txt
for spec in bronx:12 brooklyn:18 manhattan:12 queens:14 statenisland:3; do
  b=${spec%%:*}; n=${spec##*:}
  for i in $(seq 1 "$n"); do
    code=$(curl -s -L --max-time 20 -A "Mozilla/5.0" -o /dev/null -w '%{http_code}' "https://www.nyc.gov/site/${b}cb${i}/index.page" || true)
    [ "$code" = 200 ] && echo "${b}cb${i}" >> ok.txt; sleep 0.3
  done
done
python3 -I "$ROOT/scripts/crawl_boards.py"
python3 -I "$ROOT/scripts/parse_rosters.py" > /dev/null
python3 -I - "$ROOT/js/rosters.js" <<'PY'
import json, re, sys, datetime
d = json.load(open('parsed.json')); code = {'bronx': 'BX', 'brooklyn': 'BK', 'manhattan': 'MN', 'queens': 'QN', 'statenisland': 'SI'}
out, today = {}, datetime.date.today().isoformat()
for slug, v in sorted(d.items()):
    m = re.match(r'([a-z]+)cb(\d+)', slug); bid = code[m.group(1)] + m.group(2).zfill(2)
    committees = v['committees'] if len(v['committees']) >= 3 else []
    if not v['members'] and not committees: continue
    out[bid] = {'source': 'https://www.nyc.gov' + (v['member_url'] or v['committee_url']), 'as_of': today, 'members': v['members'], 'committees': committees}
    if v['committee_url'] and committees: out[bid]['committee_source'] = 'https://www.nyc.gov' + v['committee_url']
open(sys.argv[1], 'w', encoding='utf8').write("// Published member and committee lists, read from each board's page on nyc.gov on the date in as_of.\n// Automatically extracted: names may be missing or out of date. Boards can correct them in the app,\n// or fix them here. Regenerate with scripts/fetch-rosters.sh.\nwindow.CBM_ROSTERS = " + json.dumps(out, indent=1, ensure_ascii=False) + ";\n")
print(len(out), 'boards written')
PY
