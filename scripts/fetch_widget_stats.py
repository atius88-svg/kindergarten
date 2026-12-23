"""아이폰 위젯용 현황 숫자 수집 → secret gist의 stats.json 하나로 저장.

사용법:
    python3 scripts/fetch_widget_stats.py            # 수집해서 gist에 저장 (GitHub Actions가 매시간 실행)
    python3 scripts/fetch_widget_stats.py --refresh  # 인스타·스레드 토큰(60일짜리) 연장

환경변수 (모두 GitHub Secrets. 없는 채널은 건너뜀):
    WIDGET_GH_TOKEN     fine-grained 토큰: Gists 쓰기 + 이 저장소 Secrets 쓰기
    WIDGET_GIST_ID      stats.json을 담을 secret gist의 ID
    GA_PROPERTY_ID      GA4 속성 ID(숫자. G-로 시작하는 측정 ID 아님)
    GA_SERVICE_ACCOUNT  GA4 뷰어 권한을 준 서비스 계정의 JSON 키 전체
    IG_TOKEN, THREADS_TOKEN  Meta 장기 토큰

원칙:
- 저장소와 실행 로그가 공개라서 숫자·토큰·응답 본문은 출력하지 않는다. 성공/실패와 오류 코드만 남긴다.
- 한 채널이 실패해도 나머지는 저장하고, 실패한 채널은 지난 값을 그대로 둔다(각 채널의 at이 수집 시각).
"""
import base64, json, os, re, subprocess, sys, tempfile, time, urllib.error, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

BLOG_ID = 'kindermap_kr'
KST = timezone(timedelta(hours=9))
FILE = 'stats.json'
IG = 'https://graph.instagram.com'
TH = 'https://graph.threads.net'
# GA4 세션 소스 → 위젯의 유입경로. 앞에서부터 처음 맞는 것. (/b /i /t /c 짧은 주소의 utm_source 포함)
SOURCES = [
    ('blog', r'^naver_blog$|blog\.naver\.com$'),
    ('cafe', r'^naver_cafe$|cafe\.naver\.com$'),
    ('instagram', r'instagram'),
    ('threads', r'threads'),
    ('search', r'^(naver|google|daum|bing)$|(^|\.)search\.(naver|daum)\.'),
    ('direct', r'^\(direct\)$'),
]


class Skip(Exception):
    """설정이 없어 건너뜀"""


def env(name):
    v = os.environ.get(name, '').strip()
    if not v:
        raise Skip(name + ' 없음')
    return v


