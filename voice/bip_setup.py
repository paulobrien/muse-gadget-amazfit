'''Local Bip Max setup. No credentials or owner data in the watch package.'''
import asyncio
import re
import sys
import time
import tkinter as tk
from tkinter import messagebox
from authorise import admin


def lab(action, payload):
    return admin(action, payload, bip=True)


def stage(check):
    if check.get('setupProfile') != 'bip-max':
        raise RuntimeError('Unexpected relay')
    if not check.get('confirmed'):
        if check.get('linked'):
            raise RuntimeError('Existing link needs review')
        return 'phone'
    return 'ready' if check.get('paired') else 'muse'


async def compare(call, show, accept, wait, now=time.monotonic, companion=False):
    '''The full proposed phone fingerprint stays in the isolated Worker.'''
    saved_state=await call('check', {})
    required='ready' if companion else 'phone'
    if stage(saved_state)!=required or (companion and saved_state.get('companion')):
        return False
    until = now() + 300
    window = (await call('setup', {'step':'addCompanion' if companion else 'open'})).get('id')
    if not re.fullmatch('[a-f0-9]{64}', window or ''):
        raise RuntimeError('Could not open setup')
    saved = False
    try:
        show()
        while now() < until:
            response = await call('setup', {'step':'poll', 'id':window})
            code = response.get('code')
            if code:
                if not re.fullmatch('[a-f0-9]{12}', code):
                    raise ValueError('Bad comparison')
                if not accept(code.upper()) or now() >= until:
                    return False
                result = await call('setup', {'step':'approve', 'id':window, 'code':code})
                saved = result.get('ok') is True
                return saved
            await wait(3)
        return False
    finally:
        if not saved:
            try:
                await call('setup', {'step':'close', 'id':window})
            except Exception:
                pass


async def check_ubuntu_radio(problem):
    # Verify an advertising manager is present before the secret prompt.
    probe = '''import dbus, sys
bus = dbus.SystemBus()
manager = dbus.Interface(bus.get_object('org.bluez','/'), 'org.freedesktop.DBus.ObjectManager')
for interfaces in manager.GetManagedObjects().values():
    adv = interfaces.get('org.bluez.LEAdvertisingManager1', {})
    adapter = interfaces.get('org.bluez.Adapter1', {})
    if (adapter.get('Powered') and 'org.bluez.GattManager1' in interfaces
            and adv.get('SupportedInstances',0) > 0):
        sys.exit(0)
sys.exit(1)'''
    process = await asyncio.create_subprocess_exec('wsl.exe','-d','Ubuntu','--exec',
        'python3','-B','-c',probe,stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL)
    try:
        await asyncio.wait_for(process.wait(),15)
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        raise problem('ubuntu') from None
    if process.returncode:
        raise problem('ubuntu')


