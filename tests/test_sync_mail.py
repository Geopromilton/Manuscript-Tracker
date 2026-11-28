"""Tests for scripts/sync_mail.py, using real subject lines from the mailbox."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'scripts'))

import sync_mail as sm  # noqa: E402


def msg(subject, thread, date='2026-11-20', sender='em@editorialmanager.com', snippet=''):
    return {'id': thread, 'thread': thread, 'subject': subject,
            'sender': sender, 'date': date, 'snippet': snippet}


def base_record(**overrides):
    rec = {
        'id': '1', 'no': '1', 'role': 'Corresponding', 'journal': 'Test journal',
        'title': 'Test title', 'manuscriptId': 'Not captured', 'submitted': 'Not captured',
        'latestEvent': 'old', 'eventDate': '2026-10-01', 'status': 'Submitted',
        'nextAction': 'Keep me', 'priority': 'High', 'threads': 'T-OLD', 'needsAction': False,
    }
    rec.update(overrides)
    return rec


class FindId(unittest.TestCase):
    def test_editorial_manager_ids(self):
        self.assertEqual(sm.find_id('GSD-D-26-01527 - Confirming your submission to Groundwater'),
                         'GSD-D-26-01527')
        self.assertEqual(sm.find_id('RSASE-D-26-04168 - Confirming your submission'), 'RSASE-D-26-04168')
        self.assertEqual(sm.find_id('ESCO-D-26-00568 - Your manuscript has been withdrawn - [EMID:bef3]'),
                         'ESCO-D-26-00568')

    def test_id_without_d_segment_and_revision_suffix(self):
        self.assertEqual(sm.find_id('Air, Soil and Water Research Manuscript ID - ASW-26-0102.R1'),
                         'ASW-26-0102')

    def test_no_id(self):
        self.assertIsNone(sm.find_id('Decision on your submission to Sustainable Water Resources Management'))


class Classify(unittest.TestCase):
    def test_statuses(self):
        cases = {
            'ESCO-D-26-00568 - Your manuscript has been withdrawn': 'Withdrawn',
            'Decision on your submission to Earth Science Informatics': sm.DECISION_GENERIC,
            'Submission Acknowledgement': 'Submitted',
            'Your manuscript is submitted. Here\'s what happens next.': 'Submitted',
            'Estuaries and Coasts - Submission Notification to co-author': 'Submitted',
            'Confirm co-authorship of submission to Marine Environmental Research': 'Submitted',
            'Air, Soil and Water Research Manuscript ID - ASW-26-0102.R1': None,
        }
        for subject, expected in cases.items():
            with self.subTest(subject=subject):
                self.assertEqual(sm.classify(subject), expected)


class Journal(unittest.TestCase):
    def test_guesses(self):
        self.assertEqual(sm.guess_journal('Confirmation of your submission Anthropocene Coasts - ANTH-D-26-00166'),
                         'Anthropocene Coasts')
        self.assertEqual(sm.guess_journal('[JIAS] Submission Acknowledgement'),
                         'Journal of the Indian Association of Sedimentologists')
        self.assertEqual(sm.guess_journal('Multiscale and Multidisciplinary Modeling, Experiments and Design: Decision'),
                         'Multiscale and Multidisciplinary Modeling, Experiments and Design')
        self.assertIsNone(sm.guess_journal('Fwd: Manuscript'))


class Process(unittest.TestCase):
    def test_ignores_noise(self):
        recs = [base_record()]
        report = sm.process(recs, [
            msg('Track the status of your manuscript', 'X1'),
            msg('Reminder: Invitation to review a manuscript for Journal of the Indian Society of Remote Sensing - ISRS-D-26-00763R2', 'X2'),
            msg('Fwd: Manuscript', 'X3', sender='vsssgeo@gmail.com'),
            msg('Decision on your submission', 'X4', sender='geopromilton@gmail.com'),
        ])
        self.assertEqual(len(report['skipped']), 3)
        self.assertEqual(len(report['unmatched']), 1)  # no ID, no thread, not a journal notice
        self.assertEqual(recs[0]['status'], 'Submitted')

    def test_newer_mail_on_thread_updates_status_and_flags_review(self):
        recs = [base_record(threads='T-OLD')]
        sm.process(recs, [msg('Decision on your submission to Test journal', 'T-OLD', date='2026-11-21')])
        self.assertEqual(recs[0]['status'], sm.DECISION_GENERIC)
        self.assertEqual(recs[0]['eventDate'], '2026-11-21')
        self.assertTrue(recs[0]['needsAction'])
        self.assertEqual(recs[0]['nextAction'], 'Keep me')
        self.assertEqual(recs[0]['priority'], 'High')

    def test_older_mail_never_overwrites(self):
        recs = [base_record(threads='T-OLD')]
        sm.process(recs, [msg('Decision on your submission', 'T-OLD', date='2026-09-01')])
        self.assertEqual(recs[0]['status'], 'Submitted')
        self.assertEqual(recs[0]['eventDate'], '2026-10-01')

    def test_generic_decision_does_not_overwrite_final_outcome(self):
        recs = [base_record(threads='T-OLD', status='Rejected')]
        sm.process(recs, [msg('Decision on your submission', 'T-OLD', date='2026-11-21')])
        self.assertEqual(recs[0]['status'], 'Rejected')
        self.assertEqual(recs[0]['eventDate'], '2026-11-21')

    def test_id_match_links_new_thread_and_fills_missing_id(self):
        recs = [base_record(manuscriptId='ASW-26-0102', threads='T-OLD')]
        sm.process(recs, [msg('Fwd: Air, Soil and Water Research - Manuscript ID ASW-26-0102', 'T-NEW',
                              date='2026-11-22', sender='stephengeo@voccollege.ac.in')])
        self.assertIn('T-NEW', recs[0]['threads'])
        self.assertEqual(recs[0]['eventDate'], '2026-11-22')

    def test_unknown_id_creates_flagged_record_once(self):
        recs = [base_record()]
        report = sm.process(recs, [
            msg('ESCO-D-26-00568 - Your manuscript has been withdrawn', 'N1', date='2026-11-22'),
            msg('ESCO-D-26-00568 - Your manuscript has been withdrawn again', 'N2', date='2026-11-23'),
        ])
        added = [r for r in recs if r.get('source') == 'mail']
        self.assertEqual(len(added), 1)
        self.assertEqual(added[0]['manuscriptId'], 'ESCO-D-26-00568')
        self.assertEqual(added[0]['status'], 'Withdrawn')
        self.assertEqual(added[0]['role'], 'Confirm role')
        self.assertTrue(added[0]['needsAction'])
        self.assertEqual(added[0]['no'], '2')
        self.assertEqual(len(report['added']), 1)

    def test_no_id_no_thread_is_reported_not_guessed(self):
        recs = [base_record()]
        report = sm.process(recs, [msg('Decision on your submission to Sustainable Water Resources Management',
                                       'U1', sender='someone@springernature.com')])
        self.assertEqual(len(report['unmatched']), 1)
        self.assertEqual(len(recs), 1)


if __name__ == '__main__':
    unittest.main()