def http(url, data=None, headers=None, method=None):
    h = {'User-Agent': 'Mozilla/5.0', **(headers or {})}
    if isinstance(data, (dict, list)):
        data, h['Content-Type'] = json.dumps(data).encode(), 'application/json'
    req = urllib.request.Request(url, data=data, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def get_json(base, path, **q):
    return json.loads(http(f'{base}/{path}?{urllib.parse.urlencode(q)}'))


def iso(dt):
    return dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def meta_time(s):
    return iso(datetime.strptime(s, '%Y-%m-%dT%H:%M:%S%z'))


# ---------- 킨더맵 (GA4) ----------
def b64(b):
    return base64.urlsafe_b64encode(b).rstrip(b'=')


def google_token(sa):
    now = int(time.time())
    msg = b64(b'{"alg":"RS256","typ":"JWT"}') + b'.' + b64(json.dumps({
        'iss': sa['client_email'], 'scope': 'https://www.googleapis.com/auth/analytics.readonly',
        'aud': 'https://oauth2.googleapis.com/token', 'iat': now, 'exp': now + 3600}).encode())
    with tempfile.NamedTemporaryFile('w', suffix='.pem') as f:  # 0600 권한, 끝나면 삭제
        f.write(sa['private_key'])
        f.flush()
        sig = subprocess.run(['openssl', 'dgst', '-sha256', '-sign', f.name], input=msg, capture_output=True, check=True).stdout
    body = urllib.parse.urlencode({'grant_type': 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                                   'assertion': (msg + b'.' + b64(sig)).decode()}).encode()
    return json.loads(http('https://oauth2.googleapis.com/token', body))['access_token']


def source_key(name):
    return next((k for k, p in SOURCES if re.search(p, name.lower())), 'other')


def compare(run, today, hour):
    """어제 같은 시간대와의 차이. GA4 당일 집계는 몇 시간 늦으므로, 오늘 자료가 들어온 마지막 시간까지만 양쪽을 같이 자른다."""
    metrics = [{'name': 'activeUsers'}, {'name': 'screenPageViews'}]
    yesterday = (datetime.strptime(today, '%Y-%m-%d') - timedelta(days=1)).strftime('%Y-%m-%d')
    rows = run([{'dateRanges': [{'startDate': today, 'endDate': today}], 'dimensions': [{'name': 'hour'}], 'metrics': metrics}])[0].get('rows', [])
    last = max((int(x['dimensionValues'][0]['value']) for x in rows), default=-1)
    last = min(last, hour - 1)  # 아직 안 끝난 시간은 뺀다
    if last < 0:
        return None
    hours = {'filter': {'fieldName': 'hour', 'inListFilter': {'values': [f'{h:02d}' for h in range(last + 1)]}}}
    a, b = ([int(v['value']) for v in x['rows'][0]['metricValues']] if x.get('rows') else [0, 0] for x in run(
        [{'dateRanges': [{'startDate': d, 'endDate': d}], 'metrics': metrics, 'dimensionFilter': hours} for d in (today, yesterday)]))
    return {'day': today, 'untilHour': last + 1, 'visitors': a[0] - b[0], 'views': a[1] - b[1]}


def site(now):
    today, hour = now.strftime('%Y-%m-%d'), now.hour
    prop, sa = env('GA_PROPERTY_ID'), json.loads(env('GA_SERVICE_ACCOUNT'))
    day = [{'startDate': today, 'endDate': today}]
    auth = {'Authorization': 'Bearer ' + google_token(sa)}
    run = lambda reqs: json.loads(http(f'https://analyticsdata.googleapis.com/v1beta/properties/{prop}:batchRunReports', {'requests': reqs}, auth))['reports']
    total, by = run([
        {'dateRanges': day, 'metrics': [{'name': 'activeUsers'}, {'name': 'screenPageViews'}]},
        {'dateRanges': day, 'dimensions': [{'name': 'sessionSource'}], 'metrics': [{'name': 'sessions'}], 'limit': 1000},
    ])
    vals = [int(v['value']) for v in total['rows'][0]['metricValues']] if total.get('rows') else [0, 0]
    src = {}
    for row in by.get('rows', []):
        k = source_key(row['dimensionValues'][0]['value'])
        src[k] = src.get(k, 0) + int(row['metricValues'][0]['value'])
    return {'day': today, 'visitors': vals[0], 'views': vals[1], 'sources': src, 'change': compare(run, today, hour)}


# ---------- SNS ----------
def blog_post():  # 방문자 수는 로그인해야 보여서 수집하지 않음
    root = ET.fromstring(http(f'https://rss.blog.naver.com/{BLOG_ID}.xml'))
    items = [(parsedate_to_datetime(i.findtext('pubDate').strip()), (i.findtext('link') or '').strip()) for i in root.iter('item')]
    if not items:
        return {'lastPost': None, 'link': ''}
    at, link = max(items)
    return {'lastPost': iso(at), 'link': link}


def newest(items):
    """고정한 글이 맨 앞에 올 수 있어 시각으로 고른다."""
    m = max(items, key=lambda x: meta_time(x['timestamp']), default=None)
    return {'lastPost': meta_time(m['timestamp']) if m else None, 'link': (m or {}).get('permalink', '')}


def instagram_post():
    t = env('IG_TOKEN')
    r = get_json(IG, 'me/media', fields='timestamp,permalink', limit=10, access_token=t)
    return newest(r['data'])


def instagram_followers():
    return {'followers': get_json(IG, 'me', fields='followers_count', access_token=env('IG_TOKEN'))['followers_count']}


def instagram_views():  # 기간을 안 주면 최근 24시간
    r = get_json(IG, 'me/insights', metric='views', period='day', metric_type='total_value', access_token=env('IG_TOKEN'))
    return {'views': r['data'][0]['total_value']['value'] if r['data'] else 0}


def threads_post():
    r = get_json(TH, 'v1.0/me/threads', fields='timestamp,permalink,media_type', limit=25, access_token=env('THREADS_TOKEN'))
    return newest([x for x in r['data'] if x.get('media_type') != 'REPOST_FACADE'])  # 리포스트는 글이 아님


def threads_followers():
    r = get_json(TH, 'v1.0/me/threads_insights', metric='followers_count', access_token=env('THREADS_TOKEN'))
    return {'followers': r['data'][0]['total_value']['value']}


def threads_views():  # 기간을 안 주면 어제~오늘을 날짜별로 준다. 가장 최근 날짜 것
    r = get_json(TH, 'v1.0/me/threads_insights', metric='views', access_token=env('THREADS_TOKEN'))
    vals = r['data'][0]['values'] if r['data'] else []
    return {'views': max(vals, key=lambda v: v['end_time'])['value'] if vals else 0}


# ---------- 저장·실행 ----------
def gist(method=None, data=None):
    return json.loads(http('https://api.github.com/gists/' + env('WIDGET_GIST_ID'), data,
                           {'Authorization': 'Bearer ' + env('WIDGET_GH_TOKEN'), 'Accept': 'application/vnd.github+json'}, method))


def reason(e):
    """공개 로그에 남겨도 되는 만큼만. Meta 오류 문구에는 토큰이 섞일 수 있어 코드만 쓴다."""
    if isinstance(e, urllib.error.HTTPError):
        try:
            code = json.loads(e.read()).get('error', {}).get('code', '')
        except Exception:
            code = ''
        return f'HTTP {e.code} {code}'.strip()
    return type(e).__name__


def collect(old, now):
    parts = [('site', '방문', lambda: site(now.astimezone(KST))), ('blog', '마지막 글', blog_post),
             ('instagram', '마지막 글', instagram_post), ('instagram', '팔로워', instagram_followers), ('instagram', '조회', instagram_views),
             ('threads', '마지막 글', threads_post), ('threads', '팔로워', threads_followers), ('threads', '조회', threads_views)]
    out, failed = {k: dict(old.get(k) or {}) for k in ('site', 'blog', 'instagram', 'threads')}, 0
    for key, label, fn in parts:
        try:
            out[key].update(fn())
            out[key]['at'] = iso(now)
            print(f'성공  {key} {label}')
        except Skip as e:
            print(f'건너뜀 {key} {label}: {e}')
        except Exception as e:
            failed += 1
            print(f'실패  {key} {label}: {reason(e)}')
    return {'at': iso(now), **out}, failed


def refresh():
    failed = 0
    for name, base, path, grant in (('IG_TOKEN', IG, 'refresh_access_token', 'ig_refresh_token'),
                                    ('THREADS_TOKEN', TH, 'refresh_access_token', 'th_refresh_token')):
        try:
            new = get_json(base, path, grant_type=grant, access_token=env(name))['access_token']
            print('::add-mask::' + new)  # Actions가 이 값을 로그에서 가린다
            subprocess.run(['gh', 'secret', 'set', name], input=new.encode(), check=True, capture_output=True,
                           env={**os.environ, 'GH_TOKEN': env('WIDGET_GH_TOKEN')})
            print(f'연장  {name}')
        except Skip as e:
            print(f'건너뜀 {name}: {e}')
        except Exception as e:
            failed += 1
            print(f'실패  {name}: {reason(e)}')
    return failed


def main():
    if '--refresh' in sys.argv:
        return refresh()
    try:
        files = gist()['files']
    except Skip as e:
        print(f'설정 전: {e}')
        return 0
    try:
        old = json.loads(files[FILE]['content'])
    except (KeyError, ValueError):
        old = {}
    out, failed = collect(old if isinstance(old, dict) else {}, datetime.now(timezone.utc))
    gist('PATCH', {'files': {FILE: {'content': json.dumps(out, ensure_ascii=False)}}})
    print('저장 완료')
    return failed


if __name__ == '__main__':
    try:
        sys.exit(1 if main() else 0)
    except Exception as e:
        print('중단:', reason(e))
        sys.exit(1)
