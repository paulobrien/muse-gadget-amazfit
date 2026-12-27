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
