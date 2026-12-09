from __future__ import annotations

import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cg_signal.catalog_import_plan import CATALOG_FIELDS
from cg_signal.catalog_preview import prepare_preview, wire
from cg_signal.catalog_preview_upload import deliver_preview, reconcile_preview
from cg_signal.catalog_stage import STAGING_ORIGIN
from cg_signal.catalog_transport import deliver_reviewed_import
from test_catalog_preview import preview_fixture, SOURCES


class CatalogPreviewUploadTests(unittest.TestCase):
    def test_full_bounded_delivery_replay_and_reconciliation_keep_first_import_narrow(self):
        with (TemporaryDirectory() as directory,
              patch("cg_signal.catalog_preview_upload.FEEDS", SOURCES),
              patch("cg_signal.catalog_transport._post") as post):
            root = Path(directory)
            original = preview_fixture(root)
            feed_file = original / "feed.json"
            feed = json.loads(feed_file.read_bytes())
            article = feed["articles"][0]
            feed["articles"] = [{**article, "id": f"fixture-{index}", "url": f"{article['url']}-{index}"}
                                for index in range(1500)]
            feed_file.write_bytes(wire(feed))
            folder = root / "prepared"
            prepare_preview(original, folder, publishers=SOURCES)
            fingerprint = hashlib.sha256((folder / "manifest.json").read_bytes()).hexdigest()
            body = (folder / "batches.json").read_bytes()
            with self.assertRaisesRegex(ValueError, "structure"):
                deliver_reviewed_import(body, approved_sha256=hashlib.sha256(body).hexdigest(),
                                        origin=STAGING_ORIGIN, client_id="fixture", client_secret="fixture")
            with self.assertRaisesRegex(ValueError, "fingerprint"):
                deliver_preview(folder, "0" * 64, client_id="fixture", client_secret="fixture")
            with self.assertRaisesRegex(ValueError, "projection"):
                (folder / "batches.json").write_bytes(body + b"\n")
                deliver_preview(folder, fingerprint, client_id="fixture", client_secret="fixture")
            post.assert_not_called()
            (folder / "batches.json").write_bytes(body)

            cloud = {}

            def local_write(host, headers, request):
                self.assertEqual(host, STAGING_ORIGIN.removeprefix("https://"))
                payload = json.loads(request)
                self.assertEqual(len(payload["records"]), 25)
                changed = 0
                for row in payload["records"]:
                    key = (row["source_id"], row["url"])
                    if key not in cloud:
                        changed += 1
                        cloud[key] = {**row, "snapshot_at": payload["snapshot_at"]}
                return 200, wire({"received": 25, "changed": changed})

            post.side_effect = local_write
            self.assertEqual(deliver_preview(folder, fingerprint, client_id="fixture", client_secret="fixture"),
                             {"received": 1500, "changed": 1500})
            self.assertEqual(deliver_preview(folder, fingerprint, client_id="fixture", client_secret="fixture"),
                             {"received": 1500, "changed": 0})
            self.assertEqual(post.call_count, 120)
            columns = [*CATALOG_FIELDS, "snapshot_at"]
            rows = [[json.dumps(row[col]) if isinstance(row[col], list) else row[col] for col in columns]
                    for row in cloud.values()]
            # Extra rows belonging to the prior catalog are left as they are.
            rows.append(["previous-source", "https://code.blender.org/previous", *rows[0][2:]])
            export = root / "local-export.json"

            def export_rows():
                export.write_bytes(wire([{"success": True, "results": {"columns": columns, "rows": rows}}]))

            export_rows()
            self.assertEqual(reconcile_preview(folder, fingerprint, export), {"matched": 1500, "unchanged_outside_snapshot": 1})
            rows.pop(0)
            rows[0][columns.index("title")] = "unexpected metadata"
            export_rows()
            with self.assertRaisesRegex(ValueError, "1 reviewed catalog rows are missing and 1 differ"):
                reconcile_preview(folder, fingerprint, export)
            self.assertEqual(post.call_count, 120)
