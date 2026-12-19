import unittest
from bip_setup import stage, compare, check_ubuntu_radio
from unittest.mock import patch
from authorise import admin
from pathlib import Path

class LabTests(unittest.IsolatedAsyncioTestCase):
    def test_wrong_profile_fails_closed(self):
        with self.assertRaises(RuntimeError):
            stage({'paired':True})
        with patch.object(Path,'read_text',return_value='https://muse-watch-voice.example.workers.dev'):
            with self.assertRaises(ValueError):
                admin('check',{},bip=True)
        with patch.object(Path,'read_text',return_value='https://muse-watch-bip-max.example.workers.dev'):
            with self.assertRaises(ValueError):
                admin('check',{})

    async def test_ubuntu_requires_ready_radio_before_token(self):
        import asyncio
        from unittest.mock import AsyncMock, Mock
        for mode in ('ready','missing','timeout'):
            process=Mock(returncode=int(mode!='ready'))
            process.wait=AsyncMock(side_effect=[asyncio.TimeoutError(),0] if mode=='timeout' else [process.returncode])
            with patch('bip_setup.asyncio.create_subprocess_exec',return_value=process) as launch:
                if mode=='ready':
                    await check_ubuntu_radio(RuntimeError)
                else:
                    with self.assertRaisesRegex(RuntimeError,'ubuntu'):
                        await check_ubuntu_radio(RuntimeError)
                self.assertEqual(process.kill.called,mode=='timeout')
                compile(launch.call_args.args[-1],'<bluez-check>','exec')

    async def test_rejection_timeout_and_acceptance(self):
        for decision in ('yes','no','timeout'):
            clock=[0]
            steps=[]
            async def call(action,data):
                if action=='check':
                    return {'setupProfile':'bip-max','confirmed':False}
                steps.append(data['step'])
                return {'id':'b'*64,'code':'abcdef123456','ok':True}
            def accept(code):
                self.assertEqual(code,'ABCDEF123456')
                if decision=='timeout':
                    clock[0]=301
                return decision!='no'
            result=await compare(call,lambda:None,accept,None,lambda:clock[0])
            self.assertEqual(result,decision=='yes')
            self.assertEqual(steps,['open','poll','approve' if result else 'close'])
