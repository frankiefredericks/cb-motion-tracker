import re, html, json, os, sys
pass  # run from the cache directory
links = json.load(open('links.json'))
def fn(path): return 'pg-' + re.sub(r'[^\w]+', '_', path) + '.html'
def lines_of(path):
    if not os.path.exists(fn(path)):
        import urllib.request, time
        try: s = urllib.request.urlopen(urllib.request.Request('https://www.nyc.gov' + path, headers={'User-Agent': 'Mozilla/5.0'}), timeout=25).read().decode('utf8', 'replace')
        except Exception: s = ''
        open(fn(path), 'w', encoding='utf8').write(s); time.sleep(0.3)
    s = open(fn(path), encoding='utf8', errors='replace').read()
    s = re.sub(r'<script.*?</script>|<style.*?</style>|<!--.*?-->', '', s, flags=re.S)
    s = re.sub(r'<(br|/p|/li|/h\d|/div|/td|/tr)[^>]*>', '\n', s, flags=re.I)
    t = html.unescape(re.sub(r'<[^>]+>', ' ', s)).replace('\xa0', ' ')
    L = [re.sub(r'\s+', ' ', l).strip() for l in t.split('\n')]; L = [l for l in L if l]
    try: start = max(i for i, l in enumerate(L) if l == 'Print' and i < len(L) - 5) + 1
    except ValueError: start = 0
    end = next((i for i, l in enumerate(L) if i > start and (l.startswith('Programs & Initiatives') or l == 'nyc.gov home')), len(L))
    return L[start:end]

STOPWORDS = r'\b(committee|board|district|manager|office|street|avenue|ave|blvd|road|queens|bronx|brooklyn|manhattan|staten|island|community|meeting|members?|officers?|staff|contact|email|phone|fax|executive|chairs?|chairperson|treasurer|secretary|vice|president|council|borough|assembly|senator|appointed|term|expires?|liaison|address|city|new york|ny|nyc|hours|monday|tuesday|wednesday|thursday|friday|share|print|select|click|here|page|list|view|all|the|and|of|for|to|at|by|please|our|current|land|use|zoning|transportation|parks|housing|health|safety|education|budget|services|youth|library|libraries|environment|sanitation|economic|development|affairs|licens\w*|culture|cultural|arts|seniors?|veterans|waterfront|bylaws|personnel|nominating|capital|expense|public|quality|life|recreation|human|business|legal|legislative|parliamentary|consumer|ethics|rules|outreach|planning|programs?|initiatives?|resources?|information|applications?|guidelines|calendar|updates|home|about|search|menu|text-size|vacant|vacancy|membership|general)\b'
TITLE = r'^(hon\.?|dr\.?|rev\.?|mr\.?|ms\.?|mrs\.?|rabbi|chef|pastor|bishop|father|imam|sister)\s+'
NAME = re.compile(r"^[A-Z][A-Za-z'’\.\-]*(?:\s+(?:[A-Z][A-Za-z'’\.\-]*|de|del|la|van|von|da|di|du|St\.|Jr\.?|Sr\.?|II|III|IV)){1,4}$")
def clean_name(l):
    l = re.sub(r'\(.*?\)', '', l)
    l = re.split(r'\s+[-–—|:]\s+|,\s*(?=(chair|vice|treasurer|secretary|1st|2nd|first|second|esq|ph\.?d))', l, flags=re.I)[0]
    l = re.sub(r',?\s*(Esq\.?|Ph\.?D\.?|M\.?D\.?|J\.?D\.?)$', '', l.strip(), flags=re.I)
    l = re.sub(r'^(chair(person)?|co-chair|vice[- ]chair|1st vice chair|2nd vice chair|first vice chair|second vice chair|treasurer|secretary|assistant secretary|recording secretary|corresponding secretary)\s*[:\-–]?\s*', '', l, flags=re.I)
    l = re.sub(TITLE, '', l, flags=re.I)
    return re.sub(r'\s+', ' ', l).strip(' ,.*')
def members_from(lines):
    out = []
    for l in lines:
        if re.match(r'^(district (manager|office)|staff|community (associate|coordinator)|board staff|public members?|non[- ]board|committee members?|ex[- ]officio|elected officials?|council members?)\b', l, re.I) and len(l) < 50: break  # end of the board list
        for part in re.split(r'\s*[;•]\s*|\s{2,}', l):
            n = clean_name(part)
            if 4 <= len(n) <= 40 and NAME.match(n) and not re.search(STOPWORDS, n, re.I) and not re.search(r'\d|@', n):
                if n not in out: out.append(n)
    return out
