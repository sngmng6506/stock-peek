"""다운로드 배지 + 사용 추이 기록 (download-badge.yml이 매일 실행)

입력: GitHub 릴리즈 목록 JSON(stdin), badges 브랜치 폴더 경로
출력(그 폴더에):
  downloads.json  README 배지 (shields.io endpoint) — 설치 파일(.exe·.dmg) 다운로드 합계
  usage.csv       관측 시점별 누적값과 직전 관측 이후 증가분, 활성 기기 수
  usage-segments.csv  날짜·신호별 증가분 (매주·매월 신호)
  usage-weekly.csv    주별 사용 기기 수, 사용 기간·언어 구분 (week는 월요일)
  usage-monthly.csv   월별 사용 기기 수
  stats-state.json  GitHub 자산 ID별 마지막 다운로드 수와 보존된 누적 합계

하루 사용자 수: 앱(v1.6.17~)은 하루 한 번 최신 릴리즈의 ping-win/ping-mac(1바이트)을 받음.
그 다운로드 수의 관측 간 증가분이 해당 구간에 앱을 켠 기기 수의 근사값 (식별자 없음).
date는 집계한 한국 날짜이고(2026-12-30까지는 관측 종료일 UTC), period_start_utc~period_end_utc가
실제 집계 구간이다. 한국 자정 직후 실행해 하루와 맞추지만 GitHub Actions가 늦게 실행되면 조금 어긋난다.
실행이 하루 빠지면 다음 행에 이틀 치가 합쳐진다 (period_start_utc로 확인).

추정치(ping 이전 버전 포함 참고용): 앱은 실행 중 업데이트를 확인하며 latest.yml(Windows)·latest-mac.yml(Mac)을 받음.
시작 시 1번 + 1시간마다 + 패널 열 때(15분에 1번까지). 하루 몇 시간 켜두는 사용자가
대략 하루 12번 확인한다고 가정하고 하루 증가분 ÷ 12로 계산. 절대값보다 추이를 볼 것.
"""
import csv
import datetime
import json
import os
import sys

CHECKS_PER_USER_PER_DAY = 12
KST = datetime.timezone(datetime.timedelta(hours=9))
TENURES = ['new', '1w', '4w', 'before']
LANGS = ['ko', 'en', 'ja', 'ar']


def usage_date(now):
    """한국 자정 이후 정오 전에 실행되면 전날을 집계한 것으로 본다."""
    return (now.astimezone(KST) - datetime.timedelta(hours=12)).date().isoformat()


def is_segment(name):
    return name == 'ping-month' or name.startswith(('ping-week-', 'ping-lang-'))


def read_rows(path):
    if not os.path.exists(path):
        return []
    with open(path, newline='') as f:
        return list(csv.DictReader(f))


def write_rows(path, header, rows):
    with open(path, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=header, extrasaction='ignore', restval='')
        w.writeheader()
        w.writerows(rows)


def write_segments(out_dir, today, increments):
    """증가분을 날짜별로 더한다. 같은 날 다시 실행하면 새로 늘어난 만큼만 더해진다."""
    path = os.path.join(out_dir, 'usage-segments.csv')
    counts = {(r['date'], r['signal']): int(r['count']) for r in read_rows(path)}
    for name, n in increments.items():
        if n:
            counts[(today, name)] = counts.get((today, name), 0) + n
    write_rows(path, ['date', 'signal', 'count'],
               [{'date': d, 'signal': s, 'count': n} for (d, s), n in sorted(counts.items())])

    weeks, months = {}, {}
    for (day, name), n in sorted(counts.items()):
        if name == 'ping-month':
            row = months.setdefault(day[:7], {'month': day[:7], 'devices': 0})
            row['devices'] += n
            continue
        date = datetime.date.fromisoformat(day)
        monday = (date - datetime.timedelta(days=date.weekday())).isoformat()
        week = weeks.setdefault(monday, {
            'week': monday, 'devices': 0,
            **{f'tenure_{t}': 0 for t in TENURES}, **{f'lang_{c}': 0 for c in LANGS}})
        if name.startswith('ping-week-'):
            week['devices'] += n
            key = 'tenure_' + name[len('ping-week-'):]
        else:
            key = 'lang_' + name[len('ping-lang-'):]
        week[key] = week.get(key, 0) + n
    write_rows(os.path.join(out_dir, 'usage-weekly.csv'),
               ['week', 'devices', *(f'tenure_{t}' for t in TENURES), *(f'lang_{c}' for c in LANGS)],
               weeks.values())
    write_rows(os.path.join(out_dir, 'usage-monthly.csv'), ['month', 'devices'], months.values())


