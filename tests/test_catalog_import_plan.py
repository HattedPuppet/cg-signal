import hashlib
import json
import unittest

from cg_signal.catalog_import_plan import CATALOG_FIELDS, MAX_FIRST_IMPORT, plan_first_import
from test_catalog_handoff import collector_snapshot

HOST = "catalog.example.test"
SOURCE = "catalog-test"


class CatalogImportPlanTests(unittest.TestCase):
    def setUp(self):
        self.snapshot = collector_snapshot()
        self.hosts = {SOURCE: frozenset({HOST})}

    def test_plan_is_deterministic_and_does_not_include_private_fields(self):
        first = self.snapshot["articles"][0]
        first.update(note="private-note", summary="private-summary", image="private-image", related=["private-related"])
        self.snapshot.update(saved=["private-saved"], sources=["private-settings"])
        plan = plan_first_import(self.snapshot, approved_hosts=self.hosts)
        manifest = plan["manifest"]
        self.assertEqual(manifest["record_fields"], list(CATALOG_FIELDS))
        self.assertEqual(manifest["per_source"], {SOURCE: 2})
        self.assertEqual(manifest["payload_sha256"], hashlib.sha256(plan["payload"]).hexdigest())
        self.assertEqual(manifest["payload_bytes"], len(plan["payload"]))
        self.assertNotIn(b"private-", plan["payload"])
        self.assertNotIn(HOST, json.dumps(manifest))
        self.assertNotIn(first["title"], json.dumps(manifest))
        self.snapshot["articles"].reverse()
        self.assertEqual(plan, plan_first_import(self.snapshot, approved_hosts=self.hosts))

    def test_requires_exact_approved_source_and_https_authority(self):
        first = self.snapshot["articles"][0]
        unsafe = [
            f"http://{HOST}/article", f"https://{HOST}.invalid/article", f"https://alias.{HOST}/article",
            f"https://{HOST}:443/article", f"https://credential@{HOST}/article",
            f"https://{HOST}/article?session=example", f"https://{HOST}/article#example", f"https://{HOST}/article?",
        ]
        self.snapshot["articles"].extend([{**first, "url": url} for url in unsafe])
        self.snapshot["articles"].append({**first, "source_id": "unapproved-source"})
        result = plan_first_import(self.snapshot, approved_hosts=self.hosts)
        self.assertEqual(result["manifest"]["records"], 2)
        self.assertEqual(result["manifest"]["excluded"], {"link_out_of_scope": len(unsafe), "source_not_approved": 1})
        for host in ("127.0.0.1", "localhost", f"*.{HOST}", f"{HOST}:443"):
            with self.subTest(host=host), self.assertRaisesRegex(ValueError, "exact HTTPS hostnames"):
                plan_first_import(self.snapshot, approved_hosts={SOURCE: frozenset({host})})

    def test_empty_scope_stale_feed_and_over_limit_are_not_prepared(self):
        with self.assertRaisesRegex(ValueError, "no approved catalog records"):
            plan_first_import(self.snapshot, approved_hosts={"unused": frozenset({HOST})})
        with self.assertRaisesRegex(ValueError, "fresh collector snapshot"):
            plan_first_import({**self.snapshot, "stale": True}, approved_hosts=self.hosts)
        with self.assertRaisesRegex(ValueError, "2 eligible records exceed"):
            plan_first_import(self.snapshot, approved_hosts=self.hosts, limit=1)
        with self.assertRaisesRegex(ValueError, "between 1 and 50"):
            plan_first_import(self.snapshot, approved_hosts=self.hosts, limit=MAX_FIRST_IMPORT + 1)