CKEY = r'land use|zoning|transport|park|housing|health|safety|education|youth|budget|economic|environment|sanitation|licens|consumer|cultur|arts|senior|veteran|waterfront|bylaw|executive|personnel|nominat|librar|capital|human services|social services|quality of life|business|legal|legislat|parliament|ethics|rules|outreach|planning|aging|immigra|small business|technology|traffic|public works|municipal services|transit|seniors|youth services|community development|landmark|street|beautification|recreation'
def committees_from(lines, extra_titles=()):
    out = []
    for i, l in enumerate(lines):
        nxt = lines[i + 1] if i + 1 < len(lines) else ''
        c = re.sub(r'\s*[-–—:]\s*(chair|co-chair|vice).*$', '', l, flags=re.I).strip(' :*')
        c = re.sub(r'\(.*?\)', '', c).strip()
        if not (3 <= len(c) <= 60) or re.search(r'\d|@|https?:|\bmeets?\b|\bmeeting\b|click|please|^chair|^co-chair|^vice|^the |\.$', c, re.I): continue
        if NAME.match(c) and not re.search(CKEY, c, re.I) and 'Committee' not in c: continue
        is_c = re.search(r'committee', c, re.I) or re.match(r'^(co-)?chairs?\b|^vice', nxt, re.I) or (re.search(CKEY, c, re.I) and len(c.split()) <= 7)
        if not is_c or re.search(r'^(committees?|standing committees|committee chairs|functional committees|area committees|special committees|committee members|join a committee|committee meetings|all committee chairs)$', c, re.I): continue
        c = re.sub(r'\s+committee$', '', c, flags=re.I).strip()
        if c and c.lower() not in [x.lower() for x in out]: out.append(c)
    for t in extra_titles:
        if t.lower() not in [x.lower() for x in out]: out.append(t)
    return out

def tidy(c):
    c = re.split(r'\s*[–—]\s*|\s+-\s*(?=[A-Z(])|-(?=[A-Z][a-z]+\s+[A-Z])|,\s*(?:committee\s+)?chair', c)[0]
    c = re.sub(r'\s+(committee|chairperson|chair)$', '', c.strip(' -,:'), flags=re.I).strip(' -,:'); c = c.replace('Environment al', 'Environmental')
    c = re.sub(r'^committee (on|for)\s+', '', c, flags=re.I).strip()
    if re.search(r',\s*committee$|\?|website|tables|request|sites for|board members|connected|^street co$|guideline|interested|zoning tables|city of yes|vendor project|resources', c, re.I): return None
    if re.search(r'secretary|parliamentarian|subcommittee co|chair|read |learn|list of|documents|membership|petition|form\b|vacant|primary committees|secondary committees|board & executive|community board committee|^ad hoc$|director', c, re.I): return None
    if NAME.match(c) and not re.search(CKEY, c, re.I): return None
    return c if 3 <= len(c) <= 60 else None
result = {}
for slug, L in links.items():
    mems = [p for p in L['members'] if not re.search(r'staff-members|resources|by-laws|committee', p)] or [p for p in L['members'] if 'committee-members' in p]
    coms_index = [p for p in L['committees'] if re.search(r'/committees?\.page$|standing-committees|functional-committees|committee-chairs|sicb2-committees|board-executive-committee|committee-members', p)]
    coms_pages = [p for p in L['committees'] if p not in coms_index and not re.search(r'join|procedures|letters|guidelines|forms', p)]
    members = members_from(lines_of(mems[0])) if mems else []
    titles = []
    for p in coms_pages[:25]:
        ll = lines_of(p); titles.append(re.sub(r'\s+committee$', '', ll[0] if ll else p.split('/')[-1].replace('.page', '').replace('-', ' ').title(), flags=re.I))
    committees = []
    for p in coms_index: committees += [c for c in committees_from(lines_of(p)) if c not in committees]
    committees = committees_from([], [*committees, *titles]) if committees or titles else []
    seen = []; [seen.append(t) for t in (tidy(c) for c in committees) if t and t.lower() not in [x.lower() for x in seen]]
    committees = seen
    if len(members) < 15: members = []  # too few to be the real roster; leave for the board to paste
    result[slug] = {'member_url': mems[0] if mems else None, 'committee_url': (coms_index or coms_pages or [None])[0], 'members': members, 'committees': committees}
    print(f"{slug:18} members={len(members):3} committees={len(committees):3}  {members[:3]} | {committees[:4]}")
json.dump(result, open('parsed.json', 'w'), indent=1)
