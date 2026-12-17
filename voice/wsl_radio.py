"""Use BlueZ in Ubuntu for BLE only. The SDK token and vault key stay on Windows."""
import asyncio
import json
from pathlib import Path


class WslRadio:
    controller = None
    limit = 163

    def mtu(self):
        return self.limit

    async def open(self,name):
        self.loop = asyncio.get_running_loop()
        self.process = await asyncio.create_subprocess_exec('wsl.exe','-d','Ubuntu','--',
            'python3','-B','bluez_radio.py',name,cwd=str(Path(__file__).parent),
            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL)
        try:
            if (await asyncio.wait_for(self.process.stdout.readline(),20)).strip() != b'ready':
                raise RuntimeError('No BlueZ peripheral')
        except Exception:
            self.close()
            raise

    def send(self, msg):
        data = (json.dumps(msg)+'\n').encode()
        self.loop.call_soon_threadsafe(self.process.stdin.write,data)

    def send_packets(self,packets):
        self.send({'packets':[p.hex() for p in packets]})

    def disconnect(self, delay):
        self.send({'disconnect':delay})

    async def pump(self):
        while line := await self.process.stdout.readline():
            msg = json.loads(line)
            if 'packet' in msg:
                self.limit = int(msg['mtu'])
                self.controller.on_write(bytes.fromhex(msg['packet']))
            else:
                self.controller.on_disconnect()
        raise RuntimeError('Bluetooth stopped')

    def close(self):
        self.process.stdin.close()
