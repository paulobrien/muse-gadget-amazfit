"""Linux stdio transport. Only the BLE packets cross this process boundary."""
import json
import logging
import re
import sys
import threading
from pathlib import Path

sys.path.insert(0,str(Path(__file__).parent / '.sdk/linux/src'))
from musegadget.ble_server import BleServer

logging.disable(logging.CRITICAL)


def main(name):
    if not re.fullmatch(r'MuseGadget[0-9A-F]{6}',name):
        raise ValueError('Bad service name')
    def rx(data):
        print(json.dumps({'packet':bytes(data).hex(),'mtu':server.mtu()}),flush=True)
    def disconnected():
        print('{}',flush=True)
    server = BleServer(name, on_write=rx, on_disconnect=disconnected)
    def pipe():
        try:
            for raw in sys.stdin:
                msg = json.loads(raw)
                if 'packets' in msg:
                    server.send_packets([bytes.fromhex(p) for p in msg['packets']])
                elif 'disconnect' in msg:
                    server.disconnect(msg['disconnect'])
                else:
                    break
        finally:
            server.stop()
    server.open()
    print('ready',flush=True)
    threading.Thread(target=pipe,daemon=True).start()
    timer = threading.Timer(605,server.stop)
    timer.daemon = True
    timer.start()
    server.run()


if __name__ == '__main__':
    main(sys.argv[1])
