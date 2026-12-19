"""Local avatar sync checks. Run in the voice container with networking disabled."""
import base64
import hashlib
import struct
import subprocess
import unittest
import zlib
from unittest.mock import AsyncMock, Mock, patch

from portrait import fetch_still, from_still, profile, edge_contacts, download, fetch_idle, from_movie, fetch_motion, motion_sheet, accent_pair, get_ffmpeg_exe, idle, read_key, sheet, source_key

PATH = '/api/gadget/identity/avatar?file=coat'
KEY = hashlib.sha256(PATH.encode()+b'\x00'+b'1234').hexdigest()


def fixture(source='testsrc2=size=192x192:rate=16'):
    data = subprocess.check_output([get_ffmpeg_exe(),'-v','error','-f','lavfi','-i',
        source,'-frames:v','48','-c:v','libx264',
        '-x264-params','aud=1:repeat-headers=1:threads=1:bframes=0','-f','h264','pipe:1'])
    parts = [b'\0\0\0\1\x09'+p for p in data.split(b'\0\0\0\1\x09')[1:]]
    frames = b''.join(struct.pack('<II',len(p),zlib.crc32(p))+p for p in parts)
    payload = struct.pack('<HHIII',0,1,len(parts),len(frames),zlib.crc32(frames))+frames
    header = b'MAVPK01\x00'+struct.pack('<IHHHHII',64+len(payload),192,192,16,1,1,zlib.crc32(payload))+bytes.fromhex(KEY)
    return header+struct.pack('<I',zlib.crc32(header))+payload


