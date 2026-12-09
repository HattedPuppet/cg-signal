import hashlib
import json
import unittest
from unittest.mock import patch

from cg_signal.catalog_import_plan import plan_first_import
from cg_signal.catalog_transport import CatalogDeliveryError, deliver_reviewed_import, deliver_snapshot
from test_catalog_handoff import collector_snapshot


class CatalogTransportTests(unittest.TestCase):
    def deliver(self, **kwargs):
        return deliver_snapshot(collector_snapshot(), **(
            {"origin": "https://catalog.example.test", "client_id": "synthetic.access", "client_secret": "not-a-secret"}
            | kwargs
        ))

    @patch("cg_signal.catalog_transport.time.sleep")
    @patch("cg_signal.catalog_transport.http.client.HTTPSConnection")
    def test_retry_replays_identical_body_and_keeps_credentials_in_headers(self, connect, sleep):
        connection = connect.return_value
        response = connection.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"received": 2, "changed": 0}'
        connection.getresponse.side_effect = [TimeoutError(), response]
        self.assertEqual(self.deliver(), {"received": 2, "changed": 0})
        self.assertEqual(connection.request.call_count, 2)
        first, second = connection.request.call_args_list
        self.assertEqual(first, second)
        method, route, body, headers = first.args
        self.assertEqual((method, route), ("POST", "/internal/catalog/snapshots"))
        self.assertEqual(json.loads(body)["version"], 1)
        self.assertNotIn(b"not-a-secret", body)
        self.assertEqual(headers["CF-Access-Client-Secret"], "not-a-secret")
        self.assertEqual(connection.close.call_count, 2)
        sleep.assert_called_once_with(0.5)

    @patch("cg_signal.catalog_transport.http.client.HTTPSConnection")
    def test_redirect_and_denial_stop_without_forwarding(self, connect):
        response = connect.return_value.getresponse.return_value
        for status in (302, 307, 401, 403):
            connect.reset_mock()
            response.status = status
            response.headers = {"location": "https://elsewhere.example.test"}
            with self.subTest(status=status), self.assertRaisesRegex(CatalogDeliveryError, f"HTTP {status}"):
                self.deliver()
            connect.assert_called_once_with("catalog.example.test", timeout=10)

    @patch("cg_signal.catalog_transport.http.client.HTTPSConnection")
    def test_rejects_bad_target_missing_credential_and_invalid_acknowledgement(self, connect):
        for origin in ("http://catalog.example.test", "https://catalog.example.test/", "https://account@catalog.example.test"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                self.deliver(origin=origin)
        with self.assertRaises(ValueError):
            self.deliver(client_secret="")
        connect.assert_not_called()
        response = connect.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"received": 2, "changed": 3}'
        with self.assertRaisesRegex(CatalogDeliveryError, "Unexpected acknowledgement"):
            self.deliver()
        connect.assert_called_once()

    @patch("cg_signal.catalog_transport._post")
    def test_reviewed_upload_requires_hash_and_preserves_exact_batch_records(self, post):
        plan = plan_first_import(collector_snapshot(), approved_hosts={
            "catalog-test": frozenset({"catalog.example.test"}),
        })
        digest = plan["manifest"]["payload_sha256"]
        options = {"origin": "https://catalog.example.test", "client_id": "synthetic.access", "client_secret": "no-secret"}
        with self.assertRaisesRegex(ValueError, "approved fingerprint"):
            deliver_reviewed_import(plan["payload"] + b"\n", approved_sha256=digest, **options)
        invalid = json.loads(plan["payload"])
        invalid[0]["records"][0]["note"] = "not allowed"
        invalid_bytes = json.dumps(invalid).encode("utf-8")
        with self.assertRaisesRegex(ValueError, "batch structure"):
            deliver_reviewed_import(invalid_bytes, approved_sha256=hashlib.sha256(invalid_bytes).hexdigest(), **options)
        post.assert_not_called()
        post.return_value = 200, b'{"received": 2, "changed": 2}'
        self.assertEqual(deliver_reviewed_import(plan["payload"], approved_sha256=digest, **options), {"received": 2, "changed": 2})
        host, headers, body = post.call_args.args
        self.assertEqual(host, "catalog.example.test")
        self.assertEqual(json.loads(body), json.loads(plan["payload"])[0])
        self.assertEqual(headers["CF-Access-Client-Secret"], "no-secret")
