import unittest
from metrics import measurements, summary


class MetricsTest(unittest.TestCase):
    def test_response_groups(self):
        common = dict(minute=100, outcome='reply', flow=True, uploadMs=500, firstDataMs=2500)
        rows = [dict(common, responses=1, audibleMs=3400, responseSplits=2),
                dict(common, responses=1, audibleMs=3900),
                dict(common, responses=2, audibleMs=3700, maxShortfallMs=1600),
                dict(common, responseSplits=1, flow=False),
                dict(common, responses=2, outcome='cancelled', audibleMs=12000)]
        report = dict(limit=500, turns=rows)
        self.assertNotIn('by protocol', summary(report, now=6000))
        result = summary(report, now=6000, by_response=True)
        self.assertRegex(result, r'flow\s+single\s+2\s+0\.500\(2\)\s+2\.000\(2\)\s+1\.150\(2\)\s+3\.650\(2\)')
        self.assertRegex(result, r'flow\s+multi\s+1\s+.*1\.600\(1\)')
        self.assertRegex(result, r'other\s+unknown\s+1\s+0\.500\(1\)\s+2\.000\(1\)\s+-\s+-')

    def test_handoffs(self):
        turn = dict(minute=100, outcome='reply', rx=dict(linkMs=403, maxTransferMs=650),
                    playback=dict(partial=0, switches=1, maxGapMs=2483, maxSwitchMs=100,
                                  maxWaitMs=2383, edges=[[2040, 4900, 2383, 100, 0]]))
        short = dict(turn, playback=dict(partial=1, switches=1, maxGapMs=9000))
        report = dict(limit=500, turns=[turn, short])
        shown = summary(report, now=6000)
        self.assertRegex(shown, r'Largest watch gap\s+1\s+2.48')
        self.assertRegex(shown, r'2040\s+4900\s+2383\s+100\s+0')
        self.assertNotIn('Watch handoffs', summary(report, now=6000, recent=0))

    def test_recording_rate_and_packing(self):
        t = dict(minute=100, outcome='reply', recordKbps=13.6, replyKbps=10,
                 questionBytes=16500, uploadBytes=15450)
        result = summary(dict(limit=500, turns=[t]), now=6000)
        self.assertRegex(result, r'Recorder Opus kbps\s+1\s+13.60')
        self.assertRegex(result, r'Question packing saved %\s+1\s+6.36')
        self.assertRegex(result, r'10\s+13.6')
        self.assertNotIn('packedPercent', measurements(dict(questionBytes=0, uploadBytes=0)))

    def test_stalled_download(self):
        row = dict(minute=100, outcome='cancelled', fast=True, publishedParts=3, returnedParts=2,
                   publishedMs=4800, returnedMs=3200, emptyPolls=1, polls=3, cancelMs=20600,
                   error='private', audio='private')
        result = summary(dict(limit=500, turns=[row]), now=6000)
        self.assertIn('Interrupted streams', result)
        self.assertRegex(result, r'on\s+4800\s+3200\s+3\s+2\s+3\s+1')
        self.assertNotIn('private', result)

    def test_empty_or_partial(self):
        report = {'limit': 500, 'turns': []}
        self.assertIn('0 replies', summary(report))
        report['turns'] = [dict(minute=100, outcome='reply', relayMs=1234),
                           dict(minute=90, outcome='failed', reason='secret'),
                           dict(minute=0, outcome='cancelled')]
        result = summary(report, days=1, now=1500*60)
        self.assertIn('1 replies, 0 watch reports, 1 failed, 0 cancelled', result)
        self.assertIn('1.23', result)
        self.assertNotIn('secret', result)
        self.assertNotIn('Send to player start', result)

    def test_overlapping_intervals(self):
        row = measurements(dict(uploadMs=500, firstDataMs=3000, totalMs=5000, startMs=120,
                                relayMs=4100, engineMs=3900, servedMs=4310))
        self.assertEqual(row['toPlay'], 5120)
        self.assertEqual(row['waiting'], 2500)
        self.assertEqual(row['remaining'], 2000)
        self.assertEqual(row['overhead'], 200)
        self.assertEqual(row['queue'], 210)
        self.assertEqual(row['deliveryFloor'], 190)
        self.assertEqual(measurements(dict(uploadMs=500, totalMs=1000, servedMs=600))['deliveryFloor'], 0)
        self.assertNotIn('remaining', measurements(dict(totalMs=1, firstDataMs=2)))

    def test_reception_comparisons(self):
        delayed = measurements(dict(totalMs=14800, relayMs=13600, receivingMs=10200, replyMs=4200))
        self.assertEqual(delayed['excess'], 6000)
        self.assertEqual(delayed['outsideRelay'], 1200)
        self.assertEqual(measurements(dict(receivingMs=200, replyMs=1200))['excess'], 0)
        self.assertNotIn('excess', measurements(dict(replyMs=800)))
        self.assertNotIn('outsideRelay', measurements(dict(totalMs=100, relayMs=120)))

    def test_old_and_new_telemetry(self):
        turns = [dict(minute=101, outcome='reply', maxGapMs=1100, gapAfterMs=400,
                      maxShortfallMs=700, maxEmitMs=2, maxHoldMs='private'),
                 dict(minute=100, outcome='reply', replyMs=2700)]
        data = {'limit': 500, 'turns': turns}
        shown = summary(data, now=6300)
        self.assertIn('Longest incoming gap', shown)
        self.assertRegex(shown, r'1100\s+700\s+400')
        self.assertNotIn('private', shown)
        self.assertNotIn('UTC minute', summary(data, now=6300, recent=0))

    def test_distribution(self):
        turns = [dict(minute=100, outcome='reply', totalMs=i*1000, startMs=300,
                      down=3.5, controlReused=i%2==0, relayMs=500) for i in range(1, 11)]
        result = summary({'limit': 500, 'turns': turns}, now=6000, recent=0)
        self.assertRegex(result, r'Send to player start\s+10\s+5.80\s+9.30')
        self.assertIn('3.50', result)
        self.assertRegex(result, r'Reused control connection, relay\s+5\s+0.50')
        self.assertNotIn('UTC minute', result)


if __name__ == '__main__':
    unittest.main()
