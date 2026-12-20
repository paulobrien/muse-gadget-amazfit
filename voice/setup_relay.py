"""Local setup for a button deployment. No key files, CLI secrets or personal defaults."""
import asyncio
import hashlib
import hmac
import json
import re
import secrets
import tkinter as tk
import urllib.request
import webbrowser
from authorise import send_admin
from bip_setup import run

DEPLOY = 'https://deploy.workers.cloudflare.com/?url=https://github.com/paulobrien/muse-gadget-amazfit/tree/main/voice'
LABEL = r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'


def origin(value):
    match = re.fullmatch(rf'(https://{LABEL}\.{LABEL}\.workers\.dev)/?', value.strip().lower())
    if not match:
        raise ValueError('Use the HTTPS workers.dev address with no extra path.')
    return match[1]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def connect(address, keys):
    base = origin(address)
    if not re.fullmatch('[a-f0-9]{128}', keys) or keys[:64] == keys[64:]:
        raise ValueError('Paste the complete setup key from your password manager.')
    admin = keys[:64]
    # First request has no credential. Never forward the vault half to the API.
    with urllib.request.build_opener(NoRedirect).open(base+'/health', timeout=12) as r:
        status = json.loads(r.read(2048))
    expected = hashlib.sha256(admin.encode()).hexdigest()
    if status.get('service') != 'muse-watch-relay' or not hmac.compare_digest(expected, status.get('owner','')):
        raise ValueError('This address and key do not match. Check the deployment.')
    def client(action, data):
        return send_admin(base, admin, action, data)
    return client


def configure():
    root = tk.Tk()
    root.title('Muse for Amazfit')
    root.configure(bg='#171522', padx=28, pady=20)
    root.resizable(False,False)
    result = []
    def label(text, size=11, color='#e4dcf7'):
        v = tk.Label(root, text=text, font=('Segoe UI',size), bg='#171522', fg=color,
                     wraplength=450, anchor='w', justify='left')
        v.pack(fill='x', pady=5)
        return v
    def action(text, callback):
        b = tk.Button(root,text=text,command=callback,bg='#c6afff',fg='#19142a',
                      font=('Segoe UI',11,'bold'),relief='flat',pady=6)
        b.pack(fill='x',pady=5)
        return b
    def field(mask=''):
        v = tk.Entry(root,show=mask,width=54,font=('Consolas',11),relief='flat')
        v.pack(fill='x',ipady=7,pady=5)
        return v
    label('Set up your relay',21,'#ffffff')
    label('For a new installation, generate one key. Save it in your password manager. For an existing relay, paste the original key below.')
    key = field('*')
    def generate():
        if key.get():
            return note.configure(text='Clear this field first. Keep your old key for existing deployments.')
        key.insert(0,secrets.token_hex(64))
        note.configure(text='Key generated. Copy it to your password manager.')
    def copy():
        if not re.fullmatch('[a-f0-9]{128}',key.get()):
            return note.configure(text='Generate or paste a complete key first.')
        root.clipboard_clear()
        root.clipboard_append(key.get())
        note.configure(text='Copied. Save privately and paste into Cloudflare RELAY_KEYS.')
    action('Generate a new key',generate)
    action('Copy key',copy)
    label('Deploy to your own Cloudflare account. Paste the key into RELAY_KEYS. Never paste a Muse SDK token there.')
    action('Open Deploy to Cloudflare',lambda:webbrowser.open(DEPLOY))
    label('Paste your deployed HTTPS Worker URL')
    address = field()
    def next_step():
        note.configure(text='Checking your relay…')
        root.update_idletasks()
        try:
            result.append(connect(address.get(),key.get().strip()))
        except ValueError as exc:
            note.configure(text=str(exc) if type(exc) is ValueError else 'Unexpected relay response.')
            return
        except Exception:
            note.configure(text='Relay unavailable. Check the URL, secret and deployment status.')
            return
        root.destroy()
    action('Verify and link watch',next_step)
    note = label('Use only an address you control. Keep the key out of Zepp.',10,'#82e6d3')
    root.mainloop()
    return result[0] if result else None


if __name__ == '__main__':
    client = configure()
    if client:
        asyncio.run(run(client, hosted=True))
