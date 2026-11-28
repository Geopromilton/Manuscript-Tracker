#!/usr/bin/env python3
"""Sync journal mail from Gmail into data/manuscripts.json.

Runs in GitHub Actions (.github/workflows/sync-mail.yml). Needs three
environment variables, stored as repository secrets:

    GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN

Rules
- Existing records: only status, latest event and event date change, and
  only when the mail is newer than the stored event date. Next action,
  priority and the needs-action flag are never lowered by this script.
  If a status changes, needs-action is raised so you review it.
- Matching: first by Gmail thread ID already listed in a record's threads,
  then by manuscript ID found in the subject or snippet.
- A manuscript ID with no matching record creates a new record flagged for
  review (role "Confirm role", needs action on).
- Messages with no ID and no matching thread are reported, never guessed.
"""

import json
import os
import re
import sys
from datetime import datetime, timezone

import requests

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_PATH = os.path.normpath(os.path.join(HERE, '..', 'data', 'manuscripts.json'))

TOKEN_URL = 'https://oauth2.googleapis.com/token'
API = 'https://gmail.googleapis.com/gmail/v1/users/me'

QUERY = (
    'newer_than:200d '
    '(from:(editorialmanager.com OR springernature.com OR researchsquare.com OR wiley.com '
    'OR researchexchange.com OR manuscriptcentral.com OR sagepub.com OR elsevier.com '
    'OR tandfonline.com OR frontiersin.org OR iipseries.in '
    'OR iasmaildesk@gmail.com OR mausam75publication@gmail.com)) '
    '(subject:(manuscript OR submission OR submitted OR decision OR revision OR withdrawn '
    'OR transfer OR confirm OR confirmation OR acknowledgement))'
)

# Messages that carry no status change and only add noise.
IGNORE = re.compile(
    r'track the status|quick update while|tell us about your submission'
    r'|pdf for your|invitation to review|^fwd: track',
    re.IGNORECASE,
)

# Manuscript IDs such as GSD-D-26-01527, ESCO-D-26-00568, ASW-26-0102.
ID_RE = re.compile(r'\b[A-Z]{2,8}-(?:D-)?\d{2}-\d{4,5}(?:R\d)?\b')

JOURNALS = [
    'Discover Earth Observation', 'Earth Science Informatics',
    'Sustainable Water Resources Management', 'Discover Environment',
    'Natural Hazards', 'Discover Sustainability', 'Scientific Reports',
    'Water Conservation Science and Engineering', 'Advances in Water Resources',
    'Groundwater for Sustainable Development', 'Water, Air & Soil Pollution',
    'Water, Air, & Soil Pollution', 'Anthropocene Coasts',
    'Air, Soil and Water Research', 'Remote Sensing Applications: Society and Environment',
    'New Zealand Journal of Geology and Geophysics', 'NZ Journal of Geology and Geophysics',
    'Discover Geoscience', 'Modeling Earth Systems and Environment', 'Thalassas',
    'Multiscale and Multidisciplinary Modeling, Experiments and Design',
    'Multiscale and Multidisciplinary Modeling', 'Estuaries and Coasts',
    'Marine Environmental Research', 'CLEAN - Soil, Air, Water',
    'Journal of the Indian Association of Sedimentologists', 'Mausam',
    'Frontiers in Water Science', 'River Research and Applications',
    'Geological Journal', 'Journal of the Indian Society of Remote Sensing',
]
ALIASES = {
    'JIAS': 'Journal of the Indian Association of Sedimentologists',
    'Water, Air, & Soil Pollution': 'Water, Air & Soil Pollution',
    'NZ Journal of Geology and Geophysics': 'New Zealand Journal of Geology and Geophysics',
}

DECISION_GENERIC = 'Decision received (outcome unread)'
FINAL = {'Accepted', 'Rejected', 'Withdrawn', 'Transfer offered'}


def find_id(text):
    m = ID_RE.search(text or '')
    return m.group(0) if m else None


def guess_journal(text):
    lower = (text or '').lower()
    for alias, name in ALIASES.items():
        if alias.lower() in lower:
            return name
    for name in sorted(JOURNALS, key=len, reverse=True):
        if name.lower() in lower:
            return ALIASES.get(name, name)
    return None


def classify(subject):
    """Map a subject line to a status. Returns None when the subject says nothing about status."""
    s = (subject or '').lower()
    if 'withdrawn' in s:
        return 'Withdrawn'
    if 'transfer' in s:
        return 'Transfer offered'
    if 'reject' in s:
        return 'Rejected'
    if 'accept' in s:
        return 'Accepted'
    if 'revision' in s or 'revise' in s:
        return 'Submitted' if re.search(r'submitted|received|resubmitted', s) else 'Revision required'
    if 'decision' in s:
        return DECISION_GENERIC
    if re.search(r'confirm|submission|submitted|started|acknowledg', s):
        return 'Submitted'
    return None


def record_date(rec):
    m = re.match(r'(\d{4}-\d{2}-\d{2})', rec.get('eventDate') or '')
    return m.group(1) if m else None


def thread_ids(rec):
    return [t for t in re.split(r'[;,\s]+', rec.get('threads') or '') if t]


def can_set_status(current, new):
    # A generic "decision received" must not overwrite a known outcome.
    if new == DECISION_GENERIC and current in FINAL:
        return False
    return True


