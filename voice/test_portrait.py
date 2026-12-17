"""Local avatar sync checks. Run in the voice container with networking disabled."""
import base64
import hashlib
import struct
import subprocess
import unittest
import zlib
from unittest.mock import AsyncMock, Mock, patch

from portrait import accent_pair, get_ffmpeg_exe, idle, read_key, sheet, source_key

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

    def test_feather_is_symmetric_and_only_at_pose_edges(self):
        data = fixture('color=white:size=192x192:rate=16')
        self.assertNotIn('feather', sheet(data, KEY))
        result = sheet(data, KEY, 224)
        self.assertEqual(result['feather'], 14)
        plane = subprocess.check_output([get_ffmpeg_exe(), '-v', 'error', '-f', 'image2pipe',
            '-i', 'pipe:0', '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
            input=base64.b64decode(result['png']))
        for y in range(0,896,224):
            for x in range(0,672,224):
                def pixel(i,j):
                    return plane[(y+j)*672+x+i]
                for side in (lambda i:pixel(i,112), lambda i:pixel(223-i,112),
                             lambda i:pixel(112,i), lambda i:pixel(112,223-i)):
                    ramp = [side(6+i) for i in range(15)]
                    self.assertEqual(ramp[0],0)
                    self.assertTrue(all(a<b for a,b in zip(ramp,ramp[1:])),ramp)
                    self.assertAlmostEqual(ramp[7],127,delta=3)
                    self.assertGreaterEqual(ramp[-1],250)
                    self.assertEqual(ramp[-1],pixel(112,112))
                self.assertAlmostEqual(pixel(13,13),64,delta=3)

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
