"""One-shot setup on Windows. The SDK token exists only in this process."""
import asyncio
import logging
import os
import sys
import threading
import time
import types
from pathlib import Path
from tkinter import Tk, simpledialog, messagebox
from uuid import UUID

import certifi
from winrt.windows.devices.bluetooth.genericattributeprofile import (
    GattCharacteristicProperties as Properties, GattLocalCharacteristicParameters,
    GattServiceProvider, GattServiceProviderAdvertisingParameters, GattWriteOption)
from winrt.windows.storage.streams import DataReader, DataWriter
from authorise import admin

logging.disable(logging.CRITICAL)
os.environ['SSL_CERT_FILE'] = certifi.where()
os.environ.pop('MUSEGADGET_CUSTOM_SERVER_HOSTS', None)
sys.path.insert(0, str(Path(__file__).parent / '.sdk/linux/src'))
# Linux config imports fcntl for file locks. No file-based SDK state on this host.
sys.modules['fcntl'] = types.ModuleType('fcntl')
from musegadget import __version__, config, identity, muse_api, tls
from musegadget.ble_setup import SetupController, ProvisionFailed
from musegadget.pairing import PairingSession

SERVICE = UUID('7fdd3d1c-38ea-46cf-8b46-314ecf5f240c')
RX = UUID('4d593029-28a2-4a6e-a1f0-3c2d5e8f9b01')
TX = UUID('d75dc4ca-7b2b-4e9c-8f0a-1d2e3f4a5b6c')


class Online:
    def is_online(self):
        return True

    cached_online = is_online

    def current_connection_entry(self):
        return dict(ssid='Already online', rssi=-40, secure=False)


class RadioProblem(RuntimeError):
    # Display only these fixed messages. Never surface a raw SDK exception.
    def __init__(self, reason):
        self.heading, self.advice = {
            'off': ('Bluetooth is off', 'Turn on Bluetooth in Windows Settings, then retry. Your phone link is saved.'),
            'service': ('Bluetooth unavailable', 'Windows could not open the Muse Bluetooth service. Check the adapter and close any other pairing window.'),
            'broadcast': ('Broadcast failed', 'Windows could not broadcast the full Muse service. Check your Bluetooth adapter or use the Ubuntu setup guide. Your phone link is saved.'),
            'ubuntu': ('Check Ubuntu Bluetooth', 'Ubuntu needs a Bluetooth adapter with BlueZ advertising support. Check the USB connection and retry.')
        }[reason]
        super().__init__(self.heading)


class Bluetooth:
    controller = None
    limit = 23

    def mtu(self):
        return self.limit

    async def open(self, name=None):
        self.loop = asyncio.get_running_loop()
        self.queue = asyncio.Queue()
        result = await GattServiceProvider.create_async(SERVICE)
        self.provider = result.service_provider
        if not self.provider:
            if result.error.name in ('RADIO_NOT_AVAILABLE', 'DISABLED_BY_USER'):
                from winrt.windows.devices.bluetooth import BluetoothAdapter
                from winrt.windows.devices.radios import RadioState
                adapter = await BluetoothAdapter.get_default_async()
                if adapter and (await adapter.get_radio_async()).state == RadioState.OFF:
                    raise RadioProblem('off')
            raise RadioProblem('service')
        async def add(uid, props):
            options = GattLocalCharacteristicParameters()
            options.characteristic_properties = props
            result = await self.provider.service.create_characteristic_async(uid, options)
            return result.characteristic
        self.rx = await add(RX, Properties.WRITE | Properties.WRITE_WITHOUT_RESPONSE)
        self.tx = await add(TX, Properties.READ | Properties.NOTIFY)
        self.rx.add_write_requested(self.request)
        self.tx.add_read_requested(self.request)
        self.tx.add_subscribed_clients_changed(self.change)
        options = GattServiceProviderAdvertisingParameters()
        options.is_connectable = options.is_discoverable = True
        try:
            self.provider.start_advertising(options)
            await asyncio.sleep(3)
            if self.provider.advertisement_status.name != 'STARTED':
                raise RadioProblem('broadcast')
        except BaseException:
            self.close()
            raise

    def change(self, sender, args):
        clients = list(sender.subscribed_clients)
        self.limit = clients[0].max_notification_size + 3 if len(clients) == 1 else 23
        if len(clients) != 1 and self.controller:
            self.controller.on_disconnect()

    def request(self, sender, args):
        deferral = args.get_deferral()
        async def handle():
            try:
                request = await args.get_request_async()
                if not request:
                    return
                if sender.uuid == TX:
                    request.respond_with_value(DataWriter().detach_buffer())
                    return
                if self.controller and len(self.tx.subscribed_clients) == 1:
                    data = bytearray(request.value.length)
                    DataReader.from_buffer(request.value).read_bytes(data)
                    self.controller.on_write(bytes(data))
                if request.option == GattWriteOption.WRITE_WITH_RESPONSE:
                    request.respond()
            finally:
                deferral.complete()
        asyncio.run_coroutine_threadsafe(handle(),self.loop)

    def send_packets(self, packets):
        self.loop.call_soon_threadsafe(self.queue.put_nowait,packets)

    async def pump(self):
        while True:
            for packet in await self.queue.get():
                clients = list(self.tx.subscribed_clients)
                if len(clients) != 1:
                    break
                writer = DataWriter()
                writer.write_bytes(packet)
                await self.tx.notify_value_for_subscribed_client_async(writer.detach_buffer(),clients[0])
                await asyncio.sleep(0.05)

    def disconnect(self, delay):
        if self.controller:
            threading.Timer(delay,self.controller.on_disconnect).start()

    def close(self):
        provider = getattr(self, 'provider', None)
        if provider and provider.advertisement_status.name in ('STARTED', 'STARTED_WITHOUT_ALL_ADVERTISEMENT_DATA'):
            try:
                provider.stop_advertising()
            except OSError:
                if provider.advertisement_status.name not in ('ABORTED', 'STOPPED'):
                    raise