class Avatar(unittest.IsolatedAsyncioTestCase):
    def test_preview_from_first_frame(self):
        import server
        source = sheet(fixture(), KEY, 224)['png']
        frame = server.turn({'previewFrame': source})['png']
        def pixels(png):
            return subprocess.check_output([get_ffmpeg_exe(), '-v', 'error', '-f', 'png_pipe',
                '-i', 'pipe:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
                input=base64.b64decode(png))
        original = pixels(source)
        expected = b''.join(original[y*672*3:(y*672+224)*3] for y in range(224))
        self.assertEqual(pixels(frame), expected)
        self.assertLess(len(frame), len(source)//5)
        for invalid in [frame, '', 'bad', None]:
            self.assertEqual(server.turn({'previewFrame': invalid}), {'error': 'Invalid preview'})

    def test_wake_only_current_lease(self):
        import server
        from contextlib import ExitStack
        from types import SimpleNamespace
        device = dict(access_token='example', vm_id='mine', api_url_v2='test', noise_host='test')
        with ExitStack() as stack:
            for fn in ('api_allowed', 'noise_allowed'):
                stack.enter_context(patch.object(server.server_hosts,fn,return_value=True))
            stack.enter_context(patch.object(server.muse_api,'api_root',return_value='root'))
            fetch = stack.enter_context(patch.object(server.muse_api,'fetch_vms_with_status'))
            wake = stack.enter_context(patch.object(server.muse_api,'wake_vm',
                return_value=SimpleNamespace(status=429,retry_after=80)))
            ask = stack.enter_context(patch.object(server,'ask'))
            req = dict(device=device,portrait=True,wakePortrait=True)
            for status, vm in [(401,'mine'),(503,'mine'),(200,'other')]:
                fetch.return_value = ([dict(vm_id=vm)],status)
                self.assertNotIn('wakeStatus',server.turn(req))
            wake.assert_not_called()
            fetch.return_value = ([dict(vm_id='mine')],200)
            self.assertEqual(server.turn(req),dict(wakeStatus=429,retryAfter=80))
            wake.assert_called_once_with('example','mine','root')
            ask.assert_not_called()

    async def test_matching_identity(self):
        response = dict(ok=True,result=dict(avatar=dict(image=dict(light=PATH+'&size=466&format=webp')),updated_ms=1234))
        link = Mock()
        link.request = AsyncMock(return_value=dict(ok=True,response=response))
        self.assertEqual(await read_key(link),KEY)
        self.assertEqual(link.request.call_args.kwargs['service'],'gadget')
        response['result']['updated_ms'] += 1
        self.assertNotEqual(source_key(response),KEY)
        response['result']['avatar']['image']['light']='https://example.invalid/'
        self.assertIsNone(source_key(response))

    async def test_gadget_binary_stream(self):
        link = Mock()
        link._streams = {}
        link._transport.encrypt_http_request.return_value = Mock(stream_id=42)
        movie = b'1234ftypabcdefgh'
        async def send(begin):
            begin()
            stream = link._streams[42]
            stream.on_frame(Mock(kind='response',value=Mock(status=200,headers=[],body=movie[:6],end_body=False)))
            stream.on_frame(Mock(kind='body',value=Mock(data=movie[6:],end_body=True)))
        link._send_complete = send
        self.assertEqual(await download(link, PATH), movie)
        self.assertEqual(link._transport.encrypt_http_request.call_args.kwargs['service'], 'gadget')
        self.assertEqual(link._streams, {})
        movie = b'malformed'
        self.assertIsNone(await download(link, PATH))
        movie = b'1234ftyp'+bytes(2097152)
        with self.assertRaises(BufferError):
            await download(link, PATH)
        self.assertEqual(link._streams, {})

    async def test_direct_requires_current_idle_before_and_after(self):
        item = dict(light=PATH+'&clip=idle')
        response = dict(ok=True, result=dict(avatar=dict(image=dict(light=PATH),
                        video_variants=dict(idle=item)), updated_ms=1234))
        link = Mock()
        link.request = AsyncMock(return_value=dict(ok=True, response=response))
        with patch('portrait.download', new_callable=AsyncMock, return_value=b'video') as get:
            self.assertEqual(await fetch_idle(link, '0'*64), {'error':'Outfit changed'})
            link.request.return_value = dict(ok=False)
            self.assertEqual(await fetch_idle(link, KEY), {'error':'Identity unavailable'})
            response['result']['avatar']['video_variants'] = {}
            link.request.return_value = dict(ok=True,response=response)
            self.assertEqual(await fetch_idle(link, KEY), {'error':'No idle clip'})
            response['result']['avatar']['video_variants'] = dict(idle=item)
            for bad in ['https://invalid.example', PATH+'#url', PATH+'\r\nother']:
                item['light'] = bad
                self.assertEqual(await fetch_idle(link, KEY), {'error':'Invalid idle reference'})
            get.assert_not_called()
            item['light'] = PATH+'&clip=idle'
            self.assertEqual(await fetch_idle(link, KEY), {'movie':b'video'})
            link.request.side_effect = [dict(ok=True,response=response),dict(ok=False)]
            self.assertEqual(await fetch_idle(link, KEY), {'error':'Outfit changed'})

    async def test_still_only_uses_pinned_image(self):
        response=dict(ok=True,result=dict(avatar=dict(image=dict(light=PATH)),updated_ms=1234))
        with patch('portrait.identity',new_callable=AsyncMock,return_value=response) as read, patch('portrait.download',new_callable=AsyncMock,return_value=b'image') as get:
            self.assertEqual(await profile(None),dict(key=KEY,hasIdle=False,extraMask=0,motionMask=0))
            self.assertEqual(await fetch_still(None,KEY),dict(still=b'image'))
            get.assert_awaited_once_with(None,PATH,still=True)
            read.side_effect=[response,{}]
            self.assertEqual(await fetch_still(None,KEY),{'error':'Outfit changed'})
            read.side_effect=None
            for bad in [PATH+'#remote',PATH+'\\a','https://test.invalid']:
                response['result']['avatar']['image']['light']=bad
                self.assertIn('error',await fetch_still(None,KEY))
            self.assertEqual(get.await_count,2)

    def test_breathing_still_uses_smooth_closed_loop_and_black_background(self):
        ff=[get_ffmpeg_exe(),'-v','error','-threads','1']
        for codec in ('libwebp','png','mjpeg'):
            image=subprocess.check_output(ff+['-f','lavfi','-i',
                'color=white:size=512x512,drawbox=x=100:y=110:w=310:h=402:color=red:t=fill',
                '-frames:v','1','-c:v',codec,'-f','image2pipe','pipe:1'])
            result=from_still(image)
            self.assertEqual(result['edge'],224)
            self.assertEqual(result['sides'],'B')
            png=base64.b64decode(result['png'])
            self.assertEqual(struct.unpack_from('>II',png,16),(672,896))
            rgb=subprocess.check_output(ff+['-i','pipe:0','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],input=png)
            tops=[]
            for n in range(12):
                start=3*((n//3)*224*672+(n%3)*224)
                self.assertEqual(rgb[start+3*672*20:start+3*672*20+3],bytes(3))
                tops.append(next(y for y in range(224) if rgb[start+3*(y*672+112)]>125))
            self.assertIn(tops[0]-tops[6],(2,3,4))
            self.assertEqual(tops[1:6],tops[11:6:-1])
            self.assertTrue(all(abs(tops[i]-tops[i-1])<=1 for i in range(12)))
        with self.assertRaises(ValueError): from_still(b'not an image')

    async def test_motion_works_with_one_or_both_clips_without_idle(self):
        variants = dict(working=dict(light=PATH+'&clip=working'))
        response = dict(ok=True,result=dict(avatar=dict(image=dict(light=PATH),
                        video_variants=variants), updated_ms=1234))
        with patch('portrait.identity', new_callable=AsyncMock, return_value=response) as get, \
                patch('portrait.download', new_callable=AsyncMock, return_value=b'clip') as download:
            self.assertEqual(await profile(None),dict(key=KEY,hasIdle=False,extraMask=0,motionMask=1))
            self.assertEqual(await fetch_motion(None,KEY),dict(movies=[b'clip',None]))
            download.assert_awaited_once()
            variants['waiting_for_subagents'] = dict(dark=PATH+'&clip=waiting')
            self.assertEqual(await fetch_motion(None, KEY), dict(movies=[b'clip']*2))
            download.side_effect=[TimeoutError(),b'other']
            self.assertEqual(await fetch_motion(None,KEY),dict(movies=[None,b'other']))
            download.side_effect=None
            variants['waking']=dict(light=PATH+'&clip=waking')
            variants['milestone_level_up']=dict(light=PATH+'&clip=milestone_level_up')
            self.assertEqual((await profile(None))['extraMask'],5)
            self.assertEqual(await fetch_motion(None,KEY,True),dict(movies=[b'clip',None,b'clip']))
            get.side_effect = [response, {}]
            self.assertIn('error', await fetch_motion(None, KEY))

    def test_direct_matte_and_native_watch_resolution(self):
        src = subprocess.check_output([get_ffmpeg_exe(),'-v','error','-f','lavfi','-i',
            'color=white:size=512x512:rate=16,drawbox=x=85:y=116:w=300:h=396:color=red:t=fill',
            '-frames:v','48','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'])
        partial = motion_sheet([None,src],KEY)
        self.assertEqual(partial['motionMask'],2)
        extra = motion_sheet([src,None,src], KEY, True)
        self.assertEqual(extra['motionMask'],5)
        self.assertEqual(struct.unpack_from('>II',base64.b64decode(extra['png']),16), (672,896))
        motion = motion_sheet([src,src], KEY)
        self.assertEqual(motion['motionMask'],3)
        self.assertEqual(struct.unpack_from('>II',base64.b64decode(motion['png']),16), (672,896))
        for size in (224,176):
            picture = from_movie(src, KEY, size)
            self.assertEqual((picture['sourceWidth'],picture['sourceHeight']), (512,512))
            self.assertIn('palette',picture)
            if size == 224:
                self.assertEqual(picture['sides'], 'B')
                self.assertEqual(picture['sideFrames'], 0)
            png = base64.b64decode(picture['png'])
            self.assertEqual(struct.unpack_from('>II',png,16), (size*3,size*4))
            rgb = subprocess.check_output([get_ffmpeg_exe(),'-v','error','-i','pipe:0',
                '-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],input=png)
            self.assertEqual(rgb[(size*3*30+30)*3:(size*3*30+30)*3+3],bytes(3))
            self.assertGreater(rgb[(size*3*100+100)*3],200)

    def test_margin_on_every_pose(self):
        data = fixture()
        with self.assertRaises(ValueError):
            sheet(data, KEY, 512)
        rendered = sheet(data, KEY, 224)
        self.assertEqual(rendered['edge'], 224)
        self.assertEqual(rendered['sideFrames'], 12)
        self.assertRegex(rendered['palette'], r'^[a-f0-9]{12}$')
        png = base64.b64decode(rendered['png'])
        self.assertEqual(struct.unpack_from('>II', png, 16), (672, 896))
        rgb = subprocess.check_output([get_ffmpeg_exe(), '-v', 'error', '-f', 'image2pipe',
            '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], input=png)
        self.assertEqual(len(rgb), 672*896*3)
        with patch('portrait.watch_layout', return_value='scale=212:212,pad=224:224:6:6:black'):
            original = sheet(data, KEY, 224)
        self.assertEqual(rendered['palette'], original['palette'])
        before = subprocess.check_output([get_ffmpeg_exe(), '-v', 'error', '-f', 'image2pipe',
            '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
            input=base64.b64decode(original['png']))
        for y in range(896):
            row = rgb[y*672*3:(y+1)*672*3]
            if not 7 <= y%224 < 217:
                self.assertFalse(any(row))
            else:
                for x in range(0, 672*3, 224*3):
                    self.assertFalse(any(row[x:x+18] + row[x+218*3:x+224*3]))
                    if 20 <= y%224 < 204:
                        start = y*672*3+x
                        self.assertEqual(row[x+60:x+204*3], before[start+60:start+204*3])

    def test_mask_uses_any_pose_but_leaves_clear_edges_alone(self):
        rgb = bytearray(12*212*212*3)
        def mark(frame,x,y):
            i = ((frame*212+y)*212+x)*3
            rgb[i:i+3] = bytes([200,100,90])
        for y in range(75,85):
            mark(0,2,y)
            mark(1,208,y)
        self.assertEqual(edge_contacts(rgb,212), ('',0))
        for y in range(75,85):
            mark(11,0,y)
        self.assertEqual(edge_contacts(rgb,212), ('L',1))
        self.assertNotIn('drawbox', __import__('portrait').watch_layout(''))
        with self.assertRaises(ValueError):
            edge_contacts(rgb[:-3],212)

    def test_feather_only_at_pose_edges(self):
        data = fixture('color=white:size=192x192:rate=16')
        self.assertNotIn('feather', sheet(data, KEY))
        result = sheet(data, KEY, 224)
        self.assertEqual(result['feather'], 6)
        self.assertEqual(result['sides'],'LRTB')
        plane = subprocess.check_output([get_ffmpeg_exe(), '-v', 'error', '-f', 'image2pipe',
            '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
            input=base64.b64decode(result['png']))
        for y in range(0,896,224):
            for x in range(0,672,224):
                def pixel(i,j):
                    return plane[(y+j)*672+x+i]
                for width, side in ((6,lambda i:pixel(i,112)),(6,lambda i:pixel(223-i,112)),
                                    (6,lambda i:pixel(112,i)),(14,lambda i:pixel(112,223-i))):
                    ramp = [side(6+i) for i in range(width+1)]
                    self.assertEqual(ramp[0],0)
                    self.assertTrue(all(a<b for a,b in zip(ramp,ramp[1:])),ramp)
                    self.assertAlmostEqual(ramp[width//2],127,delta=3)
                    self.assertGreaterEqual(ramp[-1],250)
                    self.assertEqual(ramp[-1],pixel(112,112))
                self.assertAlmostEqual(pixel(9,9),64,delta=3)

    def test_convert_and_reject_tampering(self):
        data = fixture()
        rendered=sheet(data, KEY)
        self.assertTrue(rendered['png'].startswith('iVBOR'))
        self.assertRegex(rendered['palette'],r'^[a-f0-9]{12}$')
        self.assertEqual(accent_pair(bytes(1728)), 'c6afff79f6d1')
        self.assertNotEqual(accent_pair(bytes([15,30,200])*576),
                            accent_pair(bytes([200,30,15])*576))
        with self.assertRaises(ValueError): idle(data,'0'*64)
        with self.assertRaises(ValueError): idle(data[:-1],KEY)
        with self.assertRaises(ValueError): idle(data[:-1]+bytes([data[-1]^1]),KEY)


if __name__ == '__main__':
    unittest.main()
