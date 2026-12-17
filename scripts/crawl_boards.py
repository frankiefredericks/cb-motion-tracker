import re, sys, time, urllib.request, os, json
ok = [l.strip() for l in open('ok.txt') if l.strip()]
def get(path):
    fn = 'pg-' + re.sub(r'[^\w]+', '_', path) + '.html'
    if os.path.exists(fn): return open(fn, encoding='utf8', errors='replace').read()
    try:
        req = urllib.request.Request('https://www.nyc.gov' + path, headers={'User-Agent': 'Mozilla/5.0'})
        s = urllib.request.urlopen(req, timeout=25).read().decode('utf8', 'replace')
    except Exception as e:
        s = ''
    open(fn, 'w', encoding='utf8').write(s); time.sleep(0.3); return s
out = {}
for slug in ok:
    idx = get(f'/site/{slug}/index.page')
    links = set(re.findall(rf'href="(/site/{slug}/[^"#?]+\.page)"', idx))
    # one level deeper through section landing pages
    for l in sorted(links):
        if re.search(r'/(about|committees?|board|members?)[^/]*/', l) and len(links) < 80:
            links |= set(re.findall(rf'href="(/site/{slug}/[^"#?]+\.page)"', get(l)))
    mem = sorted([l for l in links if re.search(r'member|roster|board-list|our-board', l, re.I) and not re.search(r'meeting|apply|become|application|join', l, re.I)])
    com = sorted([l for l in links if re.search(r'committee', l, re.I) and not re.search(r'meeting|calendar|agenda|minutes', l, re.I)])
    out[slug] = {'members': mem, 'committees': com}
    print(slug, mem[:3], com[:3], flush=True)
json.dump(out, open('links.json', 'w'), indent=1)
