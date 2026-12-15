import copy
import json
import unittest
from unittest.mock import patch
from release_guard import GATES, check_health, main, settings


class GuardTests(unittest.TestCase):
    def setUp(self):
        env = [{"name": key, "value": "unchanged"} for key in GATES]
        for name in ("GOOGLE_ANALYTICS_API_SECRET", "OPENAI_ADS_CAPI_KEY"):
            env.append({"name": name, "valueFrom": {"secretKeyRef": {"name": name, "key": "1"}}})
        self.spec = {"containers": [{"env": env}]}

    def test_detects_every_gate_and_secret_change(self):
        for index in range(len(GATES) + 2):
            changed = copy.deepcopy(self.spec)
            item = changed["containers"][0]["env"][index]
            if "valueFrom" in item:
                item["valueFrom"]["secretKeyRef"]["key"] = "2"
            else:
                item["value"] = "changed"
            self.assertNotEqual(settings(self.spec), settings(changed))

    @patch("release_guard.urlopen")
    def test_candidate_health_is_pinned_to_the_zero_traffic_revision(self, request):
        origin = "https://release-check---example.run.app"
        tag = {"tag": "release-check", "revisionName": "new", "url": origin}
        response = request.return_value.__enter__.return_value
        response.geturl.return_value = origin + "/api/health"
        response.status = 200
        ok = {"status": "healthy", "database": "connected", "gitSha": "abcdef0"}
        response.read.return_value = json.dumps(ok)
        check_health([tag], "new", "abcdef0")
        for change in ({"gitSha": "old"}, {"database": "offline"}, {"status": "error"}):
            response.read.return_value = json.dumps({**ok, **change})
            with self.assertRaises(SystemExit):
                check_health([tag], "new", "abcdef0")
        response.read.return_value = json.dumps(ok)
        for bad in ([], [dict(tag, revisionName="old")], [dict(tag, percent=100)]):
            with self.assertRaises(SystemExit):
                check_health(bad, "new", "abcdef0")

    def test_blocks_missing_secret(self):
        self.spec["containers"][0]["env"].pop()
        with self.assertRaises(SystemExit):
            settings(self.spec)

    @patch("release_guard.subprocess.check_output")
    def test_stops_before_promotion_on_split_traffic(self, command):
        command.return_value = b'{"metadata":{"generation":1},"status":{"observedGeneration":1,"traffic":[{"percent":50},{"percent":50}]}}'
        with self.assertRaises(SystemExit):
            main("promote", "test", "region", "project", "abcdef0")
        self.assertEqual(command.call_count, 1)


if __name__ == "__main__":
    unittest.main()
