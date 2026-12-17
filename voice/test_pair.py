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


if __name__ == '__main__':
    unittest.main()