def next_no(records):
    return str(max([int(re.sub(r'\D', '', r.get('no') or '') or 0) for r in records] + [0]) + 1)


def process(records, messages):
    """Apply messages (oldest first) to records in place. Returns a report dict."""
    report = {'updated': [], 'added': [], 'skipped': [], 'unmatched': []}
    by_thread = {}
    for rec in records:
        for t in thread_ids(rec):
            by_thread.setdefault(t, rec)

    for m in sorted(messages, key=lambda x: x['date']):
        subject = m['subject']
        if IGNORE.search(subject) or 'geopromilton' in m['sender'].lower():
            report['skipped'].append(subject)
            continue

        mid = find_id(subject) or find_id(m['snippet'])
        status = classify(subject)

        rec = by_thread.get(m['thread'])
        if rec is None and mid:
            rec = next((r for r in records if mid in (r.get('manuscriptId') or '')), None)

        if rec is not None:
            if m['thread'] not in thread_ids(rec):
                rec['threads'] = '; '.join(thread_ids(rec) + [m['thread']])
                by_thread[m['thread']] = rec
            current = record_date(rec)
            if current is None or m['date'] > current:
                rec['latestEvent'] = subject[:200]
                rec['eventDate'] = m['date']
                if status and status != rec.get('status') and can_set_status(rec.get('status'), status):
                    rec['status'] = status
                    rec['needsAction'] = True
                if mid and rec.get('manuscriptId') in ('', 'Not captured', None):
                    rec['manuscriptId'] = mid
                report['updated'].append(f"No. {rec.get('no')}: {subject[:90]}")
            continue

        if mid:
            new = {
                'id': f'auto-{mid}',
                'no': next_no(records),
                'role': 'Confirm role',
                'journal': guess_journal(subject) or 'Unknown journal (check mail)',
                'title': 'Not captured',
                'manuscriptId': mid,
                'submitted': m['date'] if status == 'Submitted' else 'Not captured',
                'latestEvent': subject[:200],
                'eventDate': m['date'],
                'status': status or 'Submitted',
                'nextAction': 'Review: added automatically from mail',
                'priority': 'Normal',
                'threads': m['thread'],
                'needsAction': True,
                'source': 'mail',
            }
            records.append(new)
            by_thread[m['thread']] = new
            report['added'].append(f"No. {new['no']} {mid}: {subject[:90]}")
        else:
            report['unmatched'].append(subject[:120])

    return report


# ---------- Gmail API ----------

def access_token():
    res = requests.post(TOKEN_URL, data={
        'client_id': os.environ['GMAIL_CLIENT_ID'],
        'client_secret': os.environ['GMAIL_CLIENT_SECRET'],
        'refresh_token': os.environ['GMAIL_REFRESH_TOKEN'],
        'grant_type': 'refresh_token',
    }, timeout=30)
    res.raise_for_status()
    return res.json()['access_token']


def list_message_ids(token):
    ids, page = [], None
    while True:
        params = {'q': QUERY, 'maxResults': 500}
        if page:
            params['pageToken'] = page
        res = requests.get(f'{API}/messages', params=params,
                           headers={'Authorization': f'Bearer {token}'}, timeout=30)
        res.raise_for_status()
        body = res.json()
        ids += [m['id'] for m in body.get('messages', [])]
        page = body.get('nextPageToken')
        if not page:
            return ids


def fetch_message(token, msg_id):
    res = requests.get(f'{API}/messages/{msg_id}', params=[
        ('format', 'metadata'), ('metadataHeaders', 'Subject'), ('metadataHeaders', 'From'),
    ], headers={'Authorization': f'Bearer {token}'}, timeout=30)
    res.raise_for_status()
    meta = res.json()
    headers = {h['name'].lower(): h['value'] for h in meta.get('payload', {}).get('headers', [])}
    day = datetime.fromtimestamp(int(meta['internalDate']) / 1000, tz=timezone.utc).date().isoformat()
    return {
        'id': meta['id'],
        'thread': meta['threadId'],
        'subject': headers.get('subject', ''),
        'sender': headers.get('from', ''),
        'date': day,
        'snippet': meta.get('snippet', ''),
    }


def main():
    with open(DATA_PATH, encoding='utf-8') as f:
        records = json.load(f)
    before = json.dumps(records, sort_keys=True)

    token = access_token()
    ids = list_message_ids(token)
    messages = [fetch_message(token, i) for i in ids]

    report = process(records, messages)
    after = json.dumps(records, sort_keys=True)

    if before != after:
        with open(DATA_PATH, 'w', encoding='utf-8') as f:
            json.dump(records, f, ensure_ascii=False, indent=2)
            f.write('\n')

    summary = (f"mail sync: {len(messages)} messages, {len(report['updated'])} updated, "
               f"{len(report['added'])} added, {len(report['unmatched'])} unmatched, "
               f"{len(report['skipped'])} skipped")
    print(summary)
    for key in ('added', 'updated', 'unmatched'):
        for line in report[key]:
            print(f'  [{key}] {line}')

    step_summary = os.environ.get('GITHUB_STEP_SUMMARY')
    if step_summary:
        with open(step_summary, 'a', encoding='utf-8') as f:
            f.write(f'### {summary}\n\n')
            for key in ('added', 'updated', 'unmatched'):
                for line in report[key]:
                    f.write(f'- **{key}**: {line}\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