def main(out_dir):
    releases = json.load(sys.stdin)
    if releases and isinstance(releases[0], list):  # gh api --paginate --slurp
        releases = [r for page in releases for r in page]

    # 삭제된 옛 자산은 합계에서 빼지 않는다. 새 자산/기존 자산의 증가분만 더한다.
    state_path = os.path.join(out_dir, 'stats-state.json')
    state = None
    if os.path.exists(state_path):
        with open(state_path) as f:
            state = json.load(f)
    kinds = ('installers', 'checks', 'ping_win', 'ping_mac')
    current = {kind: 0 for kind in kinds}
    assets = {}
    deltas = {kind: 0 for kind in kinds}
    segments = {}
    for r in releases:
        for a in r.get('assets', []):
            name, n = a['name'], a['download_count']
            if name.endswith('setup.exe') or name.endswith('.dmg'):
                kind = 'installers'
            elif name in ('latest.yml', 'latest-mac.yml'):
                kind = 'checks'
            elif name == 'ping-win':
                kind = 'ping_win'
            elif name == 'ping-mac':
                kind = 'ping_mac'
            elif is_segment(name):
                key = str(a['id'])
                assets[key] = n
                before = state['assets'].get(key, 0) if state is not None else 0
                segments[name] = segments.get(name, 0) + max(0, n - before)
                continue
            else:
                continue
            key = str(a['id'])
            current[kind] += n
            assets[key] = n
            if state is not None:
                deltas[kind] += max(0, n - state['assets'].get(key, 0))

    # 예전 CSV만 있던 브랜치에서는 첫 실행에 기존 누적값을 기준으로 이관한다.
    path = os.path.join(out_dir, 'usage.csv')
    rows = []
    if os.path.exists(path):
        with open(path, newline='') as f:
            rows = [r for r in csv.DictReader(f)]
    if state is None:
        previous = rows[-1] if rows else {}
        fields = {'installers': 'installer_downloads_total', 'checks': 'update_checks_total',
                  'ping_win': 'ping_win_total', 'ping_mac': 'ping_mac_total'}
        totals = {kind: max(current[kind], int(previous.get(field) or 0))
                  for kind, field in fields.items()}
    else:
        totals = {kind: state['totals'][kind] + deltas[kind] for kind in kinds}
    installers, checks, ping_win, ping_mac = (totals[kind] for kind in kinds)

    with open(os.path.join(out_dir, 'downloads.json'), 'w') as f:
        json.dump({'schemaVersion': 1, 'label': 'downloads', 'message': f'{installers:,}', 'color': 'blue'}, f)
        f.write('\n')

    header = ['date', 'period_start_utc', 'period_end_utc',
              'daily_users', 'daily_users_win', 'daily_users_mac',
              'ping_win_total', 'ping_mac_total',
              'update_checks_total', 'installer_downloads_total',
              'update_checks_day', 'installer_downloads_day', 'active_users_estimate']
    now = datetime.datetime.now(datetime.timezone.utc)
    sampled_at = (now.isoformat(timespec='seconds').replace('+00:00', 'Z'))
    today = usage_date(now)
    rows = [r for r in rows if r['date'] != today]  # 같은 날 재실행은 덮어씀
    prev = rows[-1] if rows else None
    def prev_int(key):
        try:
            return int(prev.get(key) or 0)
        except ValueError:
            return 0

    if prev:
        d_checks = checks - prev_int('update_checks_total')
        d_inst = installers - prev_int('installer_downloads_total')
        est = str(round(d_checks / CHECKS_PER_USER_PER_DAY))
        d_win = ping_win - prev_int('ping_win_total')
        d_mac = ping_mac - prev_int('ping_mac_total')
        users = d_win + d_mac
    else:
        d_checks = d_inst = est = d_win = d_mac = users = ''
    rows.append({'date': today,
                 'period_start_utc': prev.get('period_end_utc', '') if prev else '',
                 'period_end_utc': sampled_at,
                 'daily_users': users, 'daily_users_win': d_win, 'daily_users_mac': d_mac,
                 'ping_win_total': ping_win, 'ping_mac_total': ping_mac,
                 'update_checks_total': checks, 'installer_downloads_total': installers,
                 'update_checks_day': d_checks, 'installer_downloads_day': d_inst, 'active_users_estimate': est})

    with open(path, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=header, extrasaction='ignore', restval='')
        w.writeheader()
        w.writerows(rows)
    write_segments(out_dir, today, segments)
    with open(state_path, 'w') as f:
        json.dump({'assets': assets, 'totals': totals}, f, sort_keys=True)
        f.write('\n')
    print(f'installers={installers} daily_users={users} (win {d_win}, mac {d_mac}) est_active={est}')


if __name__ == '__main__':
    main(sys.argv[1])
