from datetime import datetime
import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from cg_signal.catalog_stage import STAGING_ORIGIN, freeze_public_source, main


class CatalogStageTests(unittest.TestCase):
    @patch("cg_signal.catalog_stage.deliver_reviewed_import")
    @patch("cg_signal.catalog_stage.FeedService")
    def test_prepare_uses_builtin_feed_and_does_not_upload(self, service, deliver):
        date = "2025-03-01T01:00:00+00:00"
        service.return_value.fetch_source.return_value = {"ok": True, "articles": [{
            "id": "one", "source_id": "blender-developers", "source": "Blender Developers", "accent": "#fff",
            "title": "Blender rendering workflow", "url": "https://code.blender.org/2025/03/rendering",
            "published_at": date, "timestamp": datetime.fromisoformat(date).timestamp(), "summary": "No transfer",
        }]}
        with TemporaryDirectory() as output:
            root, manifest = freeze_public_source("blender-developers", Path(output))
            body = (root / "payload.json").read_bytes()
            self.assertEqual(hashlib.sha256(body).hexdigest(), manifest["payload_sha256"])
            self.assertEqual(json.loads((root / "manifest.json").read_text(encoding="utf-8")), manifest)
            self.assertEqual(manifest["records"], 1)
            self.assertEqual(manifest["proposed_origin"], STAGING_ORIGIN)
            self.assertNotIn(b"No transfer", body)
            service.return_value.fetch_source.assert_called_once()
            self.assertEqual(service.return_value.fetch_source.call_args.args[0]["feed"], "https://code.blender.org/feed/")
            with self.assertRaisesRegex(ValueError, "built-in public"):
                freeze_public_source("not-configured", Path(output))
        deliver.assert_not_called()

    @patch("cg_signal.catalog_stage.deliver_reviewed_import", return_value={"received": 1, "changed": 1})
    def test_apply_specifies_the_fixed_origin_and_reads_the_exact_bytes(self, deliver):
        with TemporaryDirectory() as output:
            path = Path(output) / "payload.json"
            payload = b"[{}]"
            path.write_bytes(payload)
            digest = hashlib.sha256(payload).hexdigest()
            with (
                patch("sys.argv", ["catalog_stage", "apply", str(path), "--approved-sha256", digest]),
                patch.dict("os.environ", {"CG_SIGNAL_STAGE_CLIENT_ID": "test", "CG_SIGNAL_STAGE_CLIENT_SECRET": "synthetic"}),
                patch("sys.stdout", new_callable=io.StringIO) as stdout,
            ):
                main()
            deliver.assert_called_once_with(payload, approved_sha256=digest, origin=STAGING_ORIGIN,
                                            client_id="test", client_secret="synthetic")
            self.assertEqual(json.loads(stdout.getvalue()), {"received": 1, "changed": 1})
