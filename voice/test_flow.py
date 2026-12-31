"""Network-free regression checks for 0.7 progressive playback and preparation."""
import asyncio
import base64
import unittest
import zlib
from unittest.mock import patch, AsyncMock
import server
from test_delivery import SyntheticStream, Transport, TONE


class LateStream(SyntheticStream):
    async def batches(self):
        self.send('hatch.voice.turn_started', submission_message_id='q', item_id='voice')
        self.send('response.created', response={'id':'a'})
        for _ in range(11):
            self.send('response.output_audio.delta', delta=base64.b64encode(TONE*10).decode())
        self.send('response.done',response={'id':'a','status':'completed'})
        self.send('hatch.voice.turn_settled', response_message_id='q',async_handoffs_pending=0)
        await asyncio.sleep(self.delay)
        self.send('response.output_audio.delta', delta=base64.b64encode(TONE*8).decode())


class LateLink(Transport):
    async def stream_request(self,*a,**kw):
        self.stream=LateStream(self.pcm)
        self.stream.delay=self.delay
        return self.stream


def verify(test, parts, source):
    raw=b''
    offset=ms=0
    lengths=[]
    for i,p in enumerate(parts):
        test.assertEqual(i,p['part'])
        ms+=p['ms']
        raw+=base64.b64decode(p['audio'])
        if 'seal' in p:
            test.assertEqual(len(raw),p['seal']['bytes'])
            test.assertEqual(zlib.crc32(raw),p['seal']['crc'])
            with server.encoder(10) as enc:
                test.assertEqual(raw,enc(source[offset:offset+ms*48]+bytes(960)))
            offset+=ms*48
            lengths.append(ms)
            raw=b''
            ms=0
    test.assertEqual((offset,raw),(len(source),b''))
    return lengths