async def check_windows_radio():
    # Use a separate disposable transport, with no SDK session or credentials.
    probe = Bluetooth()
    try:
        await probe.open()
    except OSError:
        raise RadioProblem('service') from None
    finally:
        probe.close()


def provision(credentials, commit, node, client=None):
    vms, status = muse_api.fetch_vms_with_status(credentials.access_token,
        muse_api.api_root(credentials.api_url_v2))
    if status != 200 or not vms:
        raise ProvisionFailed('auth_failed')
    wanted = credentials.preferred_vm_id
    if wanted:
        vms = [vm for vm in vms if muse_api.vm_session_id(vm) == wanted]
    if len(vms) != 1:
        raise ProvisionFailed('auth_failed')
    device = dict(node_id=node, access_token=credentials.access_token, refresh_token=credentials.refresh_token,
                  vm_id=muse_api.vm_session_id(vms[0]), api_url_v2=credentials.api_url_v2,
                  noise_host=credentials.noise_host)
    try:
        if commit(lambda: (client or admin)('pair',device).get('ok',False)):
            return
    except Exception:
        pass
    raise ProvisionFailed('error_storage')


async def pair(radio, ui, client=None):
    client=client or admin
    if client('check',{}).get('paired'):
        messagebox.showinfo('Muse','The watch already has a paired identity.')
        return
    tls.client_context()
    token = simpledialog.askstring('Muse  •  Set up voice',
        'Paste your Muse SDK token here. It stays in this process.\n'
        'Start only when you have your Muse app open and ready.',show='*', parent=ui)
    if not token:
        return
    token = token.strip()
    if not config._SDK_TOKEN.fullmatch(token):
        messagebox.showwarning('Muse','Invalid SDK token. Copy it again from gadgets.muse.ai.')
        return
    ident = identity.Identity(identity.generate_mac())
    done = threading.Event()
    session = PairingSession(node_id=ident.setup_node_id, device_id=ident.device_id,
        mac=ident.mac, firmware_version=__version__, sdk_token=token)
    await radio.open(ident.ble_name)
    controller = radio.controller = SetupController(pairing=session, identity=ident, version=__version__,
        transport=radio, network=Online(), on_complete=done.set,
        provision=lambda c,save:provision(c,save,ident.setup_node_id,client))
    controller.start()
    pump = asyncio.create_task(radio.pump())
    import tkinter as tk
    ui.title('Muse  •  Bluetooth setup')
    ui.deiconify()
    tk.Label(ui, text='In Muse, open Settings → Devices and allow community devices.\n'
        'Tap + and choose '+ident.ble_name+' or this computer.\n'
        'If asked for Wi-Fi, pick Already online.\n\n'
        'Gadget ID  '+ident.setup_node_id+'\nPairing closes after 10 minutes.',
        padx=30,pady=24).pack()
    cancel = threading.Event()
    ui.protocol('WM_DELETE_WINDOW',cancel.set)
    try:
        deadline = time.monotonic()+600
        while not done.is_set() and not cancel.is_set() and time.monotonic()<deadline:
            ui.update()
            if pump.done():
                pump.result()
            await asyncio.sleep(0.04)
        if done.is_set():
            await asyncio.sleep(3)
    finally:
        pump.cancel()
        controller.stop()
        radio.close()
    if done.is_set():
        messagebox.showinfo('Muse','Pairing saved. Open the watch app to check.')
        return True


if __name__ == '__main__':
    if '--probe' in sys.argv:
        async def probe():
            transport = Bluetooth()
            await transport.open()
            transport.close()
        asyncio.run(probe())
    else:
        root = Tk()
        root.withdraw()
        try:
            if '--wsl' in sys.argv:
                from wsl_radio import WslRadio
                asyncio.run(pair(WslRadio(), root))
            else:
                asyncio.run(pair(Bluetooth(),root))
        except Exception:
            messagebox.showerror('Muse','Pairing could not start. Check the relay and Bluetooth advertising.')
        root.destroy()