async def run(client=lab, *, hosted=False):
    root = tk.Tk()
    root.title('Muse Setup' if hosted else 'Bip Max Setup')
    root.configure(bg='#161423')
    root.resizable(False, False)
    root.geometry('486x412')
    def label(text, y, size, color, weight='normal', height=36):
        item=tk.Label(root, bg='#161423', fg=color, text=text, font=('Segoe UI',size,weight),
                      wraplength=414, anchor='w', justify='left')
        item.place(x=32,y=y,width=422,height=height)
        return item
    label('MUSE     /     AMAZFIT' if hosted else 'MUSE     /     BIP MAX',24,11,'#c6afff','bold')
    heading=label('Checking setup',76,21,'#ffffff','bold',52)
    body=label('Connecting to your relay…',132,13,'#ede6ff',height=118)
    status=label('Keep Zepp connected.' if hosted else 'Active 3 Premium stays separate.',250,10,'#79f6d1')
    if not hosted and '--add-companion' in sys.argv:
        from pathlib import Path
        address=(Path.home()/'AppData/Local/MuseGadget/WatchVoiceBip/host.txt').read_text().strip()
        if not re.fullmatch(r'https://muse-watch-bip-max\.[a-z0-9-]+\.workers\.dev',address):
            raise RuntimeError('Unexpected relay address')
        root.geometry('486x498')
        label('BIP MAX RELAY URL',378,10,'#c6afff','bold')
        box=tk.Entry(root,fg='#ffffff',bg='#252139',font=('Segoe UI',10),relief='flat')
        box.insert(0,address)
        box.configure(state='readonly',readonlybackground='#252139')
        box.place(x=32,y=417,width=422,height=42)
    press=asyncio.Event()
    button=tk.Button(root, bg='#c6afff', fg='#151325', activebackground='#dfd4ff',
                     font=('Segoe UI',13,'bold'),borderwidth=0, command=press.set)
    button.place(x=32,y=309,width=422,height=57)
    button.configure(text='Checking…',state='disabled')
    async def choice(title, text, action):
        heading.configure(text=title)
        body.configure(text=text)
        button.configure(text=action,state='normal')
        press.clear()
        await press.wait()
        button.configure(text='Checking…',state='disabled')
    def listen():
        heading.configure(text='1   Link your phone')
        body.configure(text='Open Muse on your watch. Tap Link phone. Keep Zepp connected and compare the codes when prompted.')
        button.configure(text='Waiting for watch…',state='disabled')
        status.configure(text='Link window open for five minutes.')
    def confirm(code):
        return messagebox.askyesno('Compare with Muse',
            'Does your watch show this exact code?\n\n      '+code[:6]+'  '+code[6:]+
            '\n\nOnly approve a match on your own watch.',default='no',parent=root)
    async def call(action,data):
        return await asyncio.to_thread(client,action,data)
    async def flow():
        while True:
            try:
                details=await call('check',{})
                state=stage(details)
                if not hosted and '--add-companion' in sys.argv:
                    if state!='ready':
                        await choice('Finish primary setup','Complete the original phone and Muse approval first.', 'Close')
                        return
                    if details.get('companion'):
                        await choice('Muse linked','Both Bip Max apps are approved. Open Muse on Bip Max and tap Check again if needed.', 'Done')
                        return
                    await choice('Add Muse on Bip Max','Keep Muse Lab installed. Save the Bip Max relay in Zepp settings for Muse. Then open a five-minute link window and tap Link phone on the watch.', 'Start phone link')
                    if not await compare(call,listen,confirm,asyncio.sleep,companion=True):
                        status.configure(text='No new approval. Your original link is unchanged.')
                    continue
                if state=='phone':
                    status.configure(text='Approve only a match on your watch.')
                    await choice('1   Link your phone','Save your relay in Zepp. Open a five-minute link window here, then tap Link phone on the watch.', 'Start phone link')
                    if not await compare(call,listen,confirm,asyncio.sleep):
                        status.configure(text='Link closed. No new approval.')
                    continue
                if state=='ready':
                    status.configure(text='Phone and Muse linked.')
                    await choice('Setup complete','Open Muse on your watch. Tap Speak to try a question. If setup is still visible, tap Check again.', 'Done')
                    return
                status.configure(text='Phone linked. You can safely stop here and resume.')
                await choice('2   Connect Muse','Open Muse on your phone. Enable community devices in Settings → Devices → Developer mode. Have your Muse SDK token ready for the masked local prompt.', 'Start Bluetooth setup')
                from pair_watch import Bluetooth, RadioProblem, check_windows_radio, pair
                status.configure(text='Checking Bluetooth before token entry…')
                try:
                    if '--wsl' in sys.argv:
                        from wsl_radio import WslRadio
                        radio=WslRadio()
                        await check_ubuntu_radio(RadioProblem)
                    else:
                        await check_windows_radio()
                        radio=Bluetooth()
                    status.configure(text='Continue in the local pairing window.')
                    dialog=tk.Toplevel(root)
                    dialog.withdraw()
                    try:
                        await pair(radio,dialog,client)
                    finally:
                        dialog.destroy()
                except RadioProblem as problem:
                    status.configure(text='Your phone link is saved.')
                    await choice(problem.heading,problem.advice,'Retry')
            except Exception:
                status.configure(text='Saved links are checked on retry.')
                await choice('Check setup','Check the connection and try again. If Muse cannot find the PC, use the Bluetooth setup guide. Saved steps are checked again automatically.', 'Retry')
    task=asyncio.create_task(flow())
    root.protocol('WM_DELETE_WINDOW',task.cancel)
    try:
        while not task.done():
            root.update()
            await asyncio.sleep(.05)
        if not task.cancelled():
            task.result()
    finally:
        root.destroy()


if __name__=='__main__':
    asyncio.run(run())