class FlowTest(unittest.IsolatedAsyncioTestCase):
    def test_probe(self):
        parts=[]
        parts.append(server.turn(dict(streamTest=True, early=True, multi=True, flow=1, replyKbps=10), parts.append))
        self.assertEqual(sum(p['ms'] for p in parts),10000)
        self.assertEqual(sum('seal' in p for p in parts),3)
        self.assertEqual(parts[0]['ms'],800)

    def test_quick_first_file_only(self):
        tone = b'\x40\x20'*24
        for source, expected in [
            (tone*3000, [3000]),
            (tone*10000, [4000,6000]),
            (tone*3600 + bytes(40*48) + tone*6360, [3620,6380]),
            (tone*2000 + bytes(160*48) + tone*4000 + bytes(160*48) + tone*3680, [2080,7920]),
            (tone*2320 + bytes(160*48) + tone*3520, [2400,3600]),
            (tone*4000 + bytes(200*48) + tone*5800, [4000,6000]),
            (tone*4400, [4000,400]),
        ]:
            for step in (40,180,990,20000):
                parts=[]
                pending=bytearray()
                with server.response_files(parts.append,10,True,True) as f:
                    for i in range(0,len(source),step*48):
                        pending.extend(source[i:i+step*48])
                        f.push(pending)
                    parts.append(f.take(pending,len(pending)))
                self.assertEqual(verify(self,parts,source),expected)
        parts=[]
        parts.append(server.turn(dict(streamTest=True,early=True,multi=True,flow=1,
                                      quickHead=True,replyKbps=10),parts.append))
        self.assertEqual(verify(self,parts,tone*10000),[4000,6000])

    def test_smooth_packets_and_progressive_cadence(self):
        import audio as opus
        import math
        import struct
        # A non-constant signal makes missing samples and boundary errors visible.
        tone = b''.join(struct.pack('<h', int(9000*math.sin(2*math.pi*333*i/24000)))
                        for i in range(24000*3))
        source = (tone+bytes(400*48))*5 + tone
        for step in (40, 180, 990, 30000):
            pending, parts = bytearray(), []
            with server.response_files(parts.append,10,True,True,True) as f:
                for i in range(0,len(source),step*48):
                    pending.extend(source[i:i+step*48])
                    f.push(pending)
                parts.append(f.take(pending,len(pending)))
            files, raw, durations, ms = [], b'', [], 0
            for part in parts:
                ms += part['ms']
                raw += base64.b64decode(part['audio'])
                if 'seal' in part:
                    seal = part['seal']
                    self.assertEqual((seal['bytes'],seal['crc']),(len(raw),zlib.crc32(raw)))
                    if part is not parts[-1]:
                        self.assertTrue(seal['join'] and seal['longPause'])
                    files.append(raw)
                    durations.append(ms)
                    raw, ms = b'', 0
            self.assertEqual(durations,[3200,3400,6800,6600])
            with server.encoder(10) as enc:
                self.assertEqual(b''.join(files),enc(source+bytes(960)))
            for i, data in enumerate(files):
                if i:
                    # Watch compensates 100 ms of quiet only on a physical reopen.
                    for _ in range(5):
                        data=data[8+struct.unpack_from('>I',data)[0]:]
                samples=opus.decode(data)
                self.assertEqual(len(samples)//48,durations[i]-100*bool(i)+20*(i==len(files)-1))
                self.assertGreater(server.pcm_rms(samples[500*48:800*48]),1000)
        probes=[]
        probes.append(server.turn(dict(streamTest=True,early=True,multi=True,flow=1,
                            quickHead=True,smooth=True,replyKbps=10),probes.append))
        self.assertEqual(sum(p.get('seal',{}).get('join',False) for p in probes),2)

    def test_smooth_short_quiet_and_new_response(self):
        tone=b'\x40\x20'*24
        for gap in [160,200,240,260,400]:
            parts=[]
            src=tone*2000+bytes(gap*48)+tone*2000
            pending=bytearray(src)
            with server.response_files(parts.append,10,True,True,True) as f:
                f.push(pending)
                f.boundary(pending)
                self.assertFalse(pending)
                self.assertTrue(parts[-1]['seal']['response'])
                self.assertNotIn('join',parts[-1]['seal'])
                self.assertEqual(f.sent_ms,0)
                seals=[p['seal'] for p in parts if 'seal' in p]
                self.assertTrue(seals[0]['join'])
                self.assertEqual(seals[0]['longPause'],gap>=260)
                with server.encoder(10) as enc:
                    self.assertEqual(b''.join(base64.b64decode(p['audio']) for p in parts),
                                     enc(src+bytes(960)))
        # The bounded opening for unbroken speech always restarts the encoder.
        parts=[]
        with server.response_files(parts.append,10,True,True,True) as f:
            pending=bytearray(tone*10000)
            f.push(pending)
            parts.append(f.take(pending,len(pending)))
        self.assertEqual(verify(self,parts,tone*10000),[4000,6000])
        self.assertFalse(any(p.get('seal',{}).get('join') for p in parts))

    def test_join_head_keeps_every_packet_without_silence(self):
        import audio as opus
        import math
        import struct
        source = b''.join(struct.pack('<h', int(8000*math.sin(2*math.pi*315*i/24000)))
                          for i in range(24000*10))
        for step in (40, 180, 990, 20000):
            parts, pending = [], bytearray()
            with server.response_files(parts.append,10,True,True,True,True) as f:
                for i in range(0,len(source),step*48):
                    pending.extend(source[i:i+step*48])
                    f.push(pending)
                f.boundary(pending)
            files, raw = [], b''
            for p in parts:
                raw += base64.b64decode(p['audio'])
                if 'seal' in p:
                    seal = p['seal']
                    self.assertEqual((seal['bytes'],seal['crc']),(len(raw),zlib.crc32(raw)))
                    if not files:
                        self.assertTrue(seal['join'] and seal['noTrim'])
                        self.assertNotIn('longPause',seal)
                    else:
                        self.assertTrue(seal['response'])
                        self.assertNotIn('join',seal)
                    files.append(raw)
                    raw = b''
            self.assertEqual(len(files),2)
            with server.encoder(10) as enc:
                self.assertEqual(b''.join(files),enc(source+bytes(960)))
            decoded=[opus.decode(data) for data in files]
            self.assertEqual(sum(map(len,decoded)),len(source)+960)
            self.assertTrue(all(server.pcm_rms(d[:100*48])>500 for d in decoded))
        probes=[]
        probes.append(server.turn(dict(streamTest=True,early=True,multi=True,flow=1,
                            quickHead=True,smooth=True,joinHead=True,replyKbps=10),probes.append))
        self.assertEqual(sum(p.get('seal',{}).get('noTrim',False) for p in probes),1)

    def test_only_short_opener_takes_a_short_second_gap(self):
        tone=b'\x40\x20'*24
        pending=bytearray((tone*2200 + bytes(200*48)) +
                          (tone*3000 + bytes(200*48))*2 + tone*4000)
        parts=[]
        with server.response_files(parts.append,10,True,True,True) as f:
            f.push(pending)
            parts.append(f.take(pending,len(pending)))
        self.assertEqual(sum('seal' in p for p in parts),3)
        self.assertEqual(sum(p['ms'] for p in parts),12800)
        self.assertEqual(sum(p.get('seal',{}).get('join',False) for p in parts),2)

    def test_natural_breaks(self):
        for gap in (0,280,400):
            source=(TONE*50+bytes(gap*48)+TONE*80+bytes(gap*48)+TONE*100)
            for step in (40,180,980,20000):
                pending=bytearray()
                parts=[]
                with server.response_files(parts.append,10,True) as f:
                    for i in range(0,len(source),step*48):
                        pending.extend(source[i:i+step*48])
                        f.push(pending)
                    parts.append(f.take(pending,len(pending)))
                lengths=verify(self,parts,source)
                if gap==400:
                    self.assertEqual(lengths,[2240,3600,4160])
                else:
                    self.assertEqual(lengths,[len(source)//48])

    async def test_late_sound_no_loss(self):
        for delay in (0.25,0.65):
            link=LateLink(TONE*20)
            link.delay=delay
            metrics={'flow':True}
            parts=[]
            result=await server.voice_turn(link,'test',link.pcm,metrics,64,parts.append,True,True,True,10,True)
            if not result.get('finished'):
                parts.append(result)
            self.assertTrue(metrics['drained'] and metrics['endAck'])
            self.assertEqual(verify(self,parts,TONE*118),[4720] if delay<0.45 else [4400,320])

    async def test_transport_single_use(self):
        spare=server.PreparedMedia(('test',))
        stop=asyncio.Event()
        task=asyncio.create_task(stop.wait())
        waiter=asyncio.create_task(spare.wait('link',task))
        await asyncio.sleep(0)
        operation=AsyncMock(return_value='played')
        self.assertIsNone(spare.submit(('foreign',),operation))
        operation.assert_not_awaited()
        self.assertIsNotNone(spare.submit(('test',),operation))
        self.assertIsNone(spare.submit(('test',),operation))
        self.assertEqual(await waiter,'played')
        operation.assert_awaited_once_with('link')
        stop.set()
        await task

    async def test_transport_handoff_and_fallback(self):
        from unittest.mock import Mock
        device={'node_id':'test','noise_host':'test'}
        vm={'vm_id':'vm'}
        owner=server.media_owner('ticket',device,vm)
        spare=server.PreparedMedia(owner)
        register=Mock(return_value={'status':'registered'})
        normal=AsyncMock(return_value='ordinary')
        use=AsyncMock(return_value='active')
        with patch.object(server,'_spare',spare), patch.object(server,'register',register), \
                patch.object(server,'voice_turn',use), patch.object(server,'ask',normal):
            async def prepared():
                spare.done.set_result(await spare.wait('link',asyncio.current_task()))
            task=asyncio.create_task(prepared())
            await asyncio.sleep(0)
            metrics={}
            self.assertEqual(await server.exchange(device,vm,TONE,metrics,ticket='wrong'),'ordinary')
            self.assertFalse(metrics['mediaReused'])
            use.assert_not_awaited()
            self.assertEqual(await server.exchange(device,vm,TONE,metrics,ticket='ticket'),'active')
            self.assertTrue(metrics['mediaReused'])
            await task
            self.assertEqual(await server.exchange(device,vm,TONE,metrics,ticket='ticket'),'ordinary')
            use.assert_awaited_once()
            self.assertEqual(normal.await_count,2)

    async def test_prepare_no_call(self):
        spare=server.PreparedMedia(('test',))
        spare.deadline=0
        with patch.object(server,'voice_turn',new_callable=AsyncMock) as call:
            self.assertEqual(await spare.wait(None,asyncio.current_task()),{'error':'Connection expired'})
            self.assertIsNone(spare.submit(('test',),call))
            call.assert_not_awaited()

class UploadLookup(unittest.TestCase):
    def test_only_completed_matching_audio_claims_one_fresh_lookup(self):
        device = dict(node_id='test', noise_host='test', vm_id='vm', api_url_v2='local', access_token='test')
        vm = dict(vm_id='vm', vm_auth_token='example', ignored='omit')
        hint = dict(device=device, ticket='t'*64, lease='l'*64)
        submit = dict(hint, audio='AAAA', multi=True, flow=1)
        with (patch.object(server, '_upload', None),
              patch.object(server.server_hosts, 'api_allowed', return_value=True),
              patch.object(server.server_hosts, 'noise_allowed', return_value=True),
              patch.object(server.muse_api, 'api_root', return_value='test'),
              patch.object(server.muse_api, 'fetch_vms_with_status', return_value=([vm], 200)) as lookup,
              patch.object(server, 'prepare_media', return_value={'prepared':True}),
              patch.object(server, 'exchange', new_callable=AsyncMock, side_effect=lambda *a, **kw: {}) as exchange):
            self.assertTrue(server.turn(dict(hint,prepare=True))['prepared'])
            exchange.assert_not_awaited()
            self.assertEqual(set(server._upload[2]), {'vm_id','vm_auth_token'})
            self.assertEqual(server.turn(submit)['error'], 'Clip format')
            with patch.object(server, 'decode', return_value=TONE):
                foreign = server.turn(dict(submit, ticket='x'*64))
                self.assertFalse(foreign['timings']['lookupReused'])
                self.assertTrue(server.turn(submit)['timings']['lookupReused'])
                self.assertEqual(lookup.call_count,2)
                self.assertFalse(server.turn(submit)['timings']['lookupReused'])
                self.assertEqual(lookup.call_count,3)
                server.turn(dict(hint, prepare=True))
                owner, _, route = server._upload
                server._upload = owner, 0, route
                self.assertFalse(server.turn(submit)['timings']['lookupReused'])
                self.assertIsNone(server._upload)
