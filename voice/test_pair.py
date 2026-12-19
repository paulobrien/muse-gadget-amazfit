import unittest
from unittest.mock import patch
from pair_watch import provision, ProvisionFailed
from musegadget.ble_setup import Credentials


class PairingTests(unittest.TestCase):
    @patch('pair_watch.admin')
    @patch('pair_watch.muse_api.fetch_vms_with_status')
    def test_only_verified_device_fields_leave_pc(self, fetch, admin):
        c = Credentials('access', 'refresh', 'private', '', '', '', 'chosen')
        fetch.return_value = ([{'vm_id':'other'}, {'vm_id':'chosen'}], 200)
        admin.return_value = {'ok':True}
        provision(c,lambda save:save(),'node')
        admin.assert_called_once_with('pair', dict(access_token='access',refresh_token='refresh',
            api_url_v2='',noise_host='',vm_id='chosen',node_id='node'))
        admin.reset_mock()
        with self.assertRaises(ProvisionFailed):
            provision(c, lambda save:False, 'node')
        fetch.return_value = ([{'vm_id':'other'}], 200)
        with self.assertRaises(ProvisionFailed):
            provision(c,lambda save:save(),'node')
        admin.assert_not_called()


class RadioTests(unittest.IsolatedAsyncioTestCase):
    async def test_probe_closes_on_success_and_failure_without_token(self):
        from pair_watch import check_windows_radio, RadioProblem
        from unittest.mock import AsyncMock
        for failure in (None, RadioProblem('off'), RadioProblem('broadcast'), OSError('sensitive')):
            with patch('pair_watch.Bluetooth') as factory, patch('pair_watch.simpledialog.askstring') as prompt:
                mock = factory.return_value
                mock.open = AsyncMock(side_effect=failure)
                if failure:
                    with self.assertRaises(RadioProblem) as result:
                        await check_windows_radio()
                    self.assertNotIn('sensitive', str(result.exception))
                else:
                    await check_windows_radio()
                mock.close.assert_called_once()
                prompt.assert_not_called()

    def test_aborted_advertisement_is_not_stopped_twice(self):
        from pair_watch import Bluetooth
        from unittest.mock import Mock
        radio = Bluetooth()
        for state in ('ABORTED','STOPPED','STARTED','STARTED_WITHOUT_ALL_ADVERTISEMENT_DATA'):
            radio.provider = Mock()
            radio.provider.advertisement_status.name = state
            radio.close()
            self.assertEqual(radio.provider.stop_advertising.call_count, int(state.startswith('STARTED')))


if __name__ == '__main__':
    unittest.main()
