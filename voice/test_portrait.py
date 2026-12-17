"""Local avatar sync checks. Run in the voice container with networking disabled."""
import hashlib
import struct
import subprocess
import unittest
import zlib
from unittest.mock import AsyncMock, Mock

from portrait import accent_pair, get_ffmpeg_exe, idle, read_key, sheet, source_key

PATH = '/api/gadget/identity/avatar?file=coat'
KEY = hashlib.sha256(PATH.encode()+b'\x00'+b'1234').hexdigest()


def fixture():
    data = subprocess.check_output([get_ffmpeg_exe(),'-v','error','-f','lavfi','-i',
        'testsrc2=size=192x192:rate=16','-frames:v','48','-c:v','libx264',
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
