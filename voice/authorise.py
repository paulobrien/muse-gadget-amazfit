"""Local one-time authorisation. Never put a device token in app source."""
from pathlib import Path
import json
import re
import urllib.request
import tkinter as tk
from tkinter import messagebox, simpledialog


def admin(action, data, *, bip=False):
    profile='WatchVoiceBip' if bip else 'WatchVoice'
    worker='muse-watch-bip-max' if bip else 'muse-watch-voice'
    directory = Path.home() / 'AppData/Local/MuseGadget' / profile
    base = (directory / 'host.txt').read_text().strip()
    if not re.fullmatch('https://'+re.escape(worker)+r'\.[a-z0-9-]+\.workers\.dev', base):
        raise ValueError('Invalid endpoint')
    secret = json.loads((directory / 'worker.json').read_text())['ADMIN']
    return send_admin(base,secret,action,data)


def send_admin(base, secret, action, data):
    request = urllib.request.Request(base+'/admin/'+action, data=json.dumps(data).encode(),
                                     headers={'User-Agent':'Muse/0.4.3 (Windows)','Authorization':'Bearer '+secret,'Content-Type':'application/json'})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args):
            return None
    with urllib.request.build_opener(NoRedirect).open(request,timeout=65 if action == 'probe' else 15) as response:
        return json.load(response)


def approve():
    ui = tk.Tk()
    ui.withdraw()
    while True:
        code = simpledialog.askstring('Muse  •  Connect Zepp',
            'On your watch, open Muse and tap Link phone.\n\n'
            'Enter the 12 characters from your own watch to allow\n'
            'this phone to make Muse calls. This replaces any earlier\n'
            'phone approval. Do not enter your Muse SDK token here.',parent=ui)
        if code is None:
            break
        code = code.lower().replace(' ','')
        if not re.fullmatch('[0-9a-f]{12}',code):
            messagebox.showwarning('Link phone','Enter all 12 characters from the watch.')
            continue
        try:
            if admin('phone',{'code':code}).get('ok'):
                messagebox.showinfo('Muse','Phone approved. Tap Link phone again.\n'
                    'If it says Pair Muse, the separate Bluetooth setup is still needed.')
                break
        except Exception:
            messagebox.showerror('Muse','Could not approve phone. Check your connection and retry.')
    ui.destroy()


if __name__ == '__main__':
    approve()
